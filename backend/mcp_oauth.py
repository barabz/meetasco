"""
"Sign in with meetasco" for the Claude connector (OAuth 2.1, as the MCP authorization spec asks).

claude.ai, Claude Desktop and Claude Code find this by themselves:
  1. /api/mcp answers 401 and points at /.well-known/oauth-protected-resource
  2. that names this site as the authorization server: /.well-known/oauth-authorization-server
  3. the app registers itself (POST /oauth/register), then sends the person to /oauth/authorize
  4. /oauth/authorize hands over to the web app's consent page (/connect/authorize), where a signed-in
     person clicks Allow; the page asks POST /api/oauth/approve for a one-time code and goes back to the app
  5. the app swaps the code for tokens at POST /oauth/token (PKCE S256 required), and refreshes them there.

Access tokens ("mto_…") last 8 hours, refresh tokens ("mtr_…") 90 days and change on every use.
Only hashes are stored. People see and disconnect apps in Settings → Connect Claude.
"""
import base64
import hashlib
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlencode, urlparse

from fastapi import Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

import auth
import models
from database import get_db

ACCESS_TTL = timedelta(hours=8)
REFRESH_TTL = timedelta(days=90)
CODE_TTL = timedelta(minutes=10)
SCOPE = "mcp"
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}

M = None


def _h(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: Optional[datetime]) -> Optional[datetime]:
    return d if d is None or d.tzinfo else d.replace(tzinfo=timezone.utc)


def base_url(request: Request) -> str:
    """This site's public address (the issuer)."""
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    if os.getenv("VERCEL"):
        proto = "https"
    return f"{proto}://{host}".rstrip("/")


def frontend_url(request: Request) -> str:
    """Where the web app (and its consent page) lives."""
    configured = (os.getenv("APP_URL") or "").split(",")[0].strip().rstrip("/")
    if configured:
        return configured
    if os.getenv("VERCEL"):
        return base_url(request)
    return "http://localhost:5173"


def resource_metadata_url(request: Request) -> str:
    return base_url(request) + "/.well-known/oauth-protected-resource"


def _ok_redirect(uri: str) -> bool:
    try:
        p = urlparse(uri)
    except ValueError:
        return False
    if p.fragment or not p.netloc:
        return False
    if p.scheme == "https":
        return True
    # apps on the person's own computer (Claude Code) listen on localhost
    return p.scheme == "http" and p.hostname in ("localhost", "127.0.0.1", "::1")


def _client(db: Session, client_id: str) -> Optional[models.OAuthClient]:
    return db.query(models.OAuthClient).filter(models.OAuthClient.client_id == (client_id or "")).first() if client_id else None


def _uris(c: models.OAuthClient) -> list:
    try:
        return json.loads(c.redirect_uris or "[]")
    except ValueError:
        return []


def _with_query(uri: str, params: dict) -> str:
    return uri + ("&" if "?" in uri else "?") + urlencode({k: v for k, v in params.items() if v is not None})


def user_from_oauth(raw: str, db: Session) -> Optional[models.User]:
    if not raw or not raw.startswith("mto_") or len(raw) > 120:
        return None
    g = db.query(models.OAuthGrant).filter(models.OAuthGrant.access_hash == _h(raw)).first()
    if not g or _aware(g.access_expires_at) < _now() or not g.user or not g.user.is_active:
        return None
    if g.last_used_at is None or _now() - _aware(g.last_used_at) > timedelta(minutes=5):
        g.last_used_at = _now()
        db.commit()
    return g.user


def _issue(db: Session, grant: models.OAuthGrant) -> dict:
    access, refresh = "mto_" + secrets.token_urlsafe(32), "mtr_" + secrets.token_urlsafe(40)
    grant.access_hash, grant.refresh_hash = _h(access), _h(refresh)
    grant.access_expires_at = _now() + ACCESS_TTL
    grant.refresh_expires_at = _now() + REFRESH_TTL
    db.commit()
    return {"access_token": access, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh, "scope": SCOPE}


def _err(error: str, desc: str, status: int = 400):
    return JSONResponse({"error": error, "error_description": desc}, status_code=status, headers=NO_STORE)


def _page(title: str, msg: str, status: int = 400):
    esc = lambda s: s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")  # noqa: E731
    return HTMLResponse(f"<!doctype html><meta charset=utf-8><title>{esc(title)}</title>"
                        f"<body style='font-family:system-ui;max-width:520px;margin:80px auto;padding:0 20px'>"
                        f"<h2>{esc(title)}</h2><p>{esc(msg)}</p></body>", status_code=status)


class ApproveIn(BaseModel):
    client_id: str
    redirect_uri: str
    code_challenge: str
    code_challenge_method: str = "S256"
    state: Optional[str] = None
    approve: bool = True


def register(app, main_module):
    global M
    M = main_module

    # ── discovery ──
    def _resource_meta(request: Request):
        b = base_url(request)
        return JSONResponse({"resource": b + "/api/mcp", "authorization_servers": [b], "scopes_supported": [SCOPE],
                             "bearer_methods_supported": ["header"], "resource_name": "meetasco"})

    app.add_api_route("/.well-known/oauth-protected-resource", _resource_meta, methods=["GET"])
    app.add_api_route("/.well-known/oauth-protected-resource/api/mcp", _resource_meta, methods=["GET"])

    def _as_meta(request: Request):
        b = base_url(request)
        return JSONResponse({
            "issuer": b,
            "authorization_endpoint": b + "/oauth/authorize",
            "token_endpoint": b + "/oauth/token",
            "registration_endpoint": b + "/oauth/register",
            "revocation_endpoint": b + "/oauth/revoke",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "scopes_supported": [SCOPE],
            "service_documentation": frontend_url(request) + "/settings",
        })

    app.add_api_route("/.well-known/oauth-authorization-server", _as_meta, methods=["GET"])
    app.add_api_route("/.well-known/oauth-authorization-server/api/mcp", _as_meta, methods=["GET"])

    # ── dynamic client registration (RFC 7591) ──
    @app.post("/oauth/register", status_code=201)
    async def oauth_register(request: Request, db: Session = Depends(get_db)):
        try:
            body = await request.json()
        except Exception:
            return _err("invalid_client_metadata", "Send the registration as JSON.")
        uris = body.get("redirect_uris")
        if not isinstance(uris, list) or not 1 <= len(uris) <= 10 or not all(isinstance(u, str) and len(u) < 500 and _ok_redirect(u) for u in uris):
            return _err("invalid_redirect_uri", "redirect_uris must be 1–10 https URLs (or http://localhost for apps on this computer).")
        method = body.get("token_endpoint_auth_method") or "none"
        if method not in ("none", "client_secret_post", "client_secret_basic"):
            return _err("invalid_client_metadata", "Unsupported token_endpoint_auth_method.")
        name = str(body.get("client_name") or "MCP client").strip()[:120] or "MCP client"
        cid = "mcl_" + secrets.token_urlsafe(18)
        secret = ("mcs_" + secrets.token_urlsafe(32)) if method != "none" else None
        db.add(models.OAuthClient(client_id=cid, name=name, redirect_uris=json.dumps(uris), secret_hash=_h(secret) if secret else None))
        db.commit()
        out = {"client_id": cid, "client_id_issued_at": int(_now().timestamp()), "client_name": name, "redirect_uris": uris,
               "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
               "token_endpoint_auth_method": method, "scope": SCOPE}
        if secret:
            out.update({"client_secret": secret, "client_secret_expires_at": 0})
        return JSONResponse(out, status_code=201, headers=NO_STORE)

    # ── authorize: check the request, then let the web app ask the person ──
    @app.get("/oauth/authorize")
    def oauth_authorize(request: Request, db: Session = Depends(get_db)):
        q = request.query_params
        c = _client(db, q.get("client_id", ""))
        redirect_uri = q.get("redirect_uri", "")
        if not c:
            return _page("Unknown app", "This connection request came from an app meetasco doesn't know. Try connecting again from Claude.")
        if redirect_uri not in _uris(c):
            return _page("Can't connect", "The app asked to return to an address it didn't register, so meetasco stopped the request.")
        state = q.get("state")
        if q.get("response_type") != "code":
            return RedirectResponse(_with_query(redirect_uri, {"error": "unsupported_response_type", "state": state}), 302)
        if not q.get("code_challenge") or q.get("code_challenge_method", "plain") != "S256":
            return RedirectResponse(_with_query(redirect_uri, {"error": "invalid_request",
                                                               "error_description": "PKCE with S256 is required", "state": state}), 302)
        keep = {k: q.get(k) for k in ("client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state") if q.get(k) is not None}
        return RedirectResponse(frontend_url(request) + "/connect/authorize?" + urlencode(keep), 302)

    @app.get("/api/oauth/client")
    def oauth_client_info(client_id: str, redirect_uri: str, db: Session = Depends(get_db)):
        """What the consent page shows: which app, and where it will send you back."""
        c = _client(db, client_id)
        if not c or redirect_uri not in _uris(c):
            raise HTTPException(404, "This connection request isn't valid any more. Start again from Claude.")
        return {"name": c.name, "redirect_host": urlparse(redirect_uri).hostname}

    @app.post("/api/oauth/approve")
    def oauth_approve(body: ApproveIn, request: Request, db: Session = Depends(get_db),
                      current_user: models.User = Depends(auth.get_current_user)):
        c = _client(db, body.client_id)
        if not c or body.redirect_uri not in _uris(c):
            raise HTTPException(400, "This connection request isn't valid any more. Start again from Claude.")
        if not body.approve:
            return {"redirect": _with_query(body.redirect_uri, {"error": "access_denied", "state": body.state})}
        if body.code_challenge_method != "S256" or not 43 <= len(body.code_challenge) <= 128:
            raise HTTPException(400, "The app's request is missing its security check (PKCE).")
        code = "mtc_" + secrets.token_urlsafe(32)
        db.add(models.OAuthCode(code_hash=_h(code), client_id=c.client_id, user_id=current_user.id, redirect_uri=body.redirect_uri,
                                code_challenge=body.code_challenge, expires_at=_now() + CODE_TTL))
        # old, unused codes are just clutter
        db.query(models.OAuthCode).filter(models.OAuthCode.expires_at < _now()).delete(synchronize_session=False)
        M._log(db, None, current_user, "oauth.approved", "user", current_user.id, current_user.username, f"Connected {c.name}")
        db.commit()
        return {"redirect": _with_query(body.redirect_uri, {"code": code, "state": body.state, "iss": base_url(request)})}

    # ── token endpoint ──
    @app.post("/oauth/token")
    async def oauth_token(request: Request, db: Session = Depends(get_db)):
        ctype = request.headers.get("content-type", "")
        try:
            form = dict(await request.form()) if "json" not in ctype else await request.json()
        except Exception:
            return _err("invalid_request", "Send the token request as a form.")
        client_id, client_secret = form.get("client_id"), form.get("client_secret")
        authz = request.headers.get("authorization", "")
        if authz.lower().startswith("basic "):
            try:
                client_id, client_secret = base64.b64decode(authz[6:]).decode().split(":", 1)
            except Exception:
                return _err("invalid_client", "Bad client credentials.", 401)
        c = _client(db, client_id or "")
        if not c:
            return _err("invalid_client", "Unknown client.", 401)
        if c.secret_hash and (not client_secret or _h(client_secret) != c.secret_hash):
            return _err("invalid_client", "Wrong client secret.", 401)
        grant_type = form.get("grant_type")

        if grant_type == "authorization_code":
            code = form.get("code") or ""
            row = db.query(models.OAuthCode).filter(models.OAuthCode.code_hash == _h(code)).first()
            if not row or row.client_id != c.client_id or _aware(row.expires_at) < _now():
                return _err("invalid_grant", "The code is wrong, used or expired.")
            db.delete(row)                                    # one use only
            db.commit()
            if form.get("redirect_uri") != row.redirect_uri:
                return _err("invalid_grant", "redirect_uri doesn't match.")
            verifier = form.get("code_verifier") or ""
            calc = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
            if not 43 <= len(verifier) <= 128 or not secrets.compare_digest(calc, row.code_challenge):
                return _err("invalid_grant", "PKCE check failed.")
            user = db.query(models.User).filter(models.User.id == row.user_id).first()
            if not user or not user.is_active:
                return _err("invalid_grant", "That account can't sign in.")
            # reconnecting the same app replaces its old connection
            db.query(models.OAuthGrant).filter(models.OAuthGrant.client_id == c.client_id, models.OAuthGrant.user_id == user.id).delete(synchronize_session=False)
            g = models.OAuthGrant(client_id=c.client_id, client_name=c.name, user_id=user.id, access_hash="-" + secrets.token_hex(8),
                                  refresh_hash="-" + secrets.token_hex(8), access_expires_at=_now(), refresh_expires_at=_now())
            db.add(g)
            db.flush()
            return JSONResponse(_issue(db, g), headers=NO_STORE)

        if grant_type == "refresh_token":
            g = db.query(models.OAuthGrant).filter(models.OAuthGrant.refresh_hash == _h(form.get("refresh_token") or "")).first()
            if not g or g.client_id != c.client_id or _aware(g.refresh_expires_at) < _now() or not g.user or not g.user.is_active:
                return _err("invalid_grant", "The refresh token is wrong, expired or was disconnected.")
            return JSONResponse(_issue(db, g), headers=NO_STORE)

        return _err("unsupported_grant_type", "Use authorization_code or refresh_token.")

    @app.post("/oauth/revoke")
    async def oauth_revoke(request: Request, db: Session = Depends(get_db)):
        form = dict(await request.form())
        t = form.get("token") or ""
        db.query(models.OAuthGrant).filter((models.OAuthGrant.access_hash == _h(t)) | (models.OAuthGrant.refresh_hash == _h(t))).delete(synchronize_session=False)
        db.commit()
        return Response(status_code=200)

    # ── Settings: connected apps ──
    @app.get("/api/oauth/grants")
    def list_grants(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
        rows = db.query(models.OAuthGrant).filter(models.OAuthGrant.user_id == current_user.id).order_by(models.OAuthGrant.id.desc()).all()
        return [{"id": g.id, "name": g.client_name, "created_at": g.created_at, "last_used_at": g.last_used_at} for g in rows]

    @app.delete("/api/oauth/grants/{grant_id}", status_code=204)
    def revoke_grant(grant_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
        g = db.query(models.OAuthGrant).filter(models.OAuthGrant.id == grant_id, models.OAuthGrant.user_id == current_user.id).first()
        if not g:
            raise HTTPException(404)
        M._log(db, None, current_user, "oauth.revoked", "user", current_user.id, current_user.username, f"Disconnected {g.client_name}")
        db.delete(g)
        db.commit()
