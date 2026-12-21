from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File, WebSocket, WebSocketDisconnect, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, selectinload, joinedload, noload
from sqlalchemy import func
from pydantic import BaseModel
import json as _json
from typing import List, Optional
from jose import JWTError, jwt
import os, uuid, secrets, re, contextvars
from datetime import datetime, timedelta, timezone

import models, schemas, auth, sysutil, billing, similarity, demo_copy, backup
from sqlalchemy.orm import object_session
from database import engine, get_db, SessionLocal
from websocket_manager import manager

import storage
import mimetypes


app = FastAPI(title="TaskBoard API")


@app.middleware("http")
async def _remember_method(request, call_next):
    """Board access checks use the HTTP method to let anyone read (but not change) demo boards.
    Also adds standard security headers to every response."""
    _request_method.set(request.method)
    _request_path.set(request.url.path)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    return response

app.add_middleware(
    CORSMiddleware,
    # only our own site may call the API from a browser (comma-separated list; defaults to the local dev server)
    allow_origins=[o.strip() for o in (os.getenv("ALLOWED_ORIGINS") or os.getenv("APP_URL") or "http://localhost:5173").split(",") if o.strip()],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

from fastapi import Response as _Response


SAFE_INLINE = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
# videos posted in comments play right in the page (a video file can't run code)
SAFE_VIDEO = {".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4"}


@app.get("/uploads/{name}")
def serve_upload(name: str, request: Request):
    """Board covers, media previews and pasted images. Only plain images (and comment videos) are shown in
    the browser; anything else (HTML, SVG, scripts…) is sent as a download so it can never run inside the app."""
    data = storage.read(name)
    if data is None:
        raise HTTPException(404, "File not found")
    ext = os.path.splitext(name)[1].lower()
    headers = {"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"}
    if ext in SAFE_INLINE:
        return _Response(content=data, media_type=SAFE_INLINE[ext], headers=headers)
    if ext in SAFE_VIDEO:
        # players ask for byte ranges so they can seek; answer those with 206
        headers["Accept-Ranges"] = "bytes"
        m = re.match(r"bytes=(\d*)-(\d*)$", request.headers.get("range") or "")
        if m and (m.group(1) or m.group(2)):
            size = len(data)
            if m.group(1):
                start = int(m.group(1)); end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
            else:
                start = max(size - int(m.group(2)), 0); end = size - 1
            if start >= size or start > end:
                return _Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            return _Response(content=data[start:end + 1], status_code=206, media_type=SAFE_VIDEO[ext], headers=headers)
        return _Response(content=data, media_type=SAFE_VIDEO[ext], headers=headers)
    headers["Content-Disposition"] = f'attachment; filename="{os.path.basename(name)}"'
    headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    return _Response(content=data, media_type="application/octet-stream", headers=headers)


def _get_board_or_404(board_id: int, db: Session) -> models.Board:
    board = db.query(models.Board).filter(models.Board.id == board_id).first()
    if not board:
        raise HTTPException(404, "Board not found")
    return board


def _is_sysadmin(user_id: int, db: Session) -> bool:
    u = db.get(models.User, user_id)
    return bool(u and u.is_admin and u.is_active)


DEMO_READONLY = "This is a demo board: you can look around, but only its members can make changes."
_request_method: contextvars.ContextVar = contextvars.ContextVar("request_method", default="GET")
_request_path: contextvars.ContextVar = contextvars.ContextVar("request_path", default="")


def _is_demo_board(board_id: int, db: Session) -> bool:
    return bool(db.query(models.Board.is_demo).filter(models.Board.id == board_id).scalar())


def _assert_board_member(board_id: int, user_id, db: Session):
    if isinstance(user_id, models.User):
        user_id = user_id.id
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member and not _is_sysadmin(user_id, db):
        if _is_demo_board(board_id, db):
            # demo boards: anyone signed in may read; any change needs real membership
            if _request_method.get() in ("GET", "HEAD", "OPTIONS"):
                return
            raise HTTPException(403, DEMO_READONLY)
        raise HTTPException(403, "Not a member of this board")
    if member:
        _assert_not_locked(board_id, db)


def _assert_board_admin(board_id: int, user: models.User, db: Session):
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user.id,
    ).first()
    if user.is_admin:
        return
    if not member or member.role not in ("owner", "admin"):
        raise HTTPException(403, "Admin or owner access required")


def _collaborator_limit(board: models.Board) -> Optional[int]:
    """Collaborator cap per board, following the board owner:
    active Pro plan (or a system admin) = no cap; otherwise the owner's custom limit,
    otherwise the system default (20). Creating invite links is never capped."""
    owner = board.owner
    if owner.is_admin or _is_pro(owner):
        return None
    if owner.collaborator_limit is not None:
        return owner.collaborator_limit
    db = object_session(board)
    return int(sysutil.get_settings(db)["default_collaborator_limit"]) if db else sysutil.DEFAULT_COLLABORATOR_LIMIT


def _is_pro(user: models.User) -> bool:
    pu = user.pro_until
    if pu is None:
        return False
    if pu.tzinfo is None:
        pu = pu.replace(tzinfo=timezone.utc)
    return pu > datetime.now(timezone.utc)


def _extend_pro(user: models.User, days: int) -> tuple:
    """Add days on top of any time left. Returns (period_start, period_end)."""
    now = datetime.now(timezone.utc)
    start = user.pro_until if _is_pro(user) else now
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    user.pro_until = start + timedelta(days=days)
    return start, user.pro_until


def _collaborator_count(board: models.Board, db: Session) -> int:
    return db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board.id,
        models.BoardMember.user_id != board.owner_id,
    ).count()


def _owner_collaborator_total(owner_id: int, db: Session) -> int:
    """The free limit is shared: collaborators are counted across every (non-archived) board the owner has,
    so 4 boards with 5 people each already use 20."""
    return (db.query(models.BoardMember)
            .join(models.Board, models.Board.id == models.BoardMember.board_id)
            .filter(models.Board.owner_id == owner_id, models.Board.is_archived.is_(False),
                    models.BoardMember.user_id != owner_id)
            .count())


def _board_is_full(board: models.Board, db: Session) -> bool:
    limit = _collaborator_limit(board)
    return limit is not None and _owner_collaborator_total(board.owner_id, db) >= limit


def _assert_room_for_collaborator(board: models.Board, db: Session):
    if _board_is_full(board, db):
        raise HTTPException(
            403,
            f"The board owner has reached the limit of {_collaborator_limit(board)} collaborators, shared across all "
            "of their boards. They can remove people from a board or upgrade to Pro for unlimited collaborators.",
        )


# While a board is over its limit, only these still work: removing people, managing invite links,
# leaving, and archiving or deleting the board.
_LOCK_ALLOWED = re.compile(r"^/api/boards/\d+(/members/\d+|/invites(/\d+)?|/leave|/archive)?$")


def _board_over_limit(board: models.Board, db: Session) -> Optional[int]:
    """The limit, if the board has more collaborators than it allows (for example after a Pro trial ended)."""
    limit = _collaborator_limit(board)
    return limit if limit is not None and _owner_collaborator_total(board.owner_id, db) > limit else None


def _assert_not_locked(board_id: int, db: Session):
    if _request_method.get() in ("GET", "HEAD", "OPTIONS"):
        return
    path = _request_path.get()
    if _LOCK_ALLOWED.match(path) and not (_request_method.get() == "PUT" and path.rstrip("/").count("/") == 3):
        return
    board = db.get(models.Board, board_id)
    limit = _board_over_limit(board, db) if board else None
    if limit is not None:
        raise HTTPException(403, f"This board is read-only: its owner has more than {limit} collaborators across their boards, "
                                 f"the limit without Pro. The owner can remove people until there are {limit} or fewer, or get Pro.")


def _check_perm(board_id: int, user: models.User, field: str, db: Session):
    """Raise 403 if a 'member'-role user lacks the specified permission."""
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user.id,
    ).first()
    if user.is_admin:
        return
    if not member:
        raise HTTPException(403, DEMO_READONLY if _is_demo_board(board_id, db) else "Not a board member")
    _assert_not_locked(board_id, db)
    board_owner = db.query(models.Board.owner_id).filter(models.Board.id == board_id).scalar()
    if member.role == "owner" or user.id == board_owner:
        return
    if not _member_perms(member, board_id, db).get(field, True):
        raise HTTPException(403, f"You don’t have permission to {PERM_LABELS.get(field, 'do this')} on this board. Ask the board owner.")


PERM_FIELDS = ("can_add_list", "can_delete_list", "can_add_card", "can_delete_card", "can_edit_card", "can_assign_members",
               "can_manage_labels", "can_manage_members", "can_invite", "can_edit_board")
PERM_LABELS = {
    "can_add_list": "add or rename lists", "can_delete_list": "archive or delete lists", "can_add_card": "add cards",
    "can_delete_card": "delete cards", "can_edit_card": "edit cards", "can_assign_members": "assign people to cards",
    "can_manage_labels": "manage labels and priorities", "can_manage_members": "remove members",
    "can_invite": "invite people", "can_edit_board": "edit the board's name, description and cover",
}


def _member_perms(member: models.BoardMember, board_id: int, db: Session) -> dict:
    """What a plain member may do: their custom role (or the board's member defaults), then their personal exceptions."""
    base = None
    if member.role == "admin":   # admins follow the board's (editable) Admin role
        perm = _get_or_create_perm(board_id, "admin", db)
        base = {f: bool(getattr(perm, f)) for f in PERM_FIELDS}
    elif member.custom_role_id:
        role = db.query(models.BoardRole).filter(models.BoardRole.id == member.custom_role_id).first()
        if role:
            base = {f: bool(getattr(role, f, False)) for f in PERM_FIELDS}
    if base is None:
        perm = db.query(models.BoardPermission).filter(
            models.BoardPermission.board_id == board_id, models.BoardPermission.role == "member").first()
        base = {f: bool(getattr(perm, f)) if perm is not None else _PERM_DEFAULTS["member"].get(f, False) for f in PERM_FIELDS}
    base.update({k: v for k, v in member.overrides.items() if k in PERM_FIELDS})
    return base


# ── Audit trail / notifications / priorities helpers ─────────────────────────
DEFAULT_PRIORITIES = [("Low", "#22c55e"), ("Medium", "#eab308"), ("High", "#f97316"), ("Urgent", "#ef4444")]


def _log(db: Session, board_id, user, action: str, entity_type: str, entity_id=None,
         title: str = "", details: str = "", card_id=None):
    """Append an audit-trail entry. Caller commits."""
    db.add(models.Activity(
        board_id=board_id, user_id=user.id if user else None, action=action,
        entity_type=entity_type, entity_id=entity_id, entity_title=(title or "")[:200],
        details=details or "", card_id=card_id,
    ))


def _notify(db: Session, user_ids, actor, type_: str, message: str, board_id, card_id, key: Optional[str] = None):
    for uid in set(user_ids):
        if actor and uid == actor.id:
            continue
        db.add(models.Notification(user_id=uid, type=type_, message=message,
                                   board_id=board_id, card_id=card_id, key=key))


def _ensure_priorities(board: models.Board, db: Session):
    if db.query(models.Priority).filter(models.Priority.board_id == board.id).count() == 0:
        for i, p in enumerate(sysutil.get_settings(db)["default_priorities"]):
            db.add(models.Priority(board_id=board.id, name=p["name"], color=p["color"], position=i))
        db.commit()
        db.refresh(board)


def _load_board_full(board_id: int, db: Session) -> models.Board:
    """The whole board in a handful of queries (lists, cards and everything on the cards), not one per list."""
    board = (db.query(models.Board)
             .options(selectinload(models.Board.lists).selectinload(models.List.cards),
                      selectinload(models.Board.labels), selectinload(models.Board.priorities),
                      joinedload(models.Board.owner))
             .filter(models.Board.id == board_id).first())
    if not board:
        raise HTTPException(404, "Board not found")
    return board


def _board_out(board: models.Board) -> schemas.BoardOut:
    """Board payload without archived lists/cards."""
    out = schemas.BoardOut.model_validate(board)
    out.lists = [l for l in out.lists if not l.is_archived]
    for l in out.lists:
        l.cards = [c for c in l.cards if not c.is_archived]
    return out


def _card_or_404(card_id: int, db: Session) -> models.Card:
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404, "Card not found")
    return card


def _broadcast_card(board_id: int, card: models.Card, kind: str = "card_updated"):
    manager.send(board_id, {"type": kind, "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


# ── WebSocket ─────────────────────────────────────────────────────────────────
@app.websocket("/ws/boards/{board_id}")
async def ws_board(board_id: int, websocket: WebSocket, token: str = Query(None)):
    if not token:
        await websocket.close(code=4001)
        return
    try:
        payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
        user_id = int(payload.get("sub"))
        ws_tv = int(payload.get("tv", 0))
    except (JWTError, TypeError, ValueError):
        await websocket.close(code=4001)
        return

    db = next(get_db())
    try:
        member = db.query(models.BoardMember).filter(
            models.BoardMember.board_id == board_id,
            models.BoardMember.user_id == user_id,
        ).first()
        ws_user = db.get(models.User, user_id)
        if not ws_user or not ws_user.is_active or (ws_user.token_version or 0) != ws_tv:
            await websocket.close(code=4001)
            return
        if not member and not ws_user.is_admin and not _is_demo_board(board_id, db):
            await websocket.close(code=4003)
            return
    finally:
        db.close()

    await manager.connect(board_id, websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(board_id, websocket)


# ── Auth ──────────────────────────────────────────────────────────────────────
_signup_hits: dict = {}


def _signup_limit(request: Request) -> None:
    """At most 5 new accounts per hour from one address (stops bots creating accounts in bulk).
    Counted per server instance, so it's a speed bump rather than a hard wall on Vercel."""
    import time
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    now = time.monotonic()
    hits = [t for t in _signup_hits.get(ip, []) if now - t < 3600]
    if len(hits) >= 5:
        raise HTTPException(429, "Too many new accounts from this connection. Please try again later.")
    _signup_hits[ip] = hits + [now]


@app.post("/api/auth/register", response_model=schemas.Token)
def register(user_in: schemas.UserCreate, request: Request, db: Session = Depends(get_db)):
    _signup_limit(request)
    cfg = sysutil.get_settings(db)
    if not cfg["registration_open"]:
        raise HTTPException(403, "Registration is currently closed. Ask a system admin for access.")
    user_in.username = (user_in.username or "").strip()
    user_in.email = (user_in.email or "").strip().lower()
    if user_in.first_name is not None or user_in.last_name is not None:
        first = " ".join((user_in.first_name or "").split())
        last = " ".join((user_in.last_name or "").split())
        if not first:
            raise HTTPException(400, "Enter your first name.")
        if not last:
            raise HTTPException(400, "Enter your last name.")
        if len(first) > 50 or len(last) > 50:
            raise HTTPException(400, "First and last name can be up to 50 characters each.")
        user_in.full_name = f"{first} {last}"
    user_in.full_name = " ".join((user_in.full_name or "").split())
    if not user_in.full_name or len(user_in.full_name) > 100:
        raise HTTPException(400, "Enter your name (up to 100 characters).")
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,30}", user_in.username):
        raise HTTPException(400, "Username must be 3–30 characters: letters, numbers, dots, dashes or underscores.")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]{2,}", user_in.email) or len(user_in.email) > 100:
        raise HTTPException(400, "Enter a valid email address.")
    if user_in.confirm_password is not None and user_in.confirm_password != user_in.password:
        raise HTTPException(400, "The two passwords don’t match.")
    auth.check_password(user_in.password, user_in.username, int(cfg["min_password_length"]))
    if db.query(models.User).filter(func.lower(models.User.username) == user_in.username.lower()).first():
        raise HTTPException(400, "That username is taken. Try another one.")
    if db.query(models.User).filter(func.lower(models.User.email) == user_in.email).first():
        raise HTTPException(400, "An account with that email already exists. Sign in instead.")
    colors = ["#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626", "#db2777"]
    color = colors[db.query(models.User).count() % len(colors)]
    user = models.User(
        username=user_in.username,
        email=user_in.email,
        full_name=user_in.full_name,
        hashed_password=auth.hash_password(user_in.password),
        avatar_color=color,
        last_login_at=datetime.now(timezone.utc),
    )
    db.add(user)
    db.flush()
    sysutil.syslog(db, user, "user.registered", "user", user.id, user.username)
    db.commit()
    db.refresh(user)
    return {"access_token": auth.token_for(user), "token_type": "bearer", "user": user}


LOGIN_MAX_FAILS = 8
LOGIN_WINDOW_MIN = 15


def _too_many_failed_logins(username: str, db: Session) -> bool:
    since = datetime.now(timezone.utc) - timedelta(minutes=LOGIN_WINDOW_MIN)
    fails = (db.query(func.count(models.SystemLog.id))
             .filter(models.SystemLog.action == "login.failed", models.SystemLog.target_label == username[:50],
                     models.SystemLog.created_at >= since).scalar() or 0)
    return fails >= LOGIN_MAX_FAILS


@app.post("/api/auth/login", response_model=schemas.Token)
def login(creds: schemas.UserLogin, db: Session = Depends(get_db)):
    # slow down password guessing: after too many wrong tries, pause this username for a while
    if _too_many_failed_logins(creds.username or "", db):
        raise HTTPException(429, f"Too many wrong passwords. For your safety this account is paused for {LOGIN_WINDOW_MIN} minutes.")
    user = db.query(models.User).filter(models.User.username == creds.username).first()
    if not user or not auth.verify_password(creds.password, user.hashed_password):
        sysutil.syslog(db, user, "login.failed", "user", user.id if user else None, creds.username[:50])
        db.commit()
        raise HTTPException(401, "Invalid credentials")
    if not user.is_active:
        sysutil.syslog(db, user, "login.blocked", "user", user.id, user.username, "account suspended")
        db.commit()
        raise HTTPException(403, "This account has been suspended. Contact a system admin.")
    user.last_login_at = datetime.now(timezone.utc)
    sysutil.syslog(db, user, "login", "user", user.id, user.username)
    db.commit()
    return {"access_token": auth.token_for(user), "token_type": "bearer", "user": user}


class GoogleCredentialIn(BaseModel):
    credential: str


def _verify_google_token(token: str) -> dict:
    """Check a Google ID token with Google and return its claims (no extra packages needed)."""
    client_id = os.getenv("GOOGLE_CLIENT_ID")
    if not client_id:
        raise HTTPException(400, "Google sign-in isn’t set up on this server.")
    from urllib import request as _rq, error as _er, parse as _pa
    try:
        with _rq.urlopen("https://oauth2.googleapis.com/tokeninfo?id_token=" + _pa.quote(token), timeout=10) as r:
            claims = _json.loads(r.read().decode())
    except _er.HTTPError:
        raise HTTPException(401, "Google couldn’t confirm that sign-in. Please try again.")
    except Exception:
        raise HTTPException(503, "Couldn’t reach Google. Please try again in a moment.")
    if claims.get("aud") != client_id or claims.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        raise HTTPException(401, "That Google sign-in wasn’t meant for this app.")
    if int(claims.get("exp", 0)) < int(datetime.now(timezone.utc).timestamp()):
        raise HTTPException(401, "That Google sign-in expired. Please try again.")
    if str(claims.get("email_verified")).lower() != "true" or not claims.get("email"):
        raise HTTPException(401, "Your Google email isn’t verified yet.")
    return claims


@app.post("/api/auth/google", response_model=schemas.Token)
def google_sign_in(body: GoogleCredentialIn, db: Session = Depends(get_db)):
    c = _verify_google_token(body.credential)
    sub, email = str(c["sub"]), c["email"].strip().lower()
    user = db.query(models.User).filter(models.User.google_sub == sub).first()
    if not user:
        user = db.query(models.User).filter(func.lower(models.User.email) == email).first()
        if user:
            user.google_sub = sub                     # same verified email: link the Google account
            sysutil.syslog(db, user, "user.google_linked", "user", user.id, user.username)
    if not user:
        cfg = sysutil.get_settings(db)
        if not cfg["registration_open"]:
            raise HTTPException(403, "Registration is currently closed. Ask a system admin for access.")
        base = re.sub(r"[^a-z0-9._-]", "", email.split("@")[0].lower())[:24] or "user"
        if len(base) < 3:
            base = (base + "user")[:24]
        username, n = base, 1
        while db.query(models.User).filter(func.lower(models.User.username) == username).first():
            n += 1
            username = f"{base}{n}"
        colors = ["#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626", "#db2777"]
        user = models.User(
            username=username, email=email,
            full_name=(c.get("name") or base)[:100],
            hashed_password=auth.hash_password(secrets.token_urlsafe(32)),   # no usable password: signs in with Google
            avatar_color=colors[db.query(models.User).count() % len(colors)],
            google_sub=sub,
        )
        db.add(user)
        db.flush()
        sysutil.syslog(db, user, "user.registered", "user", user.id, user.username, "with Google")
    if not user.is_active:
        sysutil.syslog(db, user, "login.blocked", "user", user.id, user.username, "account suspended")
        db.commit()
        raise HTTPException(403, "This account has been suspended. Contact a system admin.")
    user.last_login_at = datetime.now(timezone.utc)
    sysutil.syslog(db, user, "login", "user", user.id, user.username, "Google")
    db.commit()
    db.refresh(user)
    return {"access_token": auth.token_for(user), "token_type": "bearer", "user": user}


@app.get("/api/auth/me", response_model=schemas.UserOut)
def me(current_user: models.User = Depends(auth.get_current_user)):
    return current_user


# ── My account: profile, password, activity, task history ─────────────────────
class ProfileIn(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    email: Optional[str] = None
    avatar_color: Optional[str] = None


class PasswordChangeIn(BaseModel):
    current_password: str
    new_password: str
    confirm_password: str


@app.put("/api/me", response_model=schemas.UserOut)
def update_me(body: ProfileIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    ch = body.model_dump(exclude_unset=True)
    if "first_name" in ch or "last_name" in ch:
        first = " ".join((ch.get("first_name") or "").split())
        last = " ".join((ch.get("last_name") or "").split())
        if not first or not last:
            raise HTTPException(400, "Enter both your first and last name.")
        if len(first) > 50 or len(last) > 50:
            raise HTTPException(400, "First and last name can be up to 50 characters each.")
        current_user.full_name = f"{first} {last}"
    if "email" in ch:
        email = (ch["email"] or "").strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]{2,}", email) or len(email) > 100:
            raise HTTPException(400, "Enter a valid email address.")
        if db.query(models.User).filter(func.lower(models.User.email) == email, models.User.id != current_user.id).first():
            raise HTTPException(400, "Another account already uses that email.")
        if current_user.google_sub and email != current_user.email:
            current_user.google_sub = None        # a different email unlinks Google; they can link again by signing in with Google
        current_user.email = email
    if "avatar_color" in ch:
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", ch["avatar_color"] or ""):
            raise HTTPException(400, "Pick one of the colours.")
        current_user.avatar_color = ch["avatar_color"]
    sysutil.syslog(db, current_user, "user.profile_updated", "user", current_user.id, current_user.username)
    db.commit()
    db.refresh(current_user)
    return current_user


@app.post("/api/me/password", response_model=schemas.Token)
def change_password(body: PasswordChangeIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    if not auth.verify_password(body.current_password, current_user.hashed_password):
        raise HTTPException(400, "Your current password is wrong.")
    if body.new_password != body.confirm_password:
        raise HTTPException(400, "The two new passwords don’t match.")
    if body.new_password == body.current_password:
        raise HTTPException(400, "Choose a password you haven’t used just now.")
    auth.check_password(body.new_password, current_user.username, int(sysutil.get_settings(db)["min_password_length"]))
    current_user.hashed_password = auth.hash_password(body.new_password)
    current_user.token_version = (current_user.token_version or 0) + 1      # other devices are signed out
    sysutil.syslog(db, current_user, "user.password_changed", "user", current_user.id, current_user.username)
    db.commit()
    db.refresh(current_user)
    return {"access_token": auth.token_for(current_user), "token_type": "bearer", "user": current_user}


@app.get("/api/me/activity")
def my_activity(limit: int = 60, before_id: Optional[int] = None, board_id: Optional[int] = None,
                db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    q = db.query(models.Activity).filter(models.Activity.user_id == current_user.id)
    if board_id:
        q = q.filter(models.Activity.board_id == board_id)
    if before_id:
        q = q.filter(models.Activity.id < before_id)
    rows = q.order_by(models.Activity.id.desc()).limit(min(max(limit, 1), 200)).all()
    titles = dict(db.query(models.Board.id, models.Board.title).filter(models.Board.id.in_({r.board_id for r in rows if r.board_id})).all())
    out = []
    for r in rows:
        d = schemas.ActivityOut.model_validate(r).model_dump()
        d["board_title"] = titles.get(r.board_id, "")
        out.append(d)
    return out


@app.get("/api/me/tasks")
def my_tasks(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Every card you're assigned to on boards you can still open (newest activity first)."""
    mine = db.query(models.BoardMember.board_id).filter(models.BoardMember.user_id == current_user.id)
    cards = (db.query(models.Card)
             .join(models.card_members, models.card_members.c.card_id == models.Card.id)
             .join(models.List, models.List.id == models.Card.list_id)
             .join(models.Board, models.Board.id == models.List.board_id)
             .filter(models.card_members.c.user_id == current_user.id, models.List.board_id.in_(mine),
                     models.Board.is_archived.is_(False))
             .order_by(models.Card.updated_at.desc()).limit(500).all())
    done_lists = {"done", "completed", "complete", "closed", "shipped", "finished", "released"}
    out = []
    for c in cards:
        out.append({
            "id": c.id, "title": c.title, "board_id": c.list.board_id, "board_title": c.list.board.title, "board_color": c.list.board.color,
            "list": c.list.title, "deadline": c.deadline, "start_date": c.start_date, "created_at": c.created_at, "updated_at": c.updated_at,
            "is_completed": bool(c.is_completed) or c.list.title.strip().lower() in done_lists, "is_archived": c.is_archived,
            "priority": {"name": c.priority.name, "color": c.priority.color} if c.priority else None,
        })
    return out


@app.get("/api/users", response_model=List[schemas.UserOut])
def list_users(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """People you share a board with (everyone, for system admins). Keeps other users' emails private."""
    if current_user.is_admin or current_user.is_support:
        return db.query(models.User).all()
    mine = db.query(models.BoardMember.board_id).filter(models.BoardMember.user_id == current_user.id)
    ids = db.query(models.BoardMember.user_id).filter(models.BoardMember.board_id.in_(mine))
    return db.query(models.User).filter((models.User.id.in_(ids)) | (models.User.id == current_user.id)).all()


@app.get("/api/users/{user_id}/cards", response_model=List[schemas.CardOut])
def get_user_cards(user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    if not db.query(models.User).filter(models.User.id == user_id).first():
        raise HTTPException(status_code=404, detail="User not found")
    q = (db.query(models.Card)
         .join(models.card_members, models.card_members.c.card_id == models.Card.id)
         .join(models.List, models.List.id == models.Card.list_id)
         .filter(models.card_members.c.user_id == user_id, models.Card.is_archived.is_(False)))
    if not current_user.is_admin:
        # only cards on boards the viewer can see: their own boards and demo boards
        mine = db.query(models.BoardMember.board_id).filter(models.BoardMember.user_id == current_user.id)
        demos = db.query(models.Board.id).filter(models.Board.is_demo.is_(True))
        q = q.filter((models.List.board_id.in_(mine)) | (models.List.board_id.in_(demos)))
    return q.all()


# ── System admin ──────────────────────────────────────────────────────────────
# Admin endpoints live in the "System admin" section at the end of this file.
# (Old ones were replaced there: stats, users, boards, members, delete.)


# ── Deadlines (calendar) ─────────────────────────────────────────────────────
@app.get("/api/deadlines")
def get_deadlines(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board_ids = db.query(models.BoardMember.board_id).filter(
        models.BoardMember.user_id == current_user.id
    ).subquery()
    boards = db.query(models.Board).filter(models.Board.id.in_(board_ids), models.Board.is_archived.is_(False)).all()
    result = []
    for board in boards:
        for lst in board.lists:
            if lst.is_archived:
                continue
            for card in lst.cards:
                if card.deadline and not card.is_archived:
                    result.append({
                        "card_id": card.id,
                        "title": card.title,
                        "deadline": card.deadline.isoformat(),
                        "board_id": board.id,
                        "board_title": board.title,
                        "board_color": board.color,
                        "list_title": lst.title,
                        "is_completed": card.is_completed,
                        "start_date": card.start_date.isoformat() if card.start_date else None,
                        "priority": {"name": card.priority.name, "color": card.priority.color} if card.priority else None,
                        "members": [{"id": m.id, "full_name": m.full_name, "avatar_color": m.avatar_color} for m in card.members],
                    })
    return result


# ── Boards ────────────────────────────────────────────────────────────────────
@app.get("/api/boards", response_model=List[schemas.BoardSummary])
def list_boards(archived: bool = False, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _purge_expired_archives(db)
    if not archived:
        demo_copy.ensure_copies(db, current_user)      # everyone gets a private copy of each demo board
    mine = (
        db.query(models.Board).options(joinedload(models.Board.owner))
        .join(models.BoardMember, models.BoardMember.board_id == models.Board.id)
        .filter(models.BoardMember.user_id == current_user.id, models.Board.is_archived.is_(archived))
        .order_by(models.Board.created_at, models.Board.id)
        .all()
    )
    return mine


@app.get("/api/boards/{board_id}/my-copy")
def my_demo_copy(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """For someone opening a demo board they aren't a member of: their private copy (made if needed)."""
    board = _get_board_or_404(board_id, db)
    if not board.is_demo:
        raise HTTPException(404, "Not a demo board")
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id, models.BoardMember.user_id == current_user.id).first()
    if member or board.owner_id == current_user.id:
        return {"id": board.id}
    return {"id": demo_copy.make_copy(db, board, current_user).id}


@app.post("/api/boards", response_model=schemas.BoardOut)
def create_board(board_in: schemas.BoardCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = models.Board(**board_in.model_dump(), owner_id=current_user.id)
    db.add(board)
    db.flush()
    membership = models.BoardMember(board_id=board.id, user_id=current_user.id, role="owner")
    db.add(membership)
    for i, p in enumerate(sysutil.get_settings(db)["default_priorities"]):
        db.add(models.Priority(board_id=board.id, name=p["name"], color=p["color"], position=i))
    _log(db, board.id, current_user, "board.created", "board", board.id, board.title)
    db.commit()
    db.refresh(board)
    return _board_out(board)


@app.get("/api/boards/{board_id}", response_model=schemas.BoardOut)
def get_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _assert_board_member(board_id, current_user.id, db)
    board = _load_board_full(board_id, db)
    _ensure_priorities(board, db)
    return _board_out(board)


@app.put("/api/boards/{board_id}", response_model=schemas.BoardOut)
def update_board(board_id: int, board_in: schemas.BoardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_edit_board", db)
    changed = []
    for k, v in board_in.model_dump(exclude_none=True).items():
        if getattr(board, k) != v:
            changed.append(k)
        setattr(board, k, v)
    if changed:
        _log(db, board_id, current_user, "board.updated", "board", board_id, board.title, "changed " + ", ".join(changed))
    db.commit()
    db.refresh(board)
    manager.send(board_id, {"type": "board_updated", "data": schemas.BoardOut.model_validate(board).model_dump(mode="json")})
    return _board_out(board)


@app.post("/api/boards/{board_id}/archive", response_model=schemas.BoardSummary)
def archive_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403, "Only the board owner can archive it")
    board.is_archived, board.archived_at = True, datetime.now(timezone.utc)
    _log(db, board_id, current_user, "board.archived", "board", board_id, board.title)
    db.commit()
    db.refresh(board)
    return board


@app.post("/api/boards/{board_id}/restore", response_model=schemas.BoardSummary)
def restore_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403, "Only the board owner can restore it")
    board.is_archived, board.archived_at = False, None
    _log(db, board_id, current_user, "board.restored", "board", board_id, board.title)
    db.commit()
    db.refresh(board)
    return board


@app.delete("/api/boards/{board_id}", status_code=204)
def delete_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403, "Only the board owner can delete it")
    if not board.is_archived:
        raise HTTPException(400, "Archive the board first. Archived boards can be restored, or deleted for good.")
    _purge_board_files(board)
    _log_sys = (board.title, board.id)
    db.delete(board)
    sysutil.syslog(db, current_user, "board.deleted", "board", _log_sys[1], _log_sys[0])
    db.commit()


ARCHIVE_KEEP_DAYS = 30
_last_archive_purge = [0.0]


def _purge_expired_archives(db: Session):
    """Boards archived for more than 30 days are deleted for good. Runs at most every 10 minutes per server,
    piggy-backing on board list requests (no background jobs, so it also works on Vercel)."""
    import time
    if time.monotonic() - _last_archive_purge[0] < 600:
        return
    _last_archive_purge[0] = time.monotonic()
    now = datetime.now(timezone.utc)
    # boards archived before we recorded the date start their 30 days now
    db.query(models.Board).filter(models.Board.is_archived.is_(True), models.Board.archived_at.is_(None)).update(
        {"archived_at": now}, synchronize_session=False)
    old = db.query(models.Board).filter(models.Board.is_archived.is_(True),
                                        models.Board.archived_at < now - timedelta(days=ARCHIVE_KEEP_DAYS)).all()
    for b in old:
        _purge_board_files(b)
        sysutil.syslog(db, None, "board.auto_deleted", "board", b.id, b.title, f"archived over {ARCHIVE_KEEP_DAYS} days")
        db.delete(b)
    db.commit()


@app.post("/api/boards/{board_id}/cover", response_model=schemas.BoardSummary)
def upload_board_cover(board_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_edit_board", db)
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        raise HTTPException(400, "Unsupported file type")
    filename = f"board_{board_id}_{int(__import__('time').time())}{ext}"
    content = file.file.read(5 * 1024 * 1024 + 1)
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(413, "Cover image is too large (limit 5 MB).")
    storage.save(filename, content, file.content_type or "image/" + ext.lstrip("."))
    if board.cover_image_url:
        storage.delete(board.cover_image_url)
    board.cover_image_url = f"/uploads/{filename}"
    db.commit()
    db.refresh(board)
    return board


@app.delete("/api/boards/{board_id}/cover", status_code=204)
def remove_board_cover(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_edit_board", db)
    if board.cover_image_url:
        storage.delete(board.cover_image_url)
    board.cover_image_url = None
    db.commit()


# ── Board Members ─────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def list_board_members(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


@app.post("/api/boards/{board_id}/members", response_model=schemas.BoardMemberOut, status_code=201)
def add_board_member(board_id: int, body: schemas.BoardMemberAdd, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_members", db)
    if not db.query(models.User).filter(models.User.id == body.user_id).first():
        raise HTTPException(404, "User not found")
    existing = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == body.user_id,
    ).first()
    if existing:
        raise HTTPException(409, "User is already a member")
    _assert_room_for_collaborator(board, db)
    member = models.BoardMember(board_id=board_id, user_id=body.user_id, role=body.role)
    db.add(member)
    added = db.query(models.User).filter(models.User.id == body.user_id).first()
    _log(db, board_id, current_user, "member.added", "member", body.user_id, added.full_name if added else "", f"as {body.role}")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_added", "user_id": body.user_id})
    return member


@app.put("/api/boards/{board_id}/members/{user_id}", response_model=schemas.BoardMemberOut)
def update_board_member(board_id: int, user_id: int, body: schemas.BoardMemberUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
    if body.role not in ("owner", "admin", "member"):
        raise HTTPException(400, "Role must be owner, admin or member")
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member:
        raise HTTPException(404, "Member not found")
    is_owner = board.owner_id == current_user.id or current_user.is_admin
    if user_id == board.owner_id:
        raise HTTPException(400, "The owner's role can't be changed. Make someone else the owner instead.")
    if (body.role == "owner" or member.role == "admin") and not is_owner:
        raise HTTPException(403, "Only the board owner can change an admin's role or hand the board over")
    old_role = member.role
    if body.role == "owner":
        # hand the board over: the old owner stays on as an admin
        old = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id,
                                                  models.BoardMember.user_id == board.owner_id).first()
        if old:
            old.role = "admin"
        board.owner_id = user_id
        member.custom_role_id = None
    member.role = body.role
    if body.role == "admin":
        member.custom_role_id = None
    target = db.query(models.User).filter(models.User.id == user_id).first()
    _log(db, board_id, current_user, "member.role_changed", "member", user_id, target.full_name if target else "", f"{old_role} → {body.role}")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_updated", "user_id": user_id, "role": body.role})
    return member


@app.put("/api/boards/{board_id}/members/{user_id}/permissions", response_model=schemas.BoardMemberOut)
def update_member_permissions(board_id: int, user_id: int, body: schemas.MemberPermsUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Give one person exceptions to their role: allow or block single actions just for them."""
    board = _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id,
                                                 models.BoardMember.user_id == user_id).first()
    if not member:
        raise HTTPException(404, "Member not found")
    if member.role == "owner" or user_id == board.owner_id:
        raise HTTPException(400, "The owner can always do everything")
    if member.role == "admin" and board.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(403, "Only the board owner can change an admin's permissions")
    cur = member.overrides
    for k, v in (body.overrides or {}).items():
        if k not in PERM_FIELDS:
            raise HTTPException(400, f"Unknown permission: {k}")
        if v is None:
            cur.pop(k, None)
        else:
            cur[k] = bool(v)
    member.perm_overrides = _json.dumps(cur) if cur else None
    target = db.get(models.User, user_id)
    _log(db, board_id, current_user, "member.permissions", "member", user_id, target.full_name if target else "",
         ", ".join(f"{k}={'on' if v else 'off'}" for k, v in cur.items()) or "back to their role")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_updated", "user_id": user_id})
    return member


@app.delete("/api/boards/{board_id}/members/{user_id}", status_code=204)
def remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_members", db)
    if user_id == board.owner_id:
        raise HTTPException(400, "Cannot remove the board owner")
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if member and member.role == "admin" and board.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(403, "Only the board owner can remove an admin")
    if not member:
        raise HTTPException(404, "Member not found")
    target = db.query(models.User).filter(models.User.id == user_id).first()
    _log(db, board_id, current_user, "member.removed", "member", user_id, target.full_name if target else "")
    _drop_member(board_id, member, db)
    db.commit()
    manager.send(board_id, {"type": "member_removed", "user_id": user_id})


def _drop_member(board_id: int, member: models.BoardMember, db: Session):
    """Take someone off the board: off every card they were assigned to here, then out of the members."""
    card_ids = db.query(models.Card.id).join(models.List, models.List.id == models.Card.list_id).filter(models.List.board_id == board_id)
    db.execute(models.card_members.delete().where(models.card_members.c.user_id == member.user_id,
                                                  models.card_members.c.card_id.in_(card_ids)))
    db.delete(member)


@app.post("/api/boards/{board_id}/leave", status_code=204)
def leave_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Leave a board you joined. The owner can't leave; they hand the board over (or archive it) instead."""
    board = _get_board_or_404(board_id, db)
    if board.owner_id == current_user.id:
        raise HTTPException(400, "You own this board. Make someone else the owner first (Members), or archive the board.")
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id,
                                                 models.BoardMember.user_id == current_user.id).first()
    if not member:
        raise HTTPException(404, "You're not a member of this board")
    _log(db, board_id, current_user, "member.left", "member", current_user.id, current_user.full_name)
    _drop_member(board_id, member, db)
    db.commit()
    manager.send(board_id, {"type": "member_removed", "user_id": current_user.id})


# ── Board Permissions ─────────────────────────────────────────────────────────
_PERM_DEFAULTS = {
    "admin":  dict(can_add_list=True,  can_delete_list=True,  can_add_card=True,  can_delete_card=True,  can_edit_card=True,  can_assign_members=True,  can_manage_labels=True,  can_manage_members=True,  can_invite=True, can_edit_board=True),
    "member": dict(can_add_list=False, can_delete_list=False, can_add_card=True,  can_delete_card=False, can_edit_card=True,  can_assign_members=False, can_manage_labels=False, can_manage_members=False, can_invite=True, can_edit_board=False),
}


def _get_or_create_perm(board_id: int, role: str, db: Session) -> models.BoardPermission:
    perm = db.query(models.BoardPermission).filter(
        models.BoardPermission.board_id == board_id,
        models.BoardPermission.role == role,
    ).first()
    if not perm:
        perm = models.BoardPermission(board_id=board_id, role=role, **_PERM_DEFAULTS[role])
        db.add(perm)
        db.commit()
        db.refresh(perm)
    return perm


@app.get("/api/boards/{board_id}/permissions", response_model=List[schemas.BoardPermissionOut])
def get_board_permissions(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return [_get_or_create_perm(board_id, role, db) for role in ("admin", "member")]


@app.put("/api/boards/{board_id}/permissions/{role}", response_model=schemas.BoardPermissionOut)
def update_board_permissions(board_id: int, role: str, body: schemas.BoardPermissionUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403, "Only the board owner can modify permissions")
    if role not in ("admin", "member"):
        raise HTTPException(400, "Role must be 'admin' or 'member'")
    perm = _get_or_create_perm(board_id, role, db)
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(perm, k, v)
    _log(db, board_id, current_user, "permissions.updated", "permissions", perm.id, f"{role} role",
         ", ".join(f"{k}={'on' if v else 'off'}" for k, v in body.model_dump(exclude_none=True).items()))
    db.commit()
    db.refresh(perm)
    manager.send(board_id, {
        "type": "permissions_updated",
        "data": schemas.BoardPermissionOut.model_validate(perm).model_dump(mode="json"),
    })
    return perm


# ── Board Invites ─────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/invites", response_model=List[schemas.BoardInviteOut])
def list_invites(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.BoardInvite).filter(models.BoardInvite.board_id == board_id).all()


@app.post("/api/boards/{board_id}/invites", response_model=schemas.BoardInviteOut, status_code=201)
def create_invite(board_id: int, body: schemas.BoardInviteCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_invite", db)
    invite = models.BoardInvite(
        board_id=board_id,
        created_by=current_user.id,
        token=secrets.token_hex(16),
        max_uses=body.max_uses,
        expires_at=body.expires_at,
    )
    db.add(invite)
    _log(db, board_id, current_user, "invite.created", "invite", None, board.title)
    db.commit()
    db.refresh(invite)
    return invite


@app.delete("/api/boards/{board_id}/invites/{invite_id}", status_code=204)
def revoke_invite(board_id: int, invite_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    invite = db.query(models.BoardInvite).filter(
        models.BoardInvite.id == invite_id,
        models.BoardInvite.board_id == board_id,
    ).first()
    if not invite:
        raise HTTPException(404, "Invite not found")
    if invite.created_by != current_user.id:       # your own links you can always revoke
        _assert_board_admin(board_id, current_user, db)
    invite.is_active = False
    _log(db, board_id, current_user, "invite.revoked", "invite", invite_id)
    db.commit()


@app.get("/api/boards/{board_id}/collaborator-quota", response_model=schemas.CollaboratorQuota)
def get_collaborator_quota(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    used, limit = _owner_collaborator_total(board.owner_id, db), _collaborator_limit(board)
    return {"used": used, "limit": limit, "locked": limit is not None and used > limit,
            "board_used": _collaborator_count(board, db)}


# ── Public invite endpoints ───────────────────────────────────────────────────
@app.get("/api/invite/{token}", response_model=schemas.InviteInfo)
def get_invite_info(token: str, db: Session = Depends(get_db)):
    from datetime import datetime, timezone
    invite = db.query(models.BoardInvite).filter(models.BoardInvite.token == token).first()
    if not invite:
        raise HTTPException(404, "Invite not found")
    board = invite.board
    return schemas.InviteInfo(
        board_id=board.id,
        board_title=board.title,
        board_color=board.color,
        token=invite.token,
        is_active=invite.is_active,
        uses_count=invite.uses_count,
        max_uses=invite.max_uses,
        expires_at=invite.expires_at,
        board_full=_board_is_full(board, db),
    )


@app.post("/api/invite/{token}/join", response_model=schemas.BoardMemberOut)
def join_via_invite(token: str, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    from datetime import datetime, timezone
    invite = db.query(models.BoardInvite).filter(models.BoardInvite.token == token).first()
    if not invite or not invite.is_active:
        raise HTTPException(400, "Invalid or inactive invite link")
    if invite.expires_at and invite.expires_at < datetime.now(timezone.utc):
        raise HTTPException(400, "Invite link has expired")
    if invite.max_uses is not None and invite.uses_count >= invite.max_uses:
        raise HTTPException(400, "Invite link has reached its maximum uses")
    existing = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == invite.board_id,
        models.BoardMember.user_id == current_user.id,
    ).first()
    if existing:
        raise HTTPException(409, "Already a member of this board")
    _assert_room_for_collaborator(invite.board, db)
    member = models.BoardMember(board_id=invite.board_id, user_id=current_user.id, role="member")
    db.add(member)
    invite.uses_count += 1
    _log(db, invite.board_id, current_user, "member.joined", "member", current_user.id, current_user.full_name, "via invite link")
    db.commit()
    db.refresh(member)
    return member


# ── Labels (board-scoped) ─────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/labels", response_model=List[schemas.LabelOut])
def list_labels(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.Label).filter(models.Label.board_id == board_id).all()


@app.post("/api/boards/{board_id}/labels", response_model=schemas.LabelOut)
def create_label(board_id: int, label_in: schemas.LabelCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_labels", db)
    label = models.Label(**label_in.model_dump(), board_id=board_id)
    db.add(label)
    db.commit()
    db.refresh(label)
    manager.send(board_id, {"type": "label_created", "data": schemas.LabelOut.model_validate(label).model_dump(mode="json")})
    return label


@app.put("/api/labels/{label_id}", response_model=schemas.LabelOut)
def update_label(label_id: int, label_in: schemas.LabelUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    _check_perm(label.board_id, current_user, "can_manage_labels", db)
    for k, v in label_in.model_dump(exclude_none=True).items():
        setattr(label, k, v)
    db.commit()
    db.refresh(label)
    manager.send(label.board_id, {"type": "label_updated", "data": schemas.LabelOut.model_validate(label).model_dump(mode="json")})
    return label


@app.delete("/api/labels/{label_id}", status_code=204)
def delete_label(label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    board_id = label.board_id
    _check_perm(board_id, current_user, "can_manage_labels", db)
    db.delete(label)
    db.commit()
    manager.send(board_id, {"type": "label_deleted", "label_id": label_id})


# ── Card-label toggle ─────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/labels/{label_id}", status_code=204)
def add_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label.board_id != card.list.board_id:
        raise HTTPException(400, "That label belongs to another board")
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    if label not in card.labels:
        card.labels.append(label)
        board_id = card.list.board_id
        _log(db, board_id, current_user, "card.label_added", "card", card.id, card.title, label.name or label.color, card_id=card.id)
        db.commit()
        db.refresh(card)
        _broadcast_card(board_id, card)


@app.delete("/api/cards/{card_id}/labels/{label_id}", status_code=204)
def remove_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    if label in card.labels:
        card.labels.remove(label)
        board_id = card.list.board_id
        _log(db, board_id, current_user, "card.label_removed", "card", card.id, card.title, label.name or label.color, card_id=card.id)
        db.commit()
        db.refresh(card)
        _broadcast_card(board_id, card)


# ── Card-member toggle ────────────────────────────────────────────────────────
def _is_board_member(board_id: int, user_id: int, db: Session) -> bool:
    """Owner or anyone who joined the board (directly or through an invite link)."""
    board = db.query(models.Board).filter(models.Board.id == board_id).first()
    if board and board.owner_id == user_id:
        return True
    return db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id, models.BoardMember.user_id == user_id).first() is not None


@app.post("/api/cards/{card_id}/members/{user_id}", status_code=204)
def add_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_assign_members", db)
    if not _is_board_member(board_id, user.id, db):
        raise HTTPException(400, f"{user.full_name} is not a member of this board. Invite them to the board first.")
    if user not in card.members:
        card.members.append(user)
        _log(db, board_id, current_user, "card.member_added", "card", card.id, card.title, user.full_name, card_id=card.id)
        _notify(db, [user.id], current_user, "assigned",
                f'{current_user.full_name} assigned you to "{card.title}"', board_id, card.id)
        db.commit()
        db.refresh(card)
        _broadcast_card(board_id, card)


@app.delete("/api/cards/{card_id}/members/{user_id}", status_code=204)
def remove_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_assign_members", db)
    if user in card.members:
        card.members.remove(user)
        _log(db, board_id, current_user, "card.member_removed", "card", card.id, card.title, user.full_name, card_id=card.id)
        db.commit()
        db.refresh(card)
        _broadcast_card(board_id, card)


# ── Lists ─────────────────────────────────────────────────────────────────────
def _list_out(lst: models.List) -> schemas.ListOut:
    out = schemas.ListOut.model_validate(lst)
    out.cards = [c for c in out.cards if not c.is_archived]
    return out


# ── List rules ("Manage list") ────────────────────────────────────────────────
def _can_use_list(lst: models.List, user: models.User, db: Session) -> bool:
    """May this person move cards into or out of a list that is limited to certain roles?"""
    allowed = set(schemas._json_list(lst.allowed_roles))
    if not allowed or user.is_admin or lst.board.owner_id == user.id:
        return True
    m = db.query(models.BoardMember).filter(models.BoardMember.board_id == lst.board_id, models.BoardMember.user_id == user.id).first()
    if not m:
        return False
    if m.role == "owner":
        return True
    if m.role == "admin":
        return "admin" in allowed
    if m.custom_role_id:
        return f"role:{m.custom_role_id}" in allowed
    return "member" in allowed


def _who_can(lst: models.List, db: Session) -> str:
    names = ["the owner"]
    roles = {f"role:{r.id}": r.name for r in db.query(models.BoardRole).filter(models.BoardRole.board_id == lst.board_id).all()}
    for t in schemas._json_list(lst.allowed_roles):
        names.append({"admin": "board admins", "member": "members"}.get(t) or roles.get(t, "a removed role"))
    return ", ".join(names[:-1]) + " and " + names[-1] if len(names) > 1 else names[0]


def _check_enter(lst: models.List, user: models.User, db: Session, card_id: Optional[int] = None, from_list: Optional[models.List] = None):
    """Raise if this card may not leave `from_list` or enter `lst`."""
    if from_list is not None and from_list.id != lst.id and not _can_use_list(from_list, user, db):
        raise HTTPException(403, f"Only {_who_can(from_list, db)} can move cards out of “{from_list.title}”.")
    if from_list is not None and from_list.id == lst.id:
        return
    if not _can_use_list(lst, user, db):
        raise HTTPException(403, f"Only {_who_can(lst, db)} can move cards into “{lst.title}”.")
    if lst.wip_limit:
        q = db.query(models.Card).filter(models.Card.list_id == lst.id, models.Card.is_archived.is_(False))
        if card_id:
            q = q.filter(models.Card.id != card_id)
        if q.count() >= lst.wip_limit:
            raise HTTPException(400, f"“{lst.title}” is full: it allows {lst.wip_limit} card{'s' if lst.wip_limit != 1 else ''} at a time.")


def _apply_enter(lst: models.List, card: models.Card, user: models.User, db: Session, from_list: Optional[models.List] = None) -> bool:
    """Run the list's automatic actions for a card that just arrived. Returns True if the card changed."""
    changed = False
    if from_list is not None and from_list.reopen_on_leave and card.is_completed and not lst.auto_complete:
        card.is_completed = False
        _log(db, lst.board_id, user, "card.reopened", "card", card.id, card.title, f"automatically, left {from_list.title}", card_id=card.id)
        changed = True
    if lst.auto_complete and not card.is_completed:
        card.is_completed = True
        _log(db, lst.board_id, user, "card.completed", "card", card.id, card.title, f"automatically, moved to {lst.title}", card_id=card.id)
        changed = True
    member_ids = {m.user_id for m in lst.board.members} | {lst.board.owner_id}
    have = {m.id for m in card.members}
    for uid in schemas._json_list(lst.auto_assign_ids):
        if uid in member_ids and uid not in have:
            u = db.query(models.User).filter(models.User.id == uid).first()
            if u:
                card.members.append(u)
                _log(db, lst.board_id, user, "card.member_added", "card", card.id, card.title, f"{u.full_name} (auto, {lst.title})", card_id=card.id)
                _notify(db, [u.id], user, "assigned", f'You were added to "{card.title}" when it moved to {lst.title}', lst.board_id, card.id)
                changed = True
    watchers = [uid for uid in schemas._json_list(lst.notify_ids) if uid in member_ids]
    if watchers:
        _notify(db, watchers, user, "list_arrival", f'"{card.title}" arrived in {lst.title}', lst.board_id, card.id)
    return changed


@app.put("/api/lists/{list_id}/settings", response_model=schemas.ListOut)
def update_list_settings(list_id: int, body: schemas.ListSettings, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board = lst.board
    m = db.query(models.BoardMember).filter(models.BoardMember.board_id == board.id, models.BoardMember.user_id == current_user.id).first()
    if not (current_user.is_admin or board.owner_id == current_user.id or (m and m.role in ("owner", "admin"))):
        raise HTTPException(403, "Only the board owner and board admins can manage lists")
    ch = body.model_dump(exclude_unset=True)
    if "title" in ch:
        ch["title"] = (ch["title"] or "").strip()[:100]
        if not ch["title"]:
            raise HTTPException(400, "The list needs a name")
    if "description" in ch:
        ch["description"] = (ch["description"] or "").strip()[:500] or None
    if "wip_limit" in ch:
        if ch["wip_limit"] in (None, 0):
            ch["wip_limit"] = None
        elif not (1 <= ch["wip_limit"] <= 500):
            raise HTTPException(400, "The card limit must be between 1 and 500")
    if "allowed_roles" in ch:
        valid = {"admin", "member"} | {f"role:{r.id}" for r in db.query(models.BoardRole).filter(models.BoardRole.board_id == board.id).all()}
        bad = [t for t in ch["allowed_roles"] if t not in valid]
        if bad:
            raise HTTPException(400, "Unknown role in the list permissions")
        ch["allowed_roles"] = _json.dumps(sorted(set(ch["allowed_roles"]))) if ch["allowed_roles"] else None
    member_ids = {x.user_id for x in board.members} | {board.owner_id}
    for k in ("auto_assign_ids", "notify_ids"):
        if k in ch:
            ids = sorted({i for i in (ch[k] or []) if i in member_ids})
            ch[k] = _json.dumps(ids) if ids else None
    old_title = lst.title
    for k, v in ch.items():
        setattr(lst, k, v)
    _log(db, board.id, current_user, "list.settings_changed", "list", lst.id, lst.title,
         f'"{old_title}" → "{lst.title}"' if lst.title != old_title else "rules updated")
    db.commit()
    db.refresh(lst)
    out = _list_out(lst)
    manager.send(board.id, {"type": "list_updated", "data": out.model_dump(mode="json")})
    return out


@app.post("/api/boards/{board_id}/lists", response_model=schemas.ListOut)
def create_list(board_id: int, list_in: schemas.ListCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_add_list", db)
    max_pos = db.query(models.List).filter(models.List.board_id == board_id).count()
    lst = models.List(**list_in.model_dump(), board_id=board_id, position=max_pos)
    db.add(lst)
    db.flush()
    _log(db, board_id, current_user, "list.created", "list", lst.id, lst.title)
    db.commit()
    db.refresh(lst)
    manager.send(board_id, {"type": "list_created", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return lst


@app.put("/api/lists/{list_id}", response_model=schemas.ListOut)
def update_list(list_id: int, list_in: schemas.ListUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _check_perm(board_id, current_user, "can_add_list", db)
    old_title = lst.title
    for k, v in list_in.model_dump(exclude_none=True).items():
        setattr(lst, k, v)
    if lst.title != old_title:
        _log(db, board_id, current_user, "list.renamed", "list", lst.id, lst.title, f'"{old_title}" → "{lst.title}"')
    db.commit()
    db.refresh(lst)
    manager.send(board_id, {"type": "list_updated", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return _list_out(lst)


@app.delete("/api/lists/{list_id}", status_code=204)
def delete_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _check_perm(board_id, current_user, "can_delete_list", db)
    _log(db, board_id, current_user, "list.deleted", "list", lst.id, lst.title, f"{len(lst.cards)} cards removed")
    db.delete(lst)
    db.commit()
    manager.send(board_id, {"type": "list_deleted", "list_id": list_id})


@app.post("/api/lists/{list_id}/archive", status_code=204)
def archive_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_delete_list", db)
    lst.is_archived, lst.archived_at = True, datetime.now(timezone.utc)
    _log(db, lst.board_id, current_user, "list.archived", "list", lst.id, lst.title)
    db.commit()
    manager.send(lst.board_id, {"type": "list_deleted", "list_id": list_id})


@app.post("/api/lists/{list_id}/restore", response_model=schemas.ListOut)
def restore_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_delete_list", db)
    lst.is_archived, lst.archived_at = False, None
    lst.position = db.query(models.List).filter(models.List.board_id == lst.board_id, models.List.is_archived.is_(False)).count()
    _log(db, lst.board_id, current_user, "list.restored", "list", lst.id, lst.title)
    db.commit()
    db.refresh(lst)
    out = _list_out(lst)
    manager.send(lst.board_id, {"type": "list_created", "data": out.model_dump(mode="json")})
    return out


@app.patch("/api/boards/{board_id}/lists/reorder", status_code=204)
def reorder_lists(board_id: int, body: schemas.ReorderLists, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _assert_board_member(board_id, current_user.id, db)
    existing = {l.id: l for l in db.query(models.List).filter(models.List.board_id == board_id).all()}
    moved = [existing[i] for pos, i in enumerate(body.list_ids) if i in existing and existing[i].position != pos]
    for pos, list_id in enumerate(body.list_ids):
        if list_id in existing:
            existing[list_id].position = pos
    if moved:
        _log(db, board_id, current_user, "list.reordered", "list", moved[0].id, moved[0].title, "lists were rearranged")
    db.commit()
    manager.send(board_id, {"type": "lists_reordered", "board_id": board_id, "list_ids": body.list_ids})


# ── Cards ─────────────────────────────────────────────────────────────────────
@app.post("/api/lists/{list_id}/cards", response_model=schemas.CardOut)
def create_card(list_id: int, card_in: schemas.CardCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_add_card", db)
    _check_enter(lst, current_user, db)
    max_pos = db.query(models.Card).filter(models.Card.list_id == list_id, models.Card.is_archived.is_(False)).count()
    card = models.Card(**card_in.model_dump(), list_id=list_id, position=max_pos)
    db.add(card)
    db.flush()
    _log(db, lst.board_id, current_user, "card.created", "card", card.id, card.title, f"in {lst.title}", card_id=card.id)
    _apply_enter(lst, card, current_user, db)
    db.commit()
    db.refresh(card)
    _broadcast_card(lst.board_id, card, "card_created")
    _detect_duplicates(card, current_user, db)
    return card


@app.get("/api/cards/{card_id}", response_model=schemas.CardOut)
def get_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    _assert_board_member(card.list.board_id, current_user.id, db)
    return card


def _fmt_dt(d) -> str:
    return d.strftime("%b %d, %Y %H:%M") if d else "none"


def _naive(d):
    return d.replace(tzinfo=None) if d is not None else None


@app.put("/api/cards/{card_id}", response_model=schemas.CardOut)
def update_card(card_id: int, card_in: schemas.CardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)

    changes = card_in.model_dump(exclude_unset=True)
    if "title" in changes and not (changes["title"] or "").strip():
        changes.pop("title")
    if changes.get("priority_id") is not None:
        if not db.query(models.Priority).filter(models.Priority.id == changes["priority_id"], models.Priority.board_id == board_id).first():
            raise HTTPException(400, "Priority does not belong to this board")
    if changes.get("list_id") is not None and changes["list_id"] != card.list_id:
        target = db.query(models.List).filter(models.List.id == changes["list_id"], models.List.board_id == board_id).first()
        if not target:
            raise HTTPException(400, "Target list is not on this board")
        _check_enter(target, current_user, db, card.id, card.list)
        entering = (target, card.list)
    else:
        entering = None

    old_list_title = card.list.title
    for k, v in changes.items():
        old = getattr(card, k)
        if k in ("deadline", "start_date"):
            if _naive(old) == _naive(v):
                continue
            label = "due" if k == "deadline" else "start"
            _log(db, board_id, current_user, f"card.{label}_changed", "card", card.id, card.title,
                 f"{_fmt_dt(old)} → {_fmt_dt(v)}", card_id=card.id)
        elif old == v:
            continue
        elif k == "title":
            _log(db, board_id, current_user, "card.renamed", "card", card.id, v, f'"{old}" → "{v}"', card_id=card.id)
        elif k == "description":
            _log(db, board_id, current_user, "card.description_updated", "card", card.id, card.title, card_id=card.id)
        elif k == "priority_id":
            old_name = card.priority.name if card.priority else "none"
            new_p = db.query(models.Priority).filter(models.Priority.id == v).first() if v else None
            _log(db, board_id, current_user, "card.priority_changed", "card", card.id, card.title,
                 f"{old_name} → {new_p.name if new_p else 'none'}", card_id=card.id)
        elif k == "cover_color":
            _log(db, board_id, current_user, "card.cover_changed", "card", card.id, card.title, card_id=card.id)
        elif k == "is_completed":
            _log(db, board_id, current_user, "card.completed" if v else "card.reopened", "card", card.id, card.title, card_id=card.id)
        elif k == "list_id":
            new_list = db.query(models.List).filter(models.List.id == v).first()
            _log(db, board_id, current_user, "card.moved", "card", card.id, card.title,
                 f"{old_list_title} → {new_list.title}", card_id=card.id)
            if "position" not in changes:
                card.position = db.query(models.Card).filter(models.Card.list_id == v, models.Card.is_archived.is_(False)).count()
        setattr(card, k, v)
    if entering:
        _apply_enter(entering[0], card, current_user, db, entering[1])
    db.commit()
    db.refresh(card)
    _broadcast_card(board_id, card)
    if "title" in changes or "description" in changes:
        _detect_duplicates(card, current_user, db)
    return card


@app.delete("/api/cards/{card_id}", status_code=204)
def delete_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_delete_card", db)
    _log(db, board_id, current_user, "card.deleted", "card", card.id, card.title, f"from {card.list.title}", card_id=card.id)
    db.delete(card)
    db.commit()
    manager.send(board_id, {"type": "card_deleted", "card_id": card_id})


@app.post("/api/cards/{card_id}/archive", response_model=schemas.CardOut)
def archive_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)
    card.is_archived, card.archived_at = True, datetime.now(timezone.utc)
    _log(db, board_id, current_user, "card.archived", "card", card.id, card.title, f"from {card.list.title}", card_id=card.id)
    db.commit()
    db.refresh(card)
    manager.send(board_id, {"type": "card_deleted", "card_id": card_id})
    return card


@app.post("/api/cards/{card_id}/restore", response_model=schemas.CardOut)
def restore_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)
    card.is_archived, card.archived_at = False, None
    card.position = db.query(models.Card).filter(models.Card.list_id == card.list_id, models.Card.is_archived.is_(False)).count()
    _log(db, board_id, current_user, "card.restored", "card", card.id, card.title, f"to {card.list.title}", card_id=card.id)
    db.commit()
    db.refresh(card)
    if not card.list.is_archived:
        _broadcast_card(board_id, card, "card_created")
    return card


@app.patch("/api/lists/{list_id}/cards/reorder", status_code=204)
def reorder_cards(list_id: int, body: schemas.ReorderCards, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _assert_board_member(board_id, current_user.id, db)
    cards = {c.id: c for c in db.query(models.Card).filter(models.Card.id.in_(body.card_ids)).all()}
    arriving = [(c, c.list) for c in cards.values() if c.list_id != list_id and c.list and c.list.board_id == board_id]
    for c, old in arriving:                       # check every rule before changing anything
        _check_enter(lst, current_user, db, c.id, old)
    effects = False
    for pos, card_id in enumerate(body.card_ids):
        c = cards.get(card_id)
        if not c or (c.list and c.list.board_id != board_id):
            continue
        if c.list_id != list_id:
            old = c.list
            _log(db, board_id, current_user, "card.moved", "card", c.id, c.title,
                 f"{old.title if old else '?'} → {lst.title}", card_id=c.id)
            c.list_id = list_id
            effects = _apply_enter(lst, c, current_user, db, old) or effects
        c.position = pos
    db.commit()
    manager.send(board_id, {"type": "cards_reordered", "list_id": list_id, "card_ids": body.card_ids})
    if effects:
        manager.send(board_id, {"type": "board_refresh", "board_id": board_id})


# ── Archive (lists + cards) ───────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/archive", response_model=schemas.ArchiveOut)
def get_archive(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    cards = (
        db.query(models.Card).join(models.List, models.List.id == models.Card.list_id)
        .filter(models.List.board_id == board_id, models.Card.is_archived.is_(True))
        .order_by(models.Card.archived_at.desc()).all()
    )
    lists = db.query(models.List).filter(models.List.board_id == board_id, models.List.is_archived.is_(True)).all()
    return {
        "cards": [{**schemas.CardOut.model_validate(c).model_dump(), "list_title": c.list.title} for c in cards],
        "lists": [schemas.ListOut.model_validate(l) for l in lists],
    }


# ── Priorities (board-scoped, add / rename / delete) ──────────────────────────
@app.get("/api/boards/{board_id}/priorities", response_model=List[schemas.PriorityOut])
def list_priorities(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    _ensure_priorities(board, db)
    return db.query(models.Priority).filter(models.Priority.board_id == board_id).order_by(models.Priority.position).all()


@app.post("/api/boards/{board_id}/priorities", response_model=schemas.PriorityOut, status_code=201)
def create_priority(board_id: int, body: schemas.PriorityCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_labels", db)
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Priority name is required")
    if db.query(models.Priority).filter(models.Priority.board_id == board_id, models.Priority.name.ilike(name)).first():
        raise HTTPException(409, "A priority with that name already exists")
    pos = db.query(models.Priority).filter(models.Priority.board_id == board_id).count()
    pr = models.Priority(board_id=board_id, name=name[:40], color=body.color, position=pos)
    db.add(pr)
    db.flush()
    _log(db, board_id, current_user, "priority.created", "priority", pr.id, pr.name)
    db.commit()
    db.refresh(pr)
    manager.send(board_id, {"type": "priority_created", "data": schemas.PriorityOut.model_validate(pr).model_dump(mode="json")})
    return pr


@app.put("/api/priorities/{priority_id}", response_model=schemas.PriorityOut)
def update_priority(priority_id: int, body: schemas.PriorityUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    pr = db.query(models.Priority).filter(models.Priority.id == priority_id).first()
    if not pr:
        raise HTTPException(404)
    _check_perm(pr.board_id, current_user, "can_manage_labels", db)
    old = pr.name
    data = body.model_dump(exclude_none=True)
    if "name" in data:
        data["name"] = data["name"].strip()[:40]
        if not data["name"]:
            raise HTTPException(400, "Priority name is required")
        clash = db.query(models.Priority).filter(models.Priority.board_id == pr.board_id, models.Priority.name.ilike(data["name"]), models.Priority.id != pr.id).first()
        if clash:
            raise HTTPException(409, "A priority with that name already exists")
    for k, v in data.items():
        setattr(pr, k, v)
    _log(db, pr.board_id, current_user, "priority.updated", "priority", pr.id, pr.name, f'"{old}" → "{pr.name}"' if old != pr.name else "color changed")
    db.commit()
    db.refresh(pr)
    manager.send(pr.board_id, {"type": "priority_updated", "data": schemas.PriorityOut.model_validate(pr).model_dump(mode="json")})
    return pr


@app.delete("/api/priorities/{priority_id}", status_code=204)
def delete_priority(priority_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    pr = db.query(models.Priority).filter(models.Priority.id == priority_id).first()
    if not pr:
        raise HTTPException(404)
    board_id = pr.board_id
    _check_perm(board_id, current_user, "can_manage_labels", db)
    in_use = db.query(models.Card).filter(models.Card.priority_id == priority_id).update({"priority_id": None})
    _log(db, board_id, current_user, "priority.deleted", "priority", pr.id, pr.name, f"removed from {in_use} card(s)")
    db.delete(pr)
    db.commit()
    manager.send(board_id, {"type": "priority_deleted", "priority_id": priority_id})


# ── Checklists ────────────────────────────────────────────────────────────────
def _checklist_response(db: Session, card: models.Card):
    card_id = card.id
    board_id = card.list.board_id
    db.commit()
    db.expire_all()
    card = _card_or_404(card_id, db)
    _broadcast_card(board_id, card)
    return card


@app.post("/api/cards/{card_id}/checklists", response_model=schemas.CardOut)
def create_checklist(card_id: int, body: schemas.ChecklistCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    title = (body.title or "Checklist").strip()[:100] or "Checklist"
    db.add(models.Checklist(card_id=card_id, title=title, position=len(card.checklists)))
    _log(db, card.list.board_id, current_user, "checklist.added", "card", card.id, card.title, title, card_id=card.id)
    return _checklist_response(db, card)


@app.put("/api/checklists/{checklist_id}", response_model=schemas.CardOut)
def rename_checklist(checklist_id: int, body: schemas.ChecklistUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    cl = db.query(models.Checklist).filter(models.Checklist.id == checklist_id).first()
    if not cl:
        raise HTTPException(404)
    card = cl.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    cl.title = body.title.strip()[:100] or cl.title
    return _checklist_response(db, card)


@app.delete("/api/checklists/{checklist_id}", response_model=schemas.CardOut)
def delete_checklist(checklist_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    cl = db.query(models.Checklist).filter(models.Checklist.id == checklist_id).first()
    if not cl:
        raise HTTPException(404)
    card = cl.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    _log(db, card.list.board_id, current_user, "checklist.removed", "card", card.id, card.title, cl.title, card_id=card.id)
    db.delete(cl)
    return _checklist_response(db, card)


@app.post("/api/checklists/{checklist_id}/items", response_model=schemas.CardOut)
def add_checklist_item(checklist_id: int, body: schemas.ChecklistItemCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    cl = db.query(models.Checklist).filter(models.Checklist.id == checklist_id).first()
    if not cl:
        raise HTTPException(404)
    card = cl.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    text_ = body.text.strip()[:300]
    if not text_:
        raise HTTPException(400, "Item text is required")
    db.add(models.ChecklistItem(checklist_id=cl.id, text=text_, position=len(cl.items)))
    _log(db, card.list.board_id, current_user, "checklist.item_added", "card", card.id, card.title, text_, card_id=card.id)
    return _checklist_response(db, card)


@app.put("/api/checklist-items/{item_id}", response_model=schemas.CardOut)
def update_checklist_item(item_id: int, body: schemas.ChecklistItemUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    item = db.query(models.ChecklistItem).filter(models.ChecklistItem.id == item_id).first()
    if not item:
        raise HTTPException(404)
    card = item.checklist.card
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)
    if body.text is not None and body.text.strip():
        item.text = body.text.strip()[:300]
    if body.is_done is not None and body.is_done != item.is_done:
        item.is_done = body.is_done
        _log(db, board_id, current_user, "checklist.item_done" if body.is_done else "checklist.item_undone",
             "card", card.id, card.title, item.text, card_id=card.id)
    return _checklist_response(db, card)


@app.delete("/api/checklist-items/{item_id}", response_model=schemas.CardOut)
def delete_checklist_item(item_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    item = db.query(models.ChecklistItem).filter(models.ChecklistItem.id == item_id).first()
    if not item:
        raise HTTPException(404)
    card = item.checklist.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    db.delete(item)
    return _checklist_response(db, card)


# ── Comments ──────────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/comments", response_model=List[schemas.CommentOut])
def list_comments(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _assert_board_member(_card_or_404(card_id, db).list.board_id, current_user.id, db)
    return db.query(models.Comment).filter(models.Comment.card_id == card_id).order_by(models.Comment.created_at).all()


@app.post("/api/cards/{card_id}/comments", response_model=schemas.CommentOut)
def create_comment(card_id: int, body: schemas.CommentCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _assert_board_member(board_id, current_user.id, db)
    if not (body.content or "").strip():
        raise HTTPException(400, "A comment can't be empty")
    comment = models.Comment(content=body.content, card_id=card_id, author_id=current_user.id)
    db.add(comment)

    # @mentions notify mentioned board members; other card members get a plain comment notice
    names = set(re.findall(r"@([A-Za-z0-9_.-]+)", body.content))
    mentioned = []
    if names:
        mentioned = [
            u.id for u in db.query(models.User)
            .join(models.BoardMember, models.BoardMember.user_id == models.User.id)
            .filter(models.BoardMember.board_id == board_id, models.User.username.in_(names)).all()
        ]
    snippet = body.content.strip()[:80]
    _notify(db, mentioned, current_user, "mention", f'{current_user.full_name} mentioned you on "{card.title}": {snippet}', board_id, card.id)
    _notify(db, [m.id for m in card.members if m.id not in mentioned], current_user, "comment",
            f'{current_user.full_name} commented on "{card.title}": {snippet}', board_id, card.id)
    _log(db, board_id, current_user, "comment.added", "card", card.id, card.title, snippet, card_id=card.id)
    db.commit()
    db.refresh(comment)
    db.refresh(card)
    manager.send(board_id, {"type": "comment_created", "card_id": card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    _broadcast_card(board_id, card)
    return comment


@app.put("/api/comments/{comment_id}", response_model=schemas.CommentOut)
def update_comment(comment_id: int, body: schemas.CommentUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    board_id = comment.card.list.board_id
    comment.content = body.content
    db.commit()
    db.refresh(comment)
    manager.send(board_id, {"type": "comment_updated", "card_id": comment.card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    return comment


@app.delete("/api/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    card = comment.card
    board_id = card.list.board_id
    card_id = card.id
    _log(db, board_id, current_user, "comment.deleted", "card", card.id, card.title, card_id=card.id)
    db.delete(comment)
    db.commit()
    db.refresh(card)
    manager.send(board_id, {"type": "comment_deleted", "card_id": card_id, "comment_id": comment_id})
    _broadcast_card(board_id, card)


# ── Attachments ───────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/attachments", response_model=List[schemas.AttachmentOut])
def list_attachments(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _assert_board_member(_card_or_404(card_id, db).list.board_id, current_user.id, db)
    return db.query(models.Attachment).filter(models.Attachment.card_id == card_id).all()


@app.post("/api/cards/{card_id}/attachments", response_model=schemas.AttachmentOut)
def upload_attachment(
    card_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    card = _card_or_404(card_id, db)
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    ext = os.path.splitext(file.filename or "")[1]
    stored_name = f"{uuid.uuid4().hex}{ext}"
    contents = file.file.read()
    max_mb = int(sysutil.get_settings(db)["max_upload_mb"])
    if os.getenv("VERCEL"):
        max_mb = min(max_mb, 4)          # Vercel functions accept at most 4.5 MB per request
    if len(contents) > max_mb * 1024 * 1024:
        raise HTTPException(413, f"File is too large (limit {max_mb} MB)")
    storage.save(stored_name, contents, file.content_type or "application/octet-stream")
    attachment = models.Attachment(
        filename=file.filename or stored_name,
        stored_name=stored_name,
        file_size=len(contents),
        content_type=file.content_type or "application/octet-stream",
        card_id=card_id,
        uploader_id=current_user.id,
    )
    db.add(attachment)
    _log(db, card.list.board_id, current_user, "attachment.added", "card", card.id, card.title, attachment.filename, card_id=card.id)
    db.commit()
    db.refresh(attachment)
    db.refresh(card)
    _broadcast_card(card.list.board_id, card)
    return attachment


@app.get("/api/attachments/{attachment_id}/download")
def download_attachment(attachment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    attachment = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not attachment:
        raise HTTPException(404)
    _assert_board_member(attachment.card.list.board_id, current_user.id, db)
    data = storage.read(attachment.stored_name)
    if data is None:
        raise HTTPException(404, "File not found")
    return _Response(content=data, media_type=attachment.content_type or "application/octet-stream",
                     headers={"Content-Disposition": f"attachment; filename*=UTF-8''{__import__('urllib.parse').parse.quote(attachment.filename)}"})


@app.delete("/api/attachments/{attachment_id}", status_code=204)
def delete_attachment(attachment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    attachment = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not attachment:
        raise HTTPException(404)
    if attachment.uploader_id != current_user.id:
        raise HTTPException(403)
    card = attachment.card
    board_id = card.list.board_id
    # an image that's also shown in the description keeps its file until it's taken out of the description
    ref = f"/uploads/{attachment.stored_name}"
    if ref not in (card.description or "") and not any(ref in (c.content or "") for c in card.comments):
        storage.delete(attachment.stored_name)
    _log(db, board_id, current_user, "attachment.removed", "card", card.id, card.title, attachment.filename, card_id=card.id)
    db.delete(attachment)
    db.commit()
    db.refresh(card)
    _broadcast_card(board_id, card)


# ── Audit trail ───────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/activity", response_model=List[schemas.ActivityOut])
def board_activity(board_id: int, limit: int = 100, before_id: Optional[int] = None,
                   db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    q = db.query(models.Activity).filter(models.Activity.board_id == board_id)
    if before_id:
        q = q.filter(models.Activity.id < before_id)
    return q.order_by(models.Activity.id.desc()).limit(min(max(limit, 1), 300)).all()


@app.get("/api/cards/{card_id}/activity", response_model=List[schemas.ActivityOut])
def card_activity(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    _assert_board_member(card.list.board_id, current_user.id, db)
    return db.query(models.Activity).filter(models.Activity.card_id == card_id).order_by(models.Activity.id.desc()).limit(100).all()


# ── Notifications ─────────────────────────────────────────────────────────────
# Due dates are stored as the clock time people picked ("5:00 pm"), not as a UTC moment. To compare against
# them, use the current time on the team's clocks, in the same form. Philippines (UTC+8) unless set.
APP_UTC_OFFSET_HOURS = float(os.getenv("APP_UTC_OFFSET_HOURS") or 8)


def _wall_now() -> datetime:
    return datetime.now(timezone.utc) + timedelta(hours=APP_UTC_OFFSET_HOURS)


def _generate_due_notifications(user: models.User, db: Session):
    """One 'due soon' / 'overdue' notification per card + deadline for cards assigned to the user."""
    now = _wall_now()
    soon = now + timedelta(hours=24)
    # plain columns only (no card objects, so none of their labels/comments/etc. get loaded)
    rows = (
        db.query(models.Card.id, models.Card.title, models.Card.deadline, models.List.board_id)
        .join(models.card_members, models.card_members.c.card_id == models.Card.id)
        .join(models.List, models.List.id == models.Card.list_id)
        .join(models.Board, models.Board.id == models.List.board_id)
        # the Feature Tour copy every new account gets is sample data: its old dates must not raise alerts
        .filter(models.Board.demo_source_id.is_(None), models.Board.is_demo.is_(False))
        .filter(models.card_members.c.user_id == user.id, models.Card.is_archived.is_(False), models.List.is_archived.is_(False),
                models.Card.is_completed.is_(False), models.Card.deadline.isnot(None), models.Card.deadline < soon)
        .all()
    )
    if not rows:
        return
    wanted = {}
    for cid, title, deadline, board_id in rows:
        overdue = deadline < now
        key = f"{'overdue' if overdue else 'due'}:{cid}:{deadline.date().isoformat()}"
        wanted[key] = (cid, title, deadline, board_id, overdue)
    have = {k for (k,) in db.query(models.Notification.key).filter(models.Notification.user_id == user.id,
                                                                  models.Notification.key.in_(list(wanted))).all()}
    added = False
    for key, (cid, title, deadline, board_id, overdue) in wanted.items():
        if key in have:
            continue
        msg = f'"{title}" is overdue' if overdue else f'"{title}" is due {deadline.strftime("%b %d, %H:%M")}'
        db.add(models.Notification(user_id=user.id, type="overdue" if overdue else "due_soon", message=msg,
                                   board_id=board_id, card_id=cid, key=key))
        added = True
    if added:
        db.commit()


@app.get("/api/notifications", response_model=List[schemas.NotificationOut])
def list_notifications(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _generate_due_notifications(current_user, db)
    return (
        db.query(models.Notification).filter(models.Notification.user_id == current_user.id)
        .order_by(models.Notification.id.desc()).limit(50).all()
    )


@app.post("/api/notifications/read-all", status_code=204)
def read_all_notifications(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    db.query(models.Notification).filter(
        models.Notification.user_id == current_user.id, models.Notification.is_read.is_(False)
    ).update({"is_read": True})
    db.commit()


@app.post("/api/notifications/{notification_id}/read", status_code=204)
def read_notification(notification_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    n = db.query(models.Notification).filter(models.Notification.id == notification_id, models.Notification.user_id == current_user.id).first()
    if n:
        n.is_read = True
        db.commit()


# ══ System admin ═════════════════════════════════════════════════════════════
# Reads use `auth.get_admin_viewer` (full admins + read-only support admins);
# anything that changes data uses `auth.get_current_admin` (full admins only).
import csv, io, json as _json
from collections import Counter, defaultdict
from fastapi import Response
from pydantic import BaseModel, Field


def _admin_user_out(user: models.User, db: Session) -> dict:
    owned = db.query(models.Board).filter(models.Board.owner_id == user.id).count()
    joined = db.query(models.BoardMember).filter(
        models.BoardMember.user_id == user.id, models.BoardMember.role != "owner"
    ).count()
    if user.is_admin or _is_pro(user):
        effective = None
    elif user.collaborator_limit is not None:
        effective = user.collaborator_limit
    else:
        effective = int(sysutil.get_settings(db)["default_collaborator_limit"])
    data = schemas.UserOut.model_validate(user).model_dump()
    return {**data, "owned_boards": owned, "joined_boards": joined,
            "effective_limit": effective, "last_login_at": user.last_login_at}


def _admin_board_row(b: models.Board, db: Session) -> dict:
    return {
        "id": b.id, "title": b.title, "color": b.color, "owner": b.owner,
        "collaborators": _collaborator_count(b, db),
        "collaborator_limit": _collaborator_limit(b),
        "lists": len(b.lists), "cards": sum(len(l.cards) for l in b.lists),
        "created_at": b.created_at, "is_archived": b.is_archived, "is_demo": bool(b.is_demo),
    }


def _user_or_404(user_id: int, db: Session) -> models.User:
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(404, "User not found")
    return user


def _remove_file(stored_name: str):
    storage.delete(stored_name)


def _purge_board_files(board: models.Board):
    for lst in board.lists:
        for card in lst.cards:
            for att in card.attachments:
                _remove_file(att.stored_name)
            # images pasted into the card's description
            for name in re.findall(r"/uploads/(desc_[A-Za-z0-9_.-]+)", card.description or ""):
                _remove_file(name)
            # screenshots and videos posted in comments
            for c in card.comments:
                for name in re.findall(r"/uploads/(cm_[A-Za-z0-9_.-]+)", c.content or ""):
                    _remove_file(name)


def _file_size_total(db: Session) -> int:
    return int(sum(a.file_size for a in db.query(models.Attachment).all()))


@app.get("/api/admin/stats", response_model=schemas.AdminStats)
def admin_stats(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    U, C = models.User, models.Card
    boards = db.query(models.Board).all()
    live = [b for b in boards if not b.is_archived]
    return {
        "users":           db.query(U).count(),
        "active_users":    db.query(U).filter(U.is_active.is_(True)).count(),
        "suspended_users": db.query(U).filter(U.is_active.is_(False)).count(),
        "admins":          db.query(U).filter(U.is_admin.is_(True)).count(),
        "support_admins":  db.query(U).filter(U.is_support.is_(True)).count(),
        "unlimited_users": db.query(U).filter(U.pro_until > datetime.now(timezone.utc)).count(),
        "boards":          len(live),
        "archived_boards": len(boards) - len(live),
        "cards":           db.query(C).count(),
        "completed_cards": db.query(C).filter(C.is_completed.is_(True)).count(),
        "overdue_cards":   db.query(C).filter(C.is_completed.is_(False), C.deadline < _wall_now()).count(),
        "active_invites":  db.query(models.BoardInvite).filter(models.BoardInvite.is_active.is_(True)).count(),
        "boards_at_limit": sum(1 for b in live if _board_is_full(b, db)),
        "pending_requests": db.query(models.LimitRequest).filter(models.LimitRequest.status == "pending").count(),
        "storage_bytes":   _file_size_total(db),
        "default_limit":   int(sysutil.get_settings(db)["default_collaborator_limit"]),
    }


# ── Users ────────────────────────────────────────────────────────────────────
@app.get("/api/admin/users", response_model=List[schemas.AdminUserOut])
def admin_list_users(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    users = db.query(models.User).order_by(models.User.created_at, models.User.id).all()
    return [_admin_user_out(u, db) for u in users]


@app.patch("/api/admin/users/{user_id}", response_model=schemas.AdminUserOut)
def admin_update_user(user_id: int, body: schemas.AdminUserUpdate, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = _user_or_404(user_id, db)
    changes = body.model_dump(exclude_unset=True)
    if user.id == admin.id and (changes.get("is_admin") is False or changes.get("is_active") is False):
        raise HTTPException(400, "You can't remove your own admin access or suspend yourself")
    if "full_name" in changes:
        changes["full_name"] = (changes["full_name"] or "").strip()
        if not changes["full_name"]:
            raise HTTPException(400, "Name can't be empty")
    if "email" in changes:
        email = (changes["email"] or "").strip().lower()
        if "@" not in email:
            raise HTTPException(400, "Enter a valid email address")
        if db.query(models.User).filter(models.User.email == email, models.User.id != user.id).first():
            raise HTTPException(400, "Email already registered")
        changes["email"] = email
    if changes.get("collaborator_limit") is not None and not (1 <= changes["collaborator_limit"] <= 10000):
        raise HTTPException(400, "Collaborator limit must be between 1 and 10000")
    diffs = []
    pro_days = changes.pop("pro_days", None)
    if changes.pop("clear_pro", None):
        if user.pro_until is not None:
            diffs.append("pro plan removed")
        user.pro_until = None
    if pro_days:
        if not (1 <= pro_days <= 3660):
            raise HTTPException(400, "Days must be between 1 and 3660")
        _, end = _extend_pro(user, pro_days)
        diffs.append(f"pro +{pro_days}d (until {end:%Y-%m-%d})")
    if changes.pop("start_trial", None):
        if _is_pro(user):
            raise HTTPException(400, "This person already has Pro")
        user.pro_until = datetime.now(timezone.utc) + timedelta(days=30)
        diffs.append(f"30-day Pro trial (until {user.pro_until:%Y-%m-%d})")
        db.add(models.Notification(user_id=user.id, type="announcement",
                                   message=f"You have a 30-day Pro trial until {user.pro_until:%b %d}: unlimited collaborators on your boards. "
                                           "After it ends, boards with more than the free limit become read-only until you remove people."))
    changes.pop("unlimited_invites", None)
    for k, v in changes.items():
        if getattr(user, k) != v:
            diffs.append(f"{k}: {getattr(user, k)} → {v}")
            setattr(user, k, v)
    if changes.get("is_active") is False:
        user.token_version = (user.token_version or 0) + 1
    if diffs:
        sysutil.syslog(db, admin, "user.updated", "user", user.id, user.username, "; ".join(diffs))
    db.commit()
    db.refresh(user)
    return _admin_user_out(user, db)


@app.post("/api/admin/users/{user_id}/reset-password", status_code=204)
def admin_reset_password(user_id: int, body: schemas.AdminPasswordReset, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = _user_or_404(user_id, db)
    auth.check_password(body.password, user.username, int(sysutil.get_settings(db)["min_password_length"]))
    user.hashed_password = auth.hash_password(body.password)
    user.token_version = (user.token_version or 0) + 1   # old sessions end
    sysutil.syslog(db, admin, "user.password_reset", "user", user.id, user.username)
    db.commit()


@app.post("/api/admin/users/{user_id}/sign-out", status_code=204)
def admin_sign_out_user(user_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = _user_or_404(user_id, db)
    user.token_version = (user.token_version or 0) + 1
    sysutil.syslog(db, admin, "user.signed_out", "user", user.id, user.username, "all sessions revoked")
    db.commit()


@app.post("/api/admin/users/{user_id}/impersonate", response_model=schemas.Token)
def admin_impersonate(user_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = _user_or_404(user_id, db)
    if user.id == admin.id:
        raise HTTPException(400, "You're already signed in as yourself")
    if user.is_admin or user.is_support:
        raise HTTPException(400, "You can't view as another admin")
    if not user.is_active:
        raise HTTPException(400, "This account is suspended")
    sysutil.syslog(db, admin, "user.impersonated", "user", user.id, user.username, "started 'view as' session")
    db.commit()
    token = auth.token_for(user, imp=admin.id)
    return {"access_token": token, "token_type": "bearer", "user": user}


@app.delete("/api/admin/users/{user_id}", status_code=204)
def admin_delete_user(user_id: int, transfer_to: Optional[int] = None, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = _user_or_404(user_id, db)
    if user.id == admin.id:
        raise HTTPException(400, "You can't delete your own account")
    if user.is_admin:
        raise HTTPException(400, "Remove this user's admin access before deleting the account")
    owned = db.query(models.Board).filter(models.Board.owner_id == user.id).all()
    target = None
    if transfer_to is not None:
        target = _user_or_404(transfer_to, db)
        if target.id == user.id or not target.is_active:
            raise HTTPException(400, "Pick an active user to receive the boards")
    note = f"{len(owned)} board(s) " + (f"transferred to {target.username}" if target else "deleted")
    for b in owned:
        if target:
            _set_board_owner(b, target, db, keep_old_as=None)
        else:
            _purge_board_files(b)
            db.delete(b)
    db.flush()
    db.query(models.Comment).filter(models.Comment.author_id == user.id).delete(synchronize_session=False)
    for att in db.query(models.Attachment).filter(models.Attachment.uploader_id == user.id).all():
        _remove_file(att.stored_name)
        db.delete(att)
    db.flush()
    sysutil.syslog(db, admin, "user.deleted", "user", user.id, user.username, note)
    db.expire_all()
    db.delete(db.get(models.User, user_id))
    db.commit()


class BulkUsers(BaseModel):
    ids: List[int]
    action: str   # suspend | activate | grant_unlimited | revoke_unlimited | sign_out | set_limit | clear_limit
    limit: Optional[int] = None


@app.post("/api/admin/users/bulk")
def admin_bulk_users(body: BulkUsers, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    valid = {"suspend", "activate", "grant_pro", "revoke_pro", "sign_out", "set_limit", "clear_limit"}
    if body.action not in valid:
        raise HTTPException(400, "Unknown action")
    if body.action == "set_limit" and not (body.limit and 1 <= body.limit <= 10000):
        raise HTTPException(400, "Provide a limit between 1 and 10000")
    updated, skipped = 0, []
    for uid in body.ids:
        u = db.query(models.User).filter(models.User.id == uid).first()
        if not u or (u.id == admin.id and body.action in ("suspend", "sign_out")):
            skipped.append(uid)
            continue
        if body.action == "suspend":
            u.is_active = False
            u.token_version = (u.token_version or 0) + 1
        elif body.action == "activate":
            u.is_active = True
        elif body.action == "grant_pro":
            _extend_pro(u, billing.PLAN_DAYS)
        elif body.action == "revoke_pro":
            u.pro_until = None
        elif body.action == "sign_out":
            u.token_version = (u.token_version or 0) + 1
        elif body.action == "set_limit":
            u.collaborator_limit = body.limit
        elif body.action == "clear_limit":
            u.collaborator_limit = None
        updated += 1
    sysutil.syslog(db, admin, "user.bulk", "user", None, f"{updated} users", f"{body.action}"
                   + (f" ({body.limit})" if body.action == "set_limit" else ""))
    db.commit()
    return {"updated": updated, "skipped": skipped}


@app.get("/api/admin/users/{user_id}/history")
def admin_user_history(user_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    user = _user_or_404(user_id, db)
    rows = (
        db.query(models.SystemLog)
        .filter(models.SystemLog.actor_id == user.id, models.SystemLog.action.in_(["login", "login.failed", "login.blocked", "user.registered"]))
        .order_by(models.SystemLog.id.desc()).limit(30).all()
    )
    failed = (
        db.query(models.SystemLog)
        .filter(models.SystemLog.action == "login.failed", models.SystemLog.target_id == user.id)
        .order_by(models.SystemLog.id.desc()).limit(10).all()
    )
    events = [{"at": r.created_at, "action": r.action, "details": r.details} for r in rows]
    events += [{"at": r.created_at, "action": r.action, "details": "bad password"} for r in failed if r.actor_id != user.id]
    events.sort(key=lambda e: e["at"], reverse=True)
    return {"last_login_at": user.last_login_at, "events": events[:30]}


# ── Boards ───────────────────────────────────────────────────────────────────
@app.get("/api/admin/boards", response_model=List[schemas.AdminBoardOut])
def admin_list_boards(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    # a handful of grouped queries instead of several per board (it ran hundreds of queries before)
    boards = (db.query(models.Board).options(joinedload(models.Board.owner))
              .order_by(models.Board.created_at, models.Board.id).all())
    collab = dict(db.query(models.BoardMember.board_id, func.count())
                  .join(models.Board, models.Board.id == models.BoardMember.board_id)
                  .filter(models.BoardMember.user_id != models.Board.owner_id)
                  .group_by(models.BoardMember.board_id).all())
    lists = dict(db.query(models.List.board_id, func.count(models.List.id)).group_by(models.List.board_id).all())
    cards = dict(db.query(models.List.board_id, func.count(models.Card.id))
                 .join(models.Card, models.Card.list_id == models.List.id).group_by(models.List.board_id).all())
    default_limit = int(sysutil.get_settings(db)["default_collaborator_limit"])

    def limit_for(o: models.User):
        if o.is_admin or _is_pro(o):
            return None
        return o.collaborator_limit if o.collaborator_limit is not None else default_limit

    return [{
        "id": b.id, "title": b.title, "color": b.color, "owner": b.owner,
        "collaborators": collab.get(b.id, 0), "collaborator_limit": limit_for(b.owner),
        "lists": lists.get(b.id, 0), "cards": cards.get(b.id, 0),
        "created_at": b.created_at, "is_archived": b.is_archived, "is_demo": bool(b.is_demo),
    } for b in boards]


@app.get("/api/admin/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def admin_board_members(board_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    _get_board_or_404(board_id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


class AdminMemberBody(BaseModel):
    user_id: Optional[int] = None
    role: str = "member"


@app.post("/api/admin/boards/{board_id}/members", response_model=schemas.BoardMemberOut, status_code=201)
def admin_add_board_member(board_id: int, body: AdminMemberBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    if body.role not in ("admin", "member"):
        raise HTTPException(400, "Role must be 'admin' or 'member'")
    user = _user_or_404(body.user_id or 0, db)
    if db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id, models.BoardMember.user_id == user.id).first():
        raise HTTPException(409, "User is already a member")
    _assert_room_for_collaborator(board, db)
    member = models.BoardMember(board_id=board_id, user_id=user.id, role=body.role)
    db.add(member)
    _log(db, board_id, admin, "member.added", "member", user.id, user.full_name, f"as {body.role} (by system admin)")
    sysutil.syslog(db, admin, "board.member_added", "board", board_id, board.title, f"{user.username} as {body.role}")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_added", "user_id": user.id})
    return member


class DemoBody(BaseModel):
    is_demo: bool


@app.put("/api/admin/boards/{board_id}/demo")
def admin_set_demo(board_id: int, body: DemoBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    """Show a board to every account (view-only for people who aren't members), or stop showing it."""
    board = _get_board_or_404(board_id, db)
    board.is_demo = body.is_demo
    sysutil.syslog(db, admin, "board.demo_on" if body.is_demo else "board.demo_off", "board", board.id, board.title)
    db.commit()
    return {"id": board.id, "is_demo": board.is_demo}


@app.put("/api/admin/boards/{board_id}/members/{user_id}", response_model=schemas.BoardMemberOut)
def admin_change_member_role(board_id: int, user_id: int, body: AdminMemberBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    if body.role not in ("admin", "member"):
        raise HTTPException(400, "Role must be 'admin' or 'member'")
    if user_id == board.owner_id:
        raise HTTPException(400, "Use 'transfer ownership' to change the owner")
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id, models.BoardMember.user_id == user_id).first()
    if not member:
        raise HTTPException(404, "Member not found")
    old, member.role = member.role, body.role
    _log(db, board_id, admin, "member.role_changed", "member", user_id, member.user.full_name, f"{old} → {body.role} (by system admin)")
    sysutil.syslog(db, admin, "board.member_role", "board", board_id, board.title, f"{member.user.username}: {old} → {body.role}")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_updated", "user_id": user_id, "role": body.role})
    return member


@app.delete("/api/admin/boards/{board_id}/members/{user_id}", status_code=204)
def admin_remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    if user_id == board.owner_id:
        raise HTTPException(400, "Cannot remove the board owner")
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id, models.BoardMember.user_id == user_id).first()
    if not member:
        raise HTTPException(404, "Member not found")
    _log(db, board_id, admin, "member.removed", "member", user_id, member.user.full_name, "by system admin")
    sysutil.syslog(db, admin, "board.member_removed", "board", board_id, board.title, member.user.username)
    db.delete(member)
    db.commit()
    manager.send(board_id, {"type": "member_removed", "user_id": user_id})


def _set_board_owner(board: models.Board, new_owner: models.User, db: Session, keep_old_as: Optional[str] = "admin"):
    old_id = board.owner_id
    old_member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board.id, models.BoardMember.user_id == old_id).first()
    if old_member:
        if keep_old_as:
            old_member.role = keep_old_as
        else:
            db.delete(old_member)
    new_member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board.id, models.BoardMember.user_id == new_owner.id).first()
    if new_member:
        new_member.role = "owner"
    else:
        db.add(models.BoardMember(board_id=board.id, user_id=new_owner.id, role="owner"))
    board.owner_id = new_owner.id


class TransferBody(BaseModel):
    user_id: int


@app.post("/api/admin/boards/{board_id}/transfer", response_model=schemas.AdminBoardOut)
def admin_transfer_board(board_id: int, body: TransferBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    new_owner = _user_or_404(body.user_id, db)
    if new_owner.id == board.owner_id:
        raise HTTPException(400, "That user already owns this board")
    if not new_owner.is_active:
        raise HTTPException(400, "Can't transfer to a suspended account")
    old_name = board.owner.username
    _set_board_owner(board, new_owner, db)
    _log(db, board_id, admin, "board.transferred", "board", board_id, board.title, f"{old_name} → {new_owner.username} (by system admin)")
    sysutil.syslog(db, admin, "board.transferred", "board", board_id, board.title, f"{old_name} → {new_owner.username}")
    _notify(db, [new_owner.id], admin, "ownership", f"You are now the owner of “{board.title}”.", board_id, None)
    db.commit()
    db.refresh(board)
    manager.send(board_id, {"type": "member_updated", "user_id": new_owner.id, "role": "owner"})
    return _admin_board_row(board, db)


@app.post("/api/admin/boards/{board_id}/restore", response_model=schemas.AdminBoardOut)
def admin_restore_board(board_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    board.is_archived, board.archived_at = False, None
    _log(db, board_id, admin, "board.restored", "board", board_id, board.title, "by system admin")
    sysutil.syslog(db, admin, "board.restored", "board", board_id, board.title)
    db.commit()
    db.refresh(board)
    return _admin_board_row(board, db)


@app.post("/api/admin/boards/{board_id}/archive", response_model=schemas.AdminBoardOut)
def admin_archive_board(board_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    board.is_archived, board.archived_at = True, datetime.now(timezone.utc)
    _log(db, board_id, admin, "board.archived", "board", board_id, board.title, "by system admin")
    sysutil.syslog(db, admin, "board.archived", "board", board_id, board.title)
    db.commit()
    db.refresh(board)
    return _admin_board_row(board, db)


@app.delete("/api/admin/boards/{board_id}", status_code=204)
def admin_delete_board(board_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    sysutil.syslog(db, admin, "board.deleted", "board", board_id, board.title, f"owner {board.owner.username}")
    _purge_board_files(board)
    db.delete(board)
    db.commit()


# ── Storage ──────────────────────────────────────────────────────────────────
@app.get("/api/admin/storage")
def admin_storage(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    atts = db.query(models.Attachment).all()
    by_board: dict = defaultdict(lambda: {"bytes": 0, "files": 0, "title": ""})
    by_user: dict = defaultdict(lambda: {"bytes": 0, "files": 0, "name": ""})
    rows = []
    for a in atts:
        card = a.card
        board = card.list.board if card and card.list else None
        bid = board.id if board else 0
        by_board[bid]["bytes"] += a.file_size
        by_board[bid]["files"] += 1
        by_board[bid]["title"] = board.title if board else "(deleted board)"
        by_user[a.uploader_id]["bytes"] += a.file_size
        by_user[a.uploader_id]["files"] += 1
        by_user[a.uploader_id]["name"] = a.uploader.full_name if a.uploader else "?"
        rows.append({
            "id": a.id, "filename": a.filename, "size": a.file_size, "content_type": a.content_type,
            "board_id": bid, "board_title": board.title if board else "", "card_title": card.title if card else "",
            "uploader": a.uploader.full_name if a.uploader else "", "created_at": a.created_at,
        })
    rows.sort(key=lambda r: r["size"], reverse=True)
    total = sum(a.file_size for a in atts)
    return {
        "total_bytes": total, "file_count": len(atts),
        "max_upload_mb": int(sysutil.get_settings(db)["max_upload_mb"]),
        "by_board": sorted(({"board_id": k, **v} for k, v in by_board.items()), key=lambda x: x["bytes"], reverse=True)[:15],
        "by_user": sorted(({"user_id": k, **v} for k, v in by_user.items()), key=lambda x: x["bytes"], reverse=True)[:15],
        "largest": rows[:50],
    }


@app.delete("/api/admin/attachments/{attachment_id}", status_code=204)
def admin_delete_attachment(attachment_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    att = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not att:
        raise HTTPException(404, "File not found")
    card = att.card
    board_id = card.list.board_id
    _remove_file(att.stored_name)
    _log(db, board_id, admin, "attachment.removed", "card", card.id, card.title, f"{att.filename} (by system admin)", card_id=card.id)
    sysutil.syslog(db, admin, "attachment.deleted", "attachment", att.id, att.filename, f"{att.file_size} bytes")
    db.delete(att)
    db.commit()
    db.refresh(card)
    _broadcast_card(board_id, card)


# ── System audit log ─────────────────────────────────────────────────────────
def _parse_day(value: Optional[str], end: bool = False):
    if not value:
        return None
    try:
        d = datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(400, "Dates must look like 2026-01-31")
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d + timedelta(days=1) if end else d


def _query_logs(db: Session, source: str, q, action, actor, date_from, date_to):
    start, stop = _parse_day(date_from), _parse_day(date_to, end=True)
    if source == "boards":
        M = models.Activity
        qry = db.query(M)
        if action:
            qry = qry.filter(M.action.like(f"{action}%"))
        if actor:
            qry = qry.join(models.User, models.User.id == M.user_id).filter(models.User.username.ilike(f"%{actor}%"))
        if q:
            qry = qry.filter((M.entity_title.ilike(f"%{q}%")) | (M.details.ilike(f"%{q}%")))
        if start:
            qry = qry.filter(M.created_at >= start)
        if stop:
            qry = qry.filter(M.created_at < stop)
        return qry.order_by(M.id.desc()), "boards"
    M = models.SystemLog
    qry = db.query(M)
    if action:
        qry = qry.filter(M.action.like(f"{action}%"))
    if actor:
        qry = qry.filter(M.actor_name.ilike(f"%{actor}%"))
    if q:
        qry = qry.filter((M.target_label.ilike(f"%{q}%")) | (M.details.ilike(f"%{q}%")))
    if start:
        qry = qry.filter(M.created_at >= start)
    if stop:
        qry = qry.filter(M.created_at < stop)
    return qry.order_by(M.id.desc()), "system"


def _log_row(r, source: str) -> dict:
    if source == "boards":
        return {"id": r.id, "at": r.created_at, "actor": r.user.username if r.user else "", "action": r.action,
                "target": f"{r.entity_type}: {r.entity_title}" if r.entity_title else r.entity_type,
                "details": r.details or "", "board_id": r.board_id}
    return {"id": r.id, "at": r.created_at, "actor": r.actor_name, "action": r.action,
            "target": f"{r.target_type}: {r.target_label}" if r.target_label else r.target_type,
            "details": r.details or "", "board_id": r.target_id if r.target_type == "board" else None}


@app.get("/api/admin/logs")
def admin_logs(source: str = "system", q: Optional[str] = None, action: Optional[str] = None,
               actor: Optional[str] = None, date_from: Optional[str] = None, date_to: Optional[str] = None,
               limit: int = 50, offset: int = 0, db: Session = Depends(get_db),
               _: models.User = Depends(auth.get_admin_viewer)):
    qry, src = _query_logs(db, source, q, action, actor, date_from, date_to)
    total = qry.count()
    rows = qry.offset(max(offset, 0)).limit(min(max(limit, 1), 200)).all()
    return {"total": total, "items": [_log_row(r, src) for r in rows]}


# ── Analytics ────────────────────────────────────────────────────────────────
@app.get("/api/admin/analytics")
def admin_analytics(days: int = 30, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    days = min(max(days, 7), 90)
    today = datetime.now(timezone.utc).date()
    start_day = today - timedelta(days=days - 1)
    start = datetime(start_day.year, start_day.month, start_day.day, tzinfo=timezone.utc)
    labels = [(start_day + timedelta(days=i)).isoformat() for i in range(days)]

    def bucket(rows) -> list:
        c = Counter()
        for (ts,) in rows:
            if ts is None:
                continue
            c[(ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).date().isoformat()] += 1
        return [c.get(d, 0) for d in labels]

    SL, A = models.SystemLog, models.Activity
    series = {
        "signups":  bucket(db.query(models.User.created_at).filter(models.User.created_at >= start).all()),
        "logins":   bucket(db.query(SL.created_at).filter(SL.action == "login", SL.created_at >= start).all()),
        "boards":   bucket(db.query(models.Board.created_at).filter(models.Board.created_at >= start).all()),
        "cards":    bucket(db.query(models.Card.created_at).filter(models.Card.created_at >= start).all()),
        "activity": bucket(db.query(A.created_at).filter(A.created_at >= start).all()),
    }
    # most active boards / users in range
    board_counts, user_counts = Counter(), Counter()
    for bid, uid in db.query(A.board_id, A.user_id).filter(A.created_at >= start).all():
        board_counts[bid] += 1
        if uid:
            user_counts[uid] += 1
    titles = {b.id: b.title for b in db.query(models.Board).filter(models.Board.id.in_(list(board_counts) or [0])).all()}
    names = {u.id: u.full_name for u in db.query(models.User).filter(models.User.id.in_(list(user_counts) or [0])).all()}
    active_since = db.query(SL.actor_id).filter(SL.action == "login", SL.created_at >= datetime.now(timezone.utc) - timedelta(days=7)).distinct().count()
    return {
        "days": days, "labels": labels, "series": series,
        "top_boards": [{"board_id": k, "title": titles.get(k, "(deleted)"), "events": v} for k, v in board_counts.most_common(5)],
        "top_users": [{"user_id": k, "name": names.get(k, "?"), "events": v} for k, v in user_counts.most_common(5)],
        "active_last_7d": active_since,
    }


# ── System settings (+ public bits) ──────────────────────────────────────────
class SettingsBody(BaseModel):
    registration_open: Optional[bool] = None
    default_collaborator_limit: Optional[int] = Field(None, ge=1, le=10000)
    min_password_length: Optional[int] = Field(None, ge=4, le=64)
    max_upload_mb: Optional[int] = Field(None, ge=1, le=500)
    pro_price_php: Optional[int] = Field(None, ge=20, le=100000)
    announcement: Optional[str] = Field(None, max_length=300)
    announcement_level: Optional[str] = None
    default_priorities: Optional[List[dict]] = None


@app.get("/api/public/settings")
def public_settings(db: Session = Depends(get_db)):
    cfg = sysutil.get_settings(db)
    out = {k: cfg[k] for k in ("registration_open", "announcement", "announcement_level", "min_password_length")}
    out["min_password_length"] = max(auth.PASSWORD_MIN, int(out["min_password_length"] or 0))
    out["google_client_id"] = os.getenv("GOOGLE_CLIENT_ID") or None
    return out


@app.get("/api/admin/settings")
def admin_get_settings(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    return sysutil.get_settings(db)


@app.put("/api/admin/settings")
def admin_put_settings(body: SettingsBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    changes = body.model_dump(exclude_unset=True)
    if "announcement_level" in changes and changes["announcement_level"] not in ("info", "warning"):
        raise HTTPException(400, "Announcement level must be 'info' or 'warning'")
    if "default_priorities" in changes:
        pr = changes["default_priorities"] or []
        if not (1 <= len(pr) <= 12):
            raise HTTPException(400, "Provide between 1 and 12 default priorities")
        clean = []
        for p in pr:
            name, color = str(p.get("name", "")).strip()[:40], str(p.get("color", ""))
            if not name or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                raise HTTPException(400, "Each priority needs a name and a #rrggbb color")
            clean.append({"name": name, "color": color})
        changes["default_priorities"] = clean
    before = sysutil.get_settings(db)
    sysutil.set_settings(db, changes)
    diffs = [f"{k}: {before.get(k)!r} → {v!r}" for k, v in changes.items() if before.get(k) != v and k != "default_priorities"]
    if "default_priorities" in changes and before["default_priorities"] != changes["default_priorities"]:
        diffs.append("default priorities updated")
    if diffs:
        sysutil.syslog(db, admin, "settings.updated", "settings", None, "System settings", "; ".join(diffs)[:900])
    db.commit()
    return sysutil.get_settings(db)


class BroadcastBody(BaseModel):
    message: str = Field(..., min_length=1, max_length=300)
    audience: str = "all"   # all | owners | admins


@app.post("/api/admin/broadcast")
def admin_broadcast(body: BroadcastBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    users = db.query(models.User).filter(models.User.is_active.is_(True)).all()
    if body.audience == "owners":
        owner_ids = {r[0] for r in db.query(models.Board.owner_id).all()}
        users = [u for u in users if u.id in owner_ids]
    elif body.audience == "admins":
        users = [u for u in users if u.is_admin or u.is_support]
    elif body.audience != "all":
        raise HTTPException(400, "Audience must be all, owners or admins")
    for u in users:
        db.add(models.Notification(user_id=u.id, type="announcement", message=body.message.strip()))
    sysutil.syslog(db, admin, "broadcast.sent", "broadcast", None, body.audience, body.message.strip()[:200])
    db.commit()
    return {"sent": len(users)}


# ── Collaborator-limit requests ──────────────────────────────────────────────
class LimitRequestBody(BaseModel):
    board_id: Optional[int] = None
    message: str = Field("", max_length=500)


def _limit_request_out(r: models.LimitRequest) -> dict:
    return {
        "id": r.id, "status": r.status, "message": r.message, "created_at": r.created_at, "resolved_at": r.resolved_at,
        "board_id": r.board_id, "board_title": r.board.title if r.board else "",
        "user": schemas.UserOut.model_validate(r.user).model_dump(),
    }


@app.post("/api/limit-requests", status_code=201)
def create_limit_request(body: LimitRequestBody, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    if current_user.is_admin or _is_pro(current_user):
        raise HTTPException(400, "You already have unlimited collaborators")
    if db.query(models.LimitRequest).filter(models.LimitRequest.user_id == current_user.id, models.LimitRequest.status == "pending").first():
        raise HTTPException(409, "You already have a pending request")
    board = None
    if body.board_id:
        board = _get_board_or_404(body.board_id, db)
        if board.owner_id != current_user.id:
            raise HTTPException(403, "Only the board owner can ask for more room")
    req = models.LimitRequest(user_id=current_user.id, board_id=board.id if board else None, message=body.message.strip())
    db.add(req)
    admins = db.query(models.User).filter(models.User.is_admin.is_(True), models.User.is_active.is_(True)).all()
    _notify(db, [a.id for a in admins], current_user, "limit_request",
            f"{current_user.full_name} asked for more collaborator room" + (f" on “{board.title}”." if board else "."), board.id if board else None, None)
    sysutil.syslog(db, current_user, "limit.requested", "board", board.id if board else None, board.title if board else "", body.message.strip()[:200])
    db.commit()
    db.refresh(req)
    return _limit_request_out(req)


@app.get("/api/limit-requests/mine")
def my_limit_requests(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    rows = db.query(models.LimitRequest).filter(models.LimitRequest.user_id == current_user.id).order_by(models.LimitRequest.id.desc()).limit(10).all()
    return [_limit_request_out(r) for r in rows]


@app.get("/api/admin/limit-requests")
def admin_limit_requests(status: Optional[str] = None, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    qry = db.query(models.LimitRequest)
    if status:
        qry = qry.filter(models.LimitRequest.status == status)
    return [_limit_request_out(r) for r in qry.order_by(models.LimitRequest.id.desc()).limit(200).all()]


class ApproveBody(BaseModel):
    limit: Optional[int] = Field(None, ge=1, le=10000)   # omit = unlimited


class DenyBody(BaseModel):
    note: str = Field("", max_length=300)


def _resolve_request(req_id: int, db: Session) -> models.LimitRequest:
    req = db.query(models.LimitRequest).filter(models.LimitRequest.id == req_id).first()
    if not req:
        raise HTTPException(404, "Request not found")
    if req.status != "pending":
        raise HTTPException(409, f"Already {req.status}")
    return req


@app.post("/api/admin/limit-requests/{req_id}/approve")
def admin_approve_request(req_id: int, body: ApproveBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    req = _resolve_request(req_id, db)
    user = req.user
    if body.limit is None:
        _, end = _extend_pro(user, billing.PLAN_DAYS)
        detail = f"pro (comp) until {end:%Y-%m-%d}"
        msg = f"Your request was approved: you have Pro (unlimited collaborators) free until {end:%b %d, %Y}."
    else:
        user.collaborator_limit = body.limit
        detail, msg = f"limit {body.limit}", f"Your request was approved: you can now have up to {body.limit} collaborators per board."
    req.status, req.resolved_by, req.resolved_at = "approved", admin.id, datetime.now(timezone.utc)
    db.add(models.Notification(user_id=user.id, type="limit_approved", message=msg, board_id=req.board_id))
    sysutil.syslog(db, admin, "limit.approved", "user", user.id, user.username, detail)
    db.commit()
    return _limit_request_out(req)


@app.post("/api/admin/limit-requests/{req_id}/deny")
def admin_deny_request(req_id: int, body: DenyBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    req = _resolve_request(req_id, db)
    req.status, req.resolved_by, req.resolved_at = "denied", admin.id, datetime.now(timezone.utc)
    msg = "Your request for more collaborator room was declined." + (f" Note: {body.note.strip()}" if body.note.strip() else "")
    db.add(models.Notification(user_id=req.user_id, type="limit_denied", message=msg, board_id=req.board_id))
    sysutil.syslog(db, admin, "limit.denied", "user", req.user_id, req.user.username, body.note.strip()[:200])
    db.commit()
    return _limit_request_out(req)


# ── Exports ──────────────────────────────────────────────────────────────────
def _export_response(rows: List[dict], name: str, fmt: str) -> Response:
    if fmt == "json":
        body = _json.dumps(rows, default=str, indent=2)
        return Response(body, media_type="application/json", headers={"Content-Disposition": f'attachment; filename="{name}.json"'})
    buf = io.StringIO()
    if rows:
        w = csv.DictWriter(buf, fieldnames=list(rows[0].keys()))
        w.writeheader()
        for r in rows:
            # neutralise spreadsheet formula injection
            w.writerow({k: ("'" + str(v) if isinstance(v, str) and v[:1] in "=+-@" else v) for k, v in r.items()})
    return Response(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{name}.csv"'})


@app.get("/api/admin/export/{kind}")
def admin_export(kind: str, fmt: str = "csv", source: str = "system", q: Optional[str] = None, action: Optional[str] = None,
                 actor: Optional[str] = None, date_from: Optional[str] = None, date_to: Optional[str] = None,
                 db: Session = Depends(get_db), admin: models.User = Depends(auth.get_admin_viewer)):
    if fmt not in ("csv", "json"):
        raise HTTPException(400, "Format must be csv or json")
    if kind == "users":
        rows = []
        for u in db.query(models.User).order_by(models.User.id).all():
            o = _admin_user_out(u, db)
            rows.append({"id": u.id, "username": u.username, "email": u.email, "full_name": u.full_name,
                         "is_admin": u.is_admin, "is_support": u.is_support, "is_active": u.is_active,
                         "pro_until": u.pro_until or "", "collaborator_limit": u.collaborator_limit if u.collaborator_limit is not None else "",
                         "effective_limit": o["effective_limit"] if o["effective_limit"] is not None else "unlimited",
                         "owned_boards": o["owned_boards"], "joined_boards": o["joined_boards"],
                         "created_at": u.created_at, "last_login_at": u.last_login_at or ""})
    elif kind == "boards":
        rows = []
        for b in db.query(models.Board).order_by(models.Board.id).all():
            r = _admin_board_row(b, db)
            rows.append({"id": b.id, "title": b.title, "owner": b.owner.username, "collaborators": r["collaborators"],
                         "limit": r["collaborator_limit"] if r["collaborator_limit"] is not None else "unlimited",
                         "lists": r["lists"], "cards": r["cards"], "archived": b.is_archived, "created_at": b.created_at})
    elif kind == "logs":
        qry, src = _query_logs(db, source, q, action, actor, date_from, date_to)
        rows = [_log_row(r, src) for r in qry.limit(5000).all()]
    else:
        raise HTTPException(404, "Unknown export")
    sysutil.syslog(db, admin, "export.downloaded", "export", None, kind, fmt)
    db.commit()
    return _export_response(rows, f"taskboard-{kind}", fmt)


# ── Board media (all attachments, grouped by card) ───────────────────────────
@app.get("/api/boards/{board_id}/media")
def board_media(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    groups, total_files, total_bytes = [], 0, 0
    for lst in board.lists:
        if lst.is_archived:
            continue
        for card in lst.cards:
            if card.is_archived or not card.attachments:
                continue
            files = [{
                "id": a.id, "filename": a.filename, "size": a.file_size, "content_type": a.content_type,
                "url": f"/uploads/{a.stored_name}", "uploader": a.uploader.full_name if a.uploader else "",
                "created_at": a.created_at,
            } for a in card.attachments]
            total_files += len(files)
            total_bytes += sum(f["size"] for f in files)
            groups.append({"card_id": card.id, "card_title": card.title, "list_title": lst.title,
                           "last_upload": max(f["created_at"] for f in files), "files": files})
    groups.sort(key=lambda g: g["last_upload"], reverse=True)
    return {"total_files": total_files, "total_bytes": total_bytes, "groups": groups}


# ── Billing: Pro plan (unlimited collaborators) via PayMongo ─────────────────
def _payment_out(p: models.Payment) -> dict:
    return {"id": p.id, "reference": p.reference, "status": p.status, "amount": p.amount, "currency": p.currency,
            "method": p.method, "plan": p.plan, "created_at": p.created_at, "paid_at": p.paid_at,
            "period_start": p.period_start, "period_end": p.period_end}


def _billing_out(user: models.User, db: Session) -> dict:
    cfg = sysutil.get_settings(db)
    owned = db.query(models.Board).filter(models.Board.owner_id == user.id, models.Board.is_archived.is_(False)).all()
    pays = db.query(models.Payment).filter(models.Payment.user_id == user.id).order_by(models.Payment.created_at.desc()).limit(25).all()
    return {
        "is_pro": _is_pro(user) or user.is_admin,
        "via_admin": user.is_admin,
        "pro_until": user.pro_until,
        "price_php": int(cfg["pro_price_php"]),
        "period_days": billing.PLAN_DAYS,
        "free_limit": user.collaborator_limit if user.collaborator_limit is not None else int(cfg["default_collaborator_limit"]),
        "configured": billing.is_configured(),
        "test_mode": billing.is_test_mode(),
        "boards": [{"id": b.id, "title": b.title, "color": b.color, "used": _collaborator_count(b, db), "limit": _collaborator_limit(b)} for b in owned],
        "payments": [_payment_out(p) for p in pays],
    }


@app.get("/api/billing")
def get_billing(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return _billing_out(current_user, db)


@app.post("/api/billing/checkout")
def start_checkout(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    if not billing.is_configured():
        raise HTTPException(503, "Payments aren't set up yet. Add PAYMONGO_SECRET_KEY to backend/.env and restart the API.")
    price = int(sysutil.get_settings(db)["pro_price_php"])
    pay = models.Payment(user_id=current_user.id, reference=f"MTS-{current_user.id}-{secrets.token_hex(5).upper()}",
                         amount=price * 100, currency="PHP", plan=billing.PLAN_ID, status="pending")
    db.add(pay)
    db.flush()
    try:
        cs = billing.create_checkout(amount_centavos=pay.amount, reference=pay.reference)
    except billing.PayMongoError as e:
        db.rollback()
        raise HTTPException(502, str(e))
    if not cs.get("checkout_url"):
        db.rollback()
        raise HTTPException(502, "PayMongo did not return a checkout page")
    pay.checkout_id = cs["id"]
    sysutil.syslog(db, current_user, "billing.checkout", "payment", pay.id, pay.reference, f"PHP {price}")
    db.commit()
    return {"checkout_url": cs["checkout_url"], "reference": pay.reference}


@app.post("/api/billing/verify")
def verify_checkout(ref: str = Query(..., max_length=60), db: Session = Depends(get_db),
                    current_user: models.User = Depends(auth.get_current_user)):
    """Called when PayMongo sends the user back. Asks PayMongo directly whether it was paid
    (the redirect alone proves nothing), then extends Pro once per payment."""
    pay = db.query(models.Payment).filter(models.Payment.reference == ref, models.Payment.user_id == current_user.id).first()
    if not pay:
        raise HTTPException(404, "Payment not found")
    if pay.status == "pending" and pay.checkout_id:
        try:
            st = billing.get_payment_status(pay.checkout_id)
        except billing.PayMongoError as e:
            raise HTTPException(502, str(e))
        if st["paid"]:
            start, end = _extend_pro(current_user, billing.PLAN_DAYS)
            pay.status, pay.paid_at, pay.method = "paid", st["paid_at"], st["method"]
            pay.period_start, pay.period_end = start, end
            db.add(models.Notification(user_id=current_user.id, type="billing_paid",
                                       message=f"Payment received. Pro is active until {end:%b %d, %Y}: unlimited collaborators on all your boards."))
            sysutil.syslog(db, current_user, "billing.paid", "payment", pay.id, pay.reference, f"until {end:%Y-%m-%d}")
            db.commit()
        elif st["expired"]:
            pay.status = "expired"
            db.commit()
    db.refresh(current_user)
    return {"payment": _payment_out(pay), "billing": _billing_out(current_user, db)}


@app.get("/api/admin/payments")
def admin_payments(db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    rows = db.query(models.Payment).order_by(models.Payment.created_at.desc()).limit(200).all()
    return [{**_payment_out(p), "user": {"id": p.user.id, "username": p.user.username, "full_name": p.user.full_name}} for p in rows]


# ── Admin insights: every aggregate the admin pages chart, in one call ───────
_INSIGHTS_CACHE: dict = {}


@app.get("/api/admin/insights")
def admin_insights(days: int = 30, fresh: bool = False, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    days = min(max(days, 7), 180)
    hit = _INSIGHTS_CACHE.get(days)
    if hit and not fresh and (datetime.now(timezone.utc) - hit[0]).total_seconds() < 45:
        return hit[1]
    result = _compute_insights(days, db)
    _INSIGHTS_CACHE[days] = (datetime.now(timezone.utc), result)
    return result


def _compute_insights(days: int, db: Session):
    now = datetime.now(timezone.utc)
    today = now.date()
    start_day = today - timedelta(days=days - 1)
    start = datetime(start_day.year, start_day.month, start_day.day, tzinfo=timezone.utc)
    prev_start = start - timedelta(days=days)
    labels = [(start_day + timedelta(days=i)).isoformat() for i in range(days)]
    U, B, C, A, SL, AT, LR, PAY, BM, L = (models.User, models.Board, models.Card, models.Activity, models.SystemLog,
                                         models.Attachment, models.LimitRequest, models.Payment, models.BoardMember, models.List)

    def utc(ts):
        return None if ts is None else (ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)

    def daily(stamps, weights=None):
        c = Counter()
        for i, ts in enumerate(stamps):
            t = utc(ts)
            if t and t >= start:
                c[t.date().isoformat()] += (weights[i] if weights else 1)
        return [c.get(d, 0) for d in labels]

    def in_prev(stamps):
        return sum(1 for ts in stamps if (t := utc(ts)) and prev_start <= t < start)

    users = db.query(U).all()
    boards = db.query(B).all()
    cards = db.query(C).all()
    acts = db.query(A.created_at, A.action, A.board_id, A.user_id).filter(A.created_at >= prev_start).all()
    logs = db.query(SL.created_at, SL.action, SL.actor_id, SL.actor_name).filter(SL.created_at >= prev_start).all()
    atts = db.query(AT.created_at, AT.file_size, AT.content_type, AT.filename, AT.card_id, AT.uploader_id).all()
    reqs = db.query(LR).all()
    pays = db.query(PAY).all()
    members = db.query(BM.board_id, BM.user_id, BM.role).all()
    lists_by_id = {l.id: l for l in db.query(L).all()}
    cfg = sysutil.get_settings(db)
    default_limit = int(cfg["default_collaborator_limit"])

    cur_acts = [a for a in acts if utc(a.created_at) >= start]
    cur_logs = [l for l in logs if utc(l.created_at) >= start]

    # ── series (current period) + previous-period totals for deltas
    series = {
        "signups": daily([u.created_at for u in users]),
        "logins": daily([l.created_at for l in logs if l.action == "login"]),
        "failed_logins": daily([l.created_at for l in logs if l.action in ("login.failed", "login.blocked")]),
        "boards": daily([b.created_at for b in boards]),
        "cards": daily([c.created_at for c in cards]),
        "completed": daily([a.created_at for a in acts if a.action == "card.completed"]),
        "activity": daily([a.created_at for a in acts]),
        "comments": daily([a.created_at for a in acts if a.action == "comment.added"]),
        "uploads": daily([a.created_at for a in atts]),
        "revenue": daily([p.paid_at for p in pays if p.status == "paid"], [p.amount // 100 for p in pays if p.status == "paid"]),
        "admin_actions": daily([l.created_at for l in logs if not l.action.startswith("login")]),
    }
    totals = {k: sum(v) for k, v in series.items()}
    prev = {
        "signups": in_prev([u.created_at for u in users]),
        "logins": in_prev([l.created_at for l in logs if l.action == "login"]),
        "failed_logins": in_prev([l.created_at for l in logs if l.action in ("login.failed", "login.blocked")]),
        "boards": in_prev([b.created_at for b in boards]),
        "cards": in_prev([c.created_at for c in cards]),
        "completed": in_prev([a.created_at for a in acts if a.action == "card.completed"]),
        "activity": in_prev([a.created_at for a in acts]),
        "comments": in_prev([a.created_at for a in acts if a.action == "comment.added"]),
        "uploads": in_prev([a.created_at for a in atts]),
        "revenue": sum(p.amount // 100 for p in pays if p.status == "paid" and (t := utc(p.paid_at)) and prev_start <= t < start),
    }

    # ── users
    login_recent = {l.actor_id: utc(l.created_at) for l in sorted(logs, key=lambda x: utc(x.created_at)) if l.action == "login" and l.actor_id}
    pro = [u for u in users if _is_pro(u)]
    act_by_user = Counter(a.user_id for a in cur_acts if a.user_id)
    name_of = {u.id: u.full_name for u in users}
    user_stats = {
        "total": len(users), "active": sum(1 for u in users if u.is_active), "suspended": sum(1 for u in users if not u.is_active),
        "admins": sum(1 for u in users if u.is_admin), "support": sum(1 for u in users if u.is_support and not u.is_admin),
        "pro": len(pro), "free": len(users) - len(pro) - sum(1 for u in users if u.is_admin and u not in pro),
        "new_in_range": totals["signups"],
        "active_7d": sum(1 for u in users if (t := utc(u.last_login_at)) and t >= now - timedelta(days=7)),
        "active_30d": sum(1 for u in users if (t := utc(u.last_login_at)) and t >= now - timedelta(days=30)),
        "never_logged_in": sum(1 for u in users if not u.last_login_at),
        "custom_limit": sum(1 for u in users if u.collaborator_limit is not None),
        "top": [{"user_id": k, "name": name_of.get(k, "?"), "events": v} for k, v in act_by_user.most_common(6)],
        "recent": [{"id": u.id, "name": u.full_name, "username": u.username, "created_at": u.created_at, "color": u.avatar_color}
                   for u in sorted(users, key=lambda x: utc(x.created_at) or now, reverse=True)[:5]],
        "cumulative": [],
    }
    running = sum(1 for u in users if (t := utc(u.created_at)) and t < start)
    for v in series["signups"]:
        running += v
        user_stats["cumulative"].append(running)

    # ── boards
    mem_count, cards_per_board = Counter(), Counter()
    for bid, uid, role in members:
        if role != "owner":
            mem_count[bid] += 1
    board_of_card = {}
    for c in cards:
        l = lists_by_id.get(c.list_id)
        if l:
            board_of_card[c.id] = l.board_id
            if not c.is_archived:
                cards_per_board[l.board_id] += 1
    done_per_board = Counter(board_of_card.get(c.id) for c in cards if c.is_completed and not c.is_archived)
    act_per_board = Counter(a.board_id for a in cur_acts if a.board_id)
    last_act = {}
    for a in acts:
        t = utc(a.created_at)
        if a.board_id and (a.board_id not in last_act or t > last_act[a.board_id]):
            last_act[a.board_id] = t
    live = [b for b in boards if not b.is_archived]
    def size_bucket(n):
        return "0" if n == 0 else "1–2" if n <= 2 else "3–5" if n <= 5 else "6–10" if n <= 10 else "11–20" if n <= 20 else "20+"
    order = ["0", "1–2", "3–5", "6–10", "11–20", "20+"]
    sizes = Counter(size_bucket(mem_count[b.id]) for b in live)
    def card_bucket(n):
        return "0" if n == 0 else "1–5" if n <= 5 else "6–15" if n <= 15 else "16–30" if n <= 30 else "30+"
    corder = ["0", "1–5", "6–15", "16–30", "30+"]
    csizes = Counter(card_bucket(cards_per_board[b.id]) for b in live)
    def board_limit(b):
        o = b.owner
        return None if (o.is_admin or _is_pro(o)) else (o.collaborator_limit if o.collaborator_limit is not None else default_limit)
    board_stats = {
        "total": len(boards), "live": len(live), "archived": len(boards) - len(live),
        "at_limit": sum(1 for b in live if (lim := board_limit(b)) is not None and mem_count[b.id] >= lim),
        "near_limit": sum(1 for b in live if (lim := board_limit(b)) is not None and lim > 0 and lim * 0.8 <= mem_count[b.id] < lim),
        "avg_members": round(sum(mem_count[b.id] for b in live) / len(live), 1) if live else 0,
        "avg_cards": round(sum(cards_per_board[b.id] for b in live) / len(live), 1) if live else 0,
        "stale": sum(1 for b in live if (last_act.get(b.id) or utc(b.created_at)) < now - timedelta(days=14)),
        "size_buckets": [{"label": k, "count": sizes.get(k, 0)} for k in order],
        "card_buckets": [{"label": k, "count": csizes.get(k, 0)} for k in corder],
        "top": [{"board_id": b.id, "title": b.title, "color": b.color, "events": act_per_board.get(b.id, 0), "cards": cards_per_board.get(b.id, 0),
                 "members": mem_count.get(b.id, 0), "done_pct": round(100 * done_per_board.get(b.id, 0) / cards_per_board[b.id]) if cards_per_board.get(b.id) else 0}
                for b in sorted(live, key=lambda x: (act_per_board.get(x.id, 0), cards_per_board.get(x.id, 0)), reverse=True)[:6]],
    }

    # ── cards
    open_cards = [c for c in cards if not c.is_archived and not c.is_completed]
    prio = Counter()
    prio_color = {}
    for c in cards:
        if c.is_archived:
            continue
        if c.priority:
            prio[c.priority.name] += 1
            prio_color[c.priority.name] = c.priority.color
        else:
            prio["None"] += 1
            prio_color["None"] = "#B8B3AB"
    def stage(title):
        t = (title or "").lower()
        if any(k in t for k in ("done", "complete", "shipped", "closed")): return "Done"
        if any(k in t for k in ("review", "qa", "test")): return "Review"
        if any(k in t for k in ("progress", "doing", "build", "active")): return "In progress"
        if any(k in t for k in ("backlog", "idea", "later")): return "Backlog"
        return "To do"
    stages = Counter(stage(lists_by_id[c.list_id].title if c.list_id in lists_by_id else "") for c in cards if not c.is_archived)
    live_cards = [c for c in cards if not c.is_archived]
    card_stats = {
        "total": len(live_cards), "open": len(open_cards), "completed": sum(1 for c in live_cards if c.is_completed),
        "archived": sum(1 for c in cards if c.is_archived),
        "overdue": sum(1 for c in open_cards if (t := utc(c.deadline)) and t < _wall_now()),
        "due_week": sum(1 for c in open_cards if (t := utc(c.deadline)) and _wall_now() <= t < _wall_now() + timedelta(days=7)),
        "no_deadline": sum(1 for c in open_cards if not c.deadline),
        "unassigned": sum(1 for c in open_cards if not c.members),
        "completion_rate": round(100 * sum(1 for c in live_cards if c.is_completed) / len(live_cards)) if live_cards else 0,
        "by_priority": [{"name": k, "color": prio_color[k], "count": v} for k, v in prio.most_common()],
        "by_stage": [{"name": k, "count": stages.get(k, 0)} for k in ("Backlog", "To do", "In progress", "Review", "Done")],
    }

    # ── activity
    groups = Counter((a.action.split(".")[0]) for a in cur_acts)
    actions = Counter(a.action for a in cur_acts)
    heat = [[0] * 24 for _ in range(7)]
    for a in cur_acts:
        t = utc(a.created_at).astimezone()
        heat[t.weekday()][t.hour] += 1
    activity = {
        "by_group": [{"name": k, "count": v} for k, v in groups.most_common()],
        "top_actions": [{"name": k, "count": v} for k, v in actions.most_common(8)],
        "heatmap": heat,
        "busiest_day": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][max(range(7), key=lambda d: sum(heat[d]))] if cur_acts else None,
        "busiest_hour": max(range(24), key=lambda h: sum(heat[d][h] for d in range(7))) if cur_acts else None,
    }

    # ── requests
    resolved = [r for r in reqs if r.status != "pending" and r.resolved_at]
    hours = [((utc(r.resolved_at) - utc(r.created_at)).total_seconds() / 3600) for r in resolved if r.created_at]
    request_stats = {
        "total": len(reqs), "pending": sum(1 for r in reqs if r.status == "pending"),
        "approved": sum(1 for r in reqs if r.status == "approved"), "denied": sum(1 for r in reqs if r.status == "denied"),
        "approval_rate": round(100 * sum(1 for r in resolved if r.status == "approved") / len(resolved)) if resolved else None,
        "avg_hours": round(sum(hours) / len(hours), 1) if hours else None,
        "series": daily([r.created_at for r in reqs]),
        "oldest_pending": min((utc(r.created_at) for r in reqs if r.status == "pending"), default=None),
    }

    # ── storage
    def kind(ct, fn):
        ct = (ct or "").lower(); fn = (fn or "").lower()
        if ct.startswith("image/"): return "Images"
        if "pdf" in ct or fn.endswith(".pdf"): return "PDFs"
        if ct.startswith("video/") or ct.startswith("audio/"): return "Media"
        if any(fn.endswith(e) for e in (".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt", ".md")) or ct.startswith("text/"): return "Documents"
        if any(fn.endswith(e) for e in (".zip", ".rar", ".7z", ".tar", ".gz")): return "Archives"
        return "Other"
    kb, kf = Counter(), Counter()
    for a in atts:
        k = kind(a.content_type, a.filename)
        kb[k] += a.file_size or 0
        kf[k] += 1
    total_bytes = sum(a.file_size or 0 for a in atts)
    storage = {
        "total_bytes": total_bytes, "files": len(atts), "avg_bytes": round(total_bytes / len(atts)) if atts else 0,
        "by_type": [{"name": k, "bytes": kb[k], "files": kf[k]} for k in sorted(kb, key=lambda x: -kb[x])],
        "bytes_series": daily([a.created_at for a in atts], [a.file_size or 0 for a in atts]),
        "uploaders": len({a.uploader_id for a in atts}),
    }

    # ── payments
    paid = [p for p in pays if p.status == "paid"]
    payments = {
        "revenue_total": sum(p.amount for p in paid) // 100,
        "revenue_range": totals["revenue"], "paid": len(paid), "pending": sum(1 for p in pays if p.status == "pending"),
        "price": int(cfg["pro_price_php"]), "conversion": round(100 * len(pro) / len(users)) if users else 0,
        "configured": billing.is_configured(), "test_mode": billing.is_test_mode(),
    }

    # ── security / audit
    logs_cur_actions = Counter(l.action.split(".")[0] for l in cur_logs)
    actors = Counter(l.actor_name or "system" for l in cur_logs if not l.action.startswith("login"))
    security = {
        "logins": totals["logins"], "failed": totals["failed_logins"],
        "fail_rate": round(100 * totals["failed_logins"] / (totals["logins"] + totals["failed_logins"])) if (totals["logins"] + totals["failed_logins"]) else 0,
        "by_group": [{"name": k, "count": v} for k, v in logs_cur_actions.most_common()],
        "top_actors": [{"name": k, "count": v} for k, v in actors.most_common(5)],
        "recent": [{"at": l.created_at, "action": l.action, "actor": l.actor_name} for l in sorted(cur_logs, key=lambda x: utc(x.created_at), reverse=True)[:8]],
    }

    return {
        "days": days, "labels": labels, "series": series, "totals": totals, "prev": prev,
        "users": user_stats, "boards": board_stats, "cards": card_stats, "activity": activity,
        "requests": request_stats, "storage": storage, "payments": payments, "security": security,
        "generated_at": now,
    }



# ── Board roles: the owner defines roles and assigns members to them ─────────
def _assert_board_owner(board: models.Board, user: models.User):
    if board.owner_id != user.id and not user.is_admin:
        raise HTTPException(403, "Only the board owner can manage roles")


def _role_out(role: models.BoardRole, db: Session) -> dict:
    count = db.query(models.BoardMember).filter(models.BoardMember.custom_role_id == role.id).count()
    return {**schemas.BoardRoleOut.model_validate(role).model_dump(), "member_count": count}


def _clean_role(body: schemas.BoardRoleIn) -> dict:
    data = body.model_dump()
    data["name"] = data["name"].strip()[:40]
    if not data["name"]:
        raise HTTPException(400, "Give the role a name")
    if data["name"].lower() in ("owner", "admin", "member"):
        raise HTTPException(400, "That name is reserved")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", data["color"] or ""):
        data["color"] = "#0F6E61"
    data["description"] = (data["description"] or "").strip()[:200]
    return data


@app.get("/api/boards/{board_id}/roles", response_model=List[schemas.BoardRoleOut])
def list_board_roles(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    roles = db.query(models.BoardRole).filter(models.BoardRole.board_id == board_id).order_by(models.BoardRole.position, models.BoardRole.id).all()
    return [_role_out(r, db) for r in roles]


@app.post("/api/boards/{board_id}/roles", response_model=schemas.BoardRoleOut, status_code=201)
def create_board_role(board_id: int, body: schemas.BoardRoleIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_owner(board, current_user)
    data = _clean_role(body)
    if db.query(models.BoardRole).filter(models.BoardRole.board_id == board_id, models.BoardRole.name.ilike(data["name"])).first():
        raise HTTPException(409, "A role with that name already exists")
    if db.query(models.BoardRole).filter(models.BoardRole.board_id == board_id).count() >= 20:
        raise HTTPException(400, "A board can have up to 20 roles")
    pos = db.query(models.BoardRole).filter(models.BoardRole.board_id == board_id).count()
    role = models.BoardRole(board_id=board_id, position=pos, **data)
    db.add(role)
    _log(db, board_id, current_user, "role.created", "role", None, data["name"])
    db.commit()
    db.refresh(role)
    manager.send(board_id, {"type": "roles_changed"})
    return _role_out(role, db)


@app.put("/api/boards/{board_id}/roles/{role_id}", response_model=schemas.BoardRoleOut)
def update_board_role(board_id: int, role_id: int, body: schemas.BoardRoleIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_owner(board, current_user)
    role = db.query(models.BoardRole).filter(models.BoardRole.id == role_id, models.BoardRole.board_id == board_id).first()
    if not role:
        raise HTTPException(404, "Role not found")
    data = _clean_role(body)
    clash = db.query(models.BoardRole).filter(models.BoardRole.board_id == board_id, models.BoardRole.name.ilike(data["name"]), models.BoardRole.id != role_id).first()
    if clash:
        raise HTTPException(409, "A role with that name already exists")
    for k, v in data.items():
        setattr(role, k, v)
    _log(db, board_id, current_user, "role.updated", "role", role_id, role.name)
    db.commit()
    db.refresh(role)
    manager.send(board_id, {"type": "roles_changed"})
    return _role_out(role, db)


@app.delete("/api/boards/{board_id}/roles/{role_id}", status_code=204)
def delete_board_role(board_id: int, role_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_owner(board, current_user)
    role = db.query(models.BoardRole).filter(models.BoardRole.id == role_id, models.BoardRole.board_id == board_id).first()
    if not role:
        raise HTTPException(404, "Role not found")
    db.query(models.BoardMember).filter(models.BoardMember.custom_role_id == role_id).update({"custom_role_id": None})
    _log(db, board_id, current_user, "role.deleted", "role", role_id, role.name)
    db.delete(role)
    db.commit()
    manager.send(board_id, {"type": "roles_changed"})


@app.put("/api/boards/{board_id}/members/{user_id}/custom-role", response_model=schemas.BoardMemberOut)
def assign_member_role(board_id: int, user_id: int, body: schemas.MemberRoleAssign, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_owner(board, current_user)
    member = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id, models.BoardMember.user_id == user_id).first()
    if not member:
        raise HTTPException(404, "Member not found")
    if member.role == "owner":
        raise HTTPException(400, "The owner always has full access")
    role = None
    if body.role_id is not None:
        role = db.query(models.BoardRole).filter(models.BoardRole.id == body.role_id, models.BoardRole.board_id == board_id).first()
        if not role:
            raise HTTPException(404, "Role not found")
        member.role = "member"          # custom roles replace admin/member
    member.custom_role_id = role.id if role else None
    target = db.query(models.User).filter(models.User.id == user_id).first()
    _log(db, board_id, current_user, "member.role_changed", "member", user_id, target.full_name if target else "", f"→ {role.name if role else 'member'}")
    db.commit()
    db.refresh(member)
    manager.send(board_id, {"type": "member_updated", "user_id": user_id, "role": member.role})
    return member



# ── Duplicate-card detection & merging ───────────────────────────────────────
def _can_merge(board: models.Board, user: models.User, db: Session) -> bool:
    if user.is_admin or board.owner_id == user.id:
        return True
    m = db.query(models.BoardMember).filter(models.BoardMember.board_id == board.id, models.BoardMember.user_id == user.id).first()
    if not m:
        return False
    if m.role == "admin":
        return True
    if m.custom_role_id:
        r = db.query(models.BoardRole).filter(models.BoardRole.id == m.custom_role_id).first()
        return bool(r and r.can_merge_cards)
    return False


def _responsible_ids(board: models.Board, db: Session) -> list:
    """Who hears about possible duplicates: the owner + anyone whose role may merge cards."""
    ids = {board.owner_id}
    role_ids = [r.id for r in db.query(models.BoardRole).filter(models.BoardRole.board_id == board.id, models.BoardRole.can_merge_cards.is_(True)).all()]
    if role_ids:
        ids |= {m.user_id for m in db.query(models.BoardMember).filter(models.BoardMember.board_id == board.id, models.BoardMember.custom_role_id.in_(role_ids)).all()}
    return list(ids)


def _board_cards(board_id: int, db: Session):
    return (db.query(models.Card).join(models.List, models.Card.list_id == models.List.id)
            .filter(models.List.board_id == board_id, models.Card.is_archived.is_(False), models.List.is_archived.is_(False)).all())


def _find_similar(card: models.Card, candidates) -> list:
    out = []
    for other in candidates:
        if other.id == card.id:
            continue
        score, shared = similarity.similarity(card.title, card.description or "", other.title, other.description or "")
        if score >= similarity.THRESHOLD:
            out.append((other, score, shared))
    return sorted(out, key=lambda x: -x[1])[:5]


def _detect_duplicates(card: models.Card, actor: models.User, db: Session):
    board = card.list.board
    found = _find_similar(card, _board_cards(board.id, db))
    created = []
    for other, score, shared in found:
        exists = db.query(models.DuplicateFlag).filter(
            ((models.DuplicateFlag.card_id == card.id) & (models.DuplicateFlag.similar_id == other.id)) |
            ((models.DuplicateFlag.card_id == other.id) & (models.DuplicateFlag.similar_id == card.id))).first()
        if exists:
            if exists.status == "pending":
                exists.score = max(exists.score, score)
            continue
        f = models.DuplicateFlag(board_id=board.id, card_id=card.id, similar_id=other.id, score=score,
                                 reasons=", ".join(shared), created_by=actor.id if actor else None)
        db.add(f)
        created.append((other, score))
    if created:
        other, score = created[0]
        more = f" (+{len(created) - 1} more)" if len(created) > 1 else ""
        _notify(db, _responsible_ids(board, db), actor, "duplicate_found",
                f"Possible duplicate on {board.title}: \"{card.title}\" looks {score}% like \"{other.title}\"{more}.",
                board.id, card.id)
        _log(db, board.id, actor, "card.duplicate_flagged", "card", card.id, card.title, f"{score}% like #{other.id}", card_id=card.id)
    db.commit()
    if created:
        manager.send(board.id, {"type": "duplicates_changed"})


def _card_brief(c: models.Card) -> dict:
    return {
        "id": c.id, "title": c.title, "description": c.description or "", "list_title": c.list.title if c.list else "",
        "deadline": c.deadline, "is_completed": c.is_completed, "is_archived": c.is_archived, "created_at": c.created_at,
        "priority": {"name": c.priority.name, "color": c.priority.color, "position": c.priority.position} if c.priority else None,
        "labels": [{"id": l.id, "name": l.name, "color": l.color} for l in c.labels],
        "members": [{"id": m.id, "full_name": m.full_name, "avatar_color": m.avatar_color} for m in c.members],
        "checklists": [{"title": cl.title, "items": len(cl.items), "done": sum(1 for i in cl.items if i.is_done)} for cl in c.checklists],
        "comments": len(c.comments), "attachments": len(c.attachments),
    }


def _cards_by_id(ids, db: Session) -> dict:
    """Load many cards (with their list) in one go; their labels, members, checklists etc. come in batches."""
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {c.id: c for c in db.query(models.Card).options(joinedload(models.Card.list)).filter(models.Card.id.in_(ids)).all()}


def _flag_out(f: models.DuplicateFlag, db: Session, cards: Optional[dict] = None, users: Optional[dict] = None) -> dict:
    if cards is None:
        cards = _cards_by_id([f.card_id, f.similar_id], db)
    a, b = cards.get(f.card_id), cards.get(f.similar_id)
    if users is not None:
        by = users.get(f.created_by)
    else:
        by = db.query(models.User).filter(models.User.id == f.created_by).first() if f.created_by else None
    out = {"id": f.id, "score": f.score, "reasons": [r for r in (f.reasons or "").split(", ") if r], "status": f.status,
           "created_at": f.created_at, "created_by": by.full_name if by else None,
           "card": _card_brief(a) if a else None, "similar": _card_brief(b) if b else None}
    if a and b:
        out["score"] = similarity.similarity(a.title, a.description or "", b.title, b.description or "")[0] if f.status == "pending" else f.score
        bd = similarity.breakdown(a.title, a.description or "", b.title, b.description or "")
        shared = set(bd["shared_title"]) | set(bd["shared_desc"])
        out["breakdown"] = {k: bd[k] for k in ("title_words", "title_text", "description")}
        out["shared_title"], out["shared_desc"] = bd["shared_title"], bd["shared_desc"]
        out["highlight"] = {
            str(a.id): {"title": similarity.matched_words(a.title, shared), "description": similarity.matched_words(a.description or "", shared)},
            str(b.id): {"title": similarity.matched_words(b.title, shared), "description": similarity.matched_words(b.description or "", shared)},
        }
    return out


# ── Database backups (system admins) ──────────────────────────────────────────
BACKUP_BUCKET = "backups"
_BACKUP_NAME = re.compile(r"meetasco-\d{8}-\d{6}(-[a-z]+)?\.json\.gz")


def _backup_name(name: str) -> str:
    if not _BACKUP_NAME.fullmatch(name or ""):
        raise HTTPException(404, "Backup not found")
    return name


def _create_backup(admin: models.User, db: Session, tag: str = "") -> dict:
    data = backup.make_backup(engine)
    name = f"meetasco-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}{'-' + tag if tag else ''}.json.gz"
    storage.save(name, data, "application/gzip", bucket=BACKUP_BUCKET)
    info = backup.summary(data)
    sysutil.syslog(db, admin, "backup.created", "backup", None, name, f"{info['row_count']} rows, {len(data)} bytes")
    db.commit()
    return {"name": name, "size": len(data), "row_count": info["row_count"], "tables": len(info["tables"])}


@app.get("/api/admin/backups")
def list_backups(_: models.User = Depends(auth.get_admin_viewer)):
    return [b for b in storage.list_files(BACKUP_BUCKET) if _BACKUP_NAME.fullmatch(b["name"])]


@app.post("/api/admin/backups")
def create_backup(db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    return _create_backup(admin, db)


@app.get("/api/admin/backups/{name}")
def download_backup(name: str, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    name = _backup_name(name)
    data = storage.read(name, bucket=BACKUP_BUCKET)
    if data is None:
        raise HTTPException(404, "Backup not found")
    sysutil.syslog(db, admin, "backup.downloaded", "backup", None, name)
    db.commit()
    return _Response(content=data, media_type="application/gzip",
                     headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


@app.get("/api/admin/backups/{name}/summary")
def backup_summary(name: str, _: models.User = Depends(auth.get_admin_viewer)):
    data = storage.read(_backup_name(name), bucket=BACKUP_BUCKET)
    if data is None:
        raise HTTPException(404, "Backup not found")
    return backup.summary(data)


@app.delete("/api/admin/backups/{name}", status_code=204)
def delete_backup(name: str, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    name = _backup_name(name)
    storage.delete(name, bucket=BACKUP_BUCKET)
    sysutil.syslog(db, admin, "backup.deleted", "backup", None, name)
    db.commit()


class RestoreBody(BaseModel):
    confirm: str


@app.post("/api/admin/backups/{name}/restore")
def restore_backup_endpoint(name: str, body: RestoreBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    """Replace ALL data with this backup. A safety backup of the current data is made first."""
    if (body.confirm or "").strip().upper() != "RESTORE":
        raise HTTPException(400, "Type RESTORE to confirm.")
    name = _backup_name(name)
    data = storage.read(name, bucket=BACKUP_BUCKET)
    if data is None:
        raise HTTPException(404, "Backup not found")
    safety = _create_backup(admin, db, tag="before-restore")
    admin_id, admin_name = admin.id, admin.username
    db.close()                                   # release this session before the tables are replaced
    try:
        restored = backup.restore_backup(engine, data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"Restore failed and nothing was changed: {e.__class__.__name__}")
    with SessionLocal() as s2:
        actor = s2.get(models.User, admin_id)
        sysutil.syslog(s2, actor, "backup.restored", "backup", None, name, f"by {admin_name}; safety copy {safety['name']}")
        s2.commit()
    return {"restored": restored, "safety_backup": safety["name"]}


# ── Feedback (bug reports & suggestions) ──────────────────────────────────────
FEEDBACK_KINDS = ("bug", "suggestion", "other")
FEEDBACK_STATUSES = ("new", "reviewing", "planned", "resolved", "closed")


class FeedbackIn(BaseModel):
    kind: str = "bug"
    title: str
    description: str
    page_url: Optional[str] = None


class FeedbackUpdate(BaseModel):
    status: Optional[str] = None
    admin_note: Optional[str] = None


def _feedback_out(f: models.Feedback, admin: bool = False) -> dict:
    out = {"id": f.id, "kind": f.kind, "title": f.title, "description": f.description, "status": f.status,
           "admin_note": f.admin_note, "created_at": f.created_at, "updated_at": f.updated_at}
    if admin:
        u = f.user
        out["page_url"] = f.page_url
        out["user"] = {"id": u.id, "full_name": u.full_name, "username": u.username, "email": u.email,
                       "avatar_color": u.avatar_color} if u else None
    return out


@app.post("/api/cards/{card_id}/images")
def upload_card_image(card_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """An image pasted or dropped into a card description. Stored like other uploads; the description links it."""
    card = _card_or_404(card_id, db)
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    ext = os.path.splitext(file.filename or "")[1].lower()
    ctype = (file.content_type or "").lower()
    if ext not in {".png", ".jpg", ".jpeg", ".gif", ".webp"} and not ctype.startswith("image/"):
        raise HTTPException(400, "Only images can be added (PNG, JPG, GIF or WebP).")
    if ext not in {".png", ".jpg", ".jpeg", ".gif", ".webp"}:
        ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(ctype, ".png")
    data = file.file.read()
    limit = 4 if os.getenv("VERCEL") else 8
    if len(data) > limit * 1024 * 1024:
        raise HTTPException(413, f"That image is too large (limit {limit} MB).")
    name = f"desc_{card_id}_{uuid.uuid4().hex}{ext}"
    storage.save(name, data, ctype or "image/png")
    # the same file also shows under the card's attachments (one copy in storage)
    original = os.path.basename(file.filename or "")
    if not original or original.lower() in ("image.png", "blob", "pasted-image.png", "pasted-image.jpg"):
        original = f"Pasted image {datetime.now(timezone.utc):%Y-%m-%d %H%M%S}{ext}"
    att = models.Attachment(filename=original, stored_name=name, file_size=len(data),
                            content_type=ctype or "image/png", card_id=card_id, uploader_id=current_user.id)
    db.add(att)
    _log(db, card.list.board_id, current_user, "attachment.added", "card", card.id, card.title, att.filename, card_id=card.id)
    db.commit()
    db.refresh(att)
    return {"url": f"/uploads/{name}", "attachment": schemas.AttachmentOut.model_validate(att).model_dump(mode="json")}


COMMENT_MEDIA = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
                 ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4"}


@app.post("/api/cards/{card_id}/comment-media")
def upload_comment_media(card_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """A screenshot or video for a comment (pasted, dropped or picked). Anyone who can comment can add one;
    it also shows under the card's attachments."""
    card = _card_or_404(card_id, db)
    _assert_board_member(card.list.board_id, current_user.id, db)
    ext = os.path.splitext(file.filename or "")[1].lower()
    ctype = (file.content_type or "").lower()
    if ext not in COMMENT_MEDIA:
        ext = next((e for e, t in COMMENT_MEDIA.items() if t == ctype), "")
    if not ext:
        raise HTTPException(400, "Only images (PNG, JPG, GIF, WebP) and videos (MP4, WebM, MOV) can go in a comment.")
    data = file.file.read()
    limit = int(sysutil.get_settings(db)["max_upload_mb"])
    if os.getenv("VERCEL"):
        limit = min(limit, 4)            # Vercel functions accept at most 4.5 MB per request
    if len(data) > limit * 1024 * 1024:
        raise HTTPException(413, f"That file is too large (limit {limit} MB).")
    name = f"cm_{card_id}_{uuid.uuid4().hex}{ext}"
    storage.save(name, data, COMMENT_MEDIA[ext])
    original = os.path.basename(file.filename or "")
    if not original or original.lower() in ("image.png", "blob", "pasted-image.png", "pasted-image.jpg"):
        kind = "video" if COMMENT_MEDIA[ext].startswith("video/") else "image"
        original = f"Pasted {kind} {datetime.now(timezone.utc):%Y-%m-%d %H%M%S}{ext}"
    att = models.Attachment(filename=original, stored_name=name, file_size=len(data),
                            content_type=COMMENT_MEDIA[ext], card_id=card_id, uploader_id=current_user.id)
    db.add(att)
    _log(db, card.list.board_id, current_user, "attachment.added", "card", card.id, card.title, att.filename, card_id=card.id)
    db.commit()
    db.refresh(att)
    db.refresh(card)
    _broadcast_card(card.list.board_id, card)
    return {"url": f"/uploads/{name}", "kind": "video" if COMMENT_MEDIA[ext].startswith("video/") else "image",
            "attachment": schemas.AttachmentOut.model_validate(att).model_dump(mode="json")}


@app.post("/api/feedback/images")
def upload_feedback_image(file: UploadFile = File(...), current_user: models.User = Depends(auth.get_current_user)):
    ext = os.path.splitext(file.filename or "")[1].lower()
    ctype = (file.content_type or "").lower()
    if ext not in {".png", ".jpg", ".jpeg", ".gif", ".webp"} and not ctype.startswith("image/"):
        raise HTTPException(400, "Only images can be added (PNG, JPG, GIF or WebP).")
    if ext not in {".png", ".jpg", ".jpeg", ".gif", ".webp"}:
        ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(ctype, ".png")
    data = file.file.read()
    limit = 4 if os.getenv("VERCEL") else 8
    if len(data) > limit * 1024 * 1024:
        raise HTTPException(413, f"That image is too large (limit {limit} MB).")
    name = f"fb_{current_user.id}_{uuid.uuid4().hex}{ext}"
    storage.save(name, data, ctype or "image/png")
    return {"url": f"/uploads/{name}"}


@app.post("/api/feedback")
def create_feedback(body: FeedbackIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    title = " ".join((body.title or "").split())
    desc = (body.description or "").strip()
    text_only = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", desc)
    text_only = re.sub(r"[\s*\-#>`_]+", " ", text_only).strip()
    if body.kind not in FEEDBACK_KINDS:
        raise HTTPException(400, "Pick bug, suggestion or other.")
    if len(title) < 4:
        raise HTTPException(400, "Give it a short title (at least 4 characters).")
    if len(title) > 150:
        raise HTTPException(400, "The title can be at most 150 characters.")
    if len(text_only) < 10:
        raise HTTPException(400, "Describe it in a few words (at least 10 characters).")
    if len(desc) > 20000:
        raise HTTPException(400, "The description is too long (20,000 characters max).")
    fb = models.Feedback(user_id=current_user.id, kind=body.kind, title=title, description=desc,
                         page_url=(body.page_url or "")[:300] or None)
    db.add(fb)
    db.flush()
    sysutil.syslog(db, current_user, "feedback.created", "feedback", fb.id, title[:80], body.kind)
    db.commit()
    db.refresh(fb)
    return _feedback_out(fb)


@app.get("/api/feedback/mine")
def my_feedback(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    rows = (db.query(models.Feedback).filter(models.Feedback.user_id == current_user.id)
            .order_by(models.Feedback.created_at.desc()).all())
    return [_feedback_out(f) for f in rows]


@app.get("/api/admin/feedback")
def admin_feedback(status: Optional[str] = None, kind: Optional[str] = None, q: Optional[str] = None,
                   db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    query = db.query(models.Feedback)
    if status and status != "all":
        query = query.filter(models.Feedback.status == status)
    if kind and kind != "all":
        query = query.filter(models.Feedback.kind == kind)
    if q:
        like = f"%{q.strip()}%"
        query = query.filter((models.Feedback.title.ilike(like)) | (models.Feedback.description.ilike(like)))
    rows = query.order_by(models.Feedback.created_at.desc()).limit(500).all()
    counts = dict(db.query(models.Feedback.status, func.count(models.Feedback.id)).group_by(models.Feedback.status).all())
    kinds = dict(db.query(models.Feedback.kind, func.count(models.Feedback.id)).group_by(models.Feedback.kind).all())
    return {"items": [_feedback_out(f, admin=True) for f in rows],
            "counts": {s: counts.get(s, 0) for s in FEEDBACK_STATUSES}, "kinds": {k: kinds.get(k, 0) for k in FEEDBACK_KINDS}}


@app.patch("/api/admin/feedback/{feedback_id}")
def admin_update_feedback(feedback_id: int, body: FeedbackUpdate, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    fb = db.query(models.Feedback).filter(models.Feedback.id == feedback_id).first()
    if not fb:
        raise HTTPException(404, "Feedback not found")
    changes = body.model_dump(exclude_unset=True)
    if "status" in changes:
        if changes["status"] not in FEEDBACK_STATUSES:
            raise HTTPException(400, "Unknown status")
        if changes["status"] != fb.status and fb.user_id:
            label = {"reviewing": "is being reviewed", "planned": "is planned", "resolved": "was resolved",
                     "closed": "was closed", "new": "was reopened"}[changes["status"]]
            _notify(db, [fb.user_id], admin, "feedback_update", f'Your feedback "{fb.title[:60]}" {label}', None, None)
        fb.status = changes["status"]
    if "admin_note" in changes:
        fb.admin_note = (changes["admin_note"] or "").strip()[:2000] or None
    sysutil.syslog(db, admin, "feedback.updated", "feedback", fb.id, fb.title[:80], fb.status)
    db.commit()
    db.refresh(fb)
    return _feedback_out(fb, admin=True)


# ── Change stamp (used instead of the live connection when deployed on Vercel) ─
@app.get("/api/boards/{board_id}/version")
def board_version(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """A short fingerprint of the board. The page polls it and reloads when it changes."""
    _assert_board_member(board_id, current_user.id, db)
    act = db.query(func.max(models.Activity.id)).filter(models.Activity.board_id == board_id).scalar() or 0
    cards = (db.query(func.count(models.Card.id), func.max(models.Card.updated_at), func.sum(models.Card.position))
             .join(models.List, models.Card.list_id == models.List.id)
             .filter(models.List.board_id == board_id).one())
    lists = db.query(func.count(models.List.id), func.sum(models.List.position)).filter(models.List.board_id == board_id).one()
    flags = (db.query(func.count(models.DuplicateFlag.id), func.max(models.DuplicateFlag.id))
             .filter(models.DuplicateFlag.board_id == board_id, models.DuplicateFlag.status == "pending").one())
    stamp = f"{act}.{cards[0]}.{cards[1].timestamp() if cards[1] else 0}.{cards[2] or 0}.{lists[0]}.{lists[1] or 0}.{flags[0]}.{flags[1] or 0}"
    return {"version": stamp}


# ── Workload ──────────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/workload")
def board_workload(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Open cards per board member, weighted into load points:
    1 per open card, +1 if it is one of the board's top two priority levels, +1 if it is overdue."""
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    now = _wall_now().replace(tzinfo=None)      # due dates are clock times (see _wall_now)
    soon = now + timedelta(days=7)
    month_ago = now - timedelta(days=30)
    prios = sorted(board.priorities, key=lambda p: p.position or 0, reverse=True)   # higher position = more urgent
    urgent_ids = {p.id for p in prios[:2]}

    cards = (db.query(models.Card).join(models.List, models.Card.list_id == models.List.id)
             .options(noload(models.Card.comments), noload(models.Card.attachments), noload(models.Card.checklists),
                      noload(models.Card.labels), joinedload(models.Card.list))
             .filter(models.List.board_id == board_id, models.Card.is_archived == False, models.List.is_archived == False)  # noqa: E712
             .all())
    member_ids = {m.user_id for m in board.members} | {board.owner_id}
    users = {u.id: u for u in db.query(models.User).filter(models.User.id.in_(member_ids)).all()}
    stats = {uid: {"open": 0, "overdue": 0, "due_soon": 0, "urgent": 0, "done_30d": 0, "points": 0, "cards": []} for uid in users}
    unassigned = 0
    done_lists = {"done", "completed", "complete", "closed", "shipped", "finished", "released"}
    for c in cards:
        dl = _naive(c.deadline)
        if c.is_completed or (c.list and c.list.title.strip().lower() in done_lists):
            for m in c.members:
                if m.id in stats and _naive(c.updated_at) and _naive(c.updated_at) >= month_ago:
                    stats[m.id]["done_30d"] += 1
            continue
        if not c.members:
            unassigned += 1
        overdue = bool(dl and dl < now)
        due_soon = bool(dl and now <= dl <= soon)
        urgent = c.priority_id in urgent_ids
        for m in c.members:
            st = stats.get(m.id)
            if st is None:
                continue
            st["open"] += 1
            st["overdue"] += overdue
            st["due_soon"] += due_soon
            st["urgent"] += urgent
            st["points"] += 1 + urgent + overdue
            st["cards"].append({
                "id": c.id, "title": c.title, "list": c.list.title if c.list else "", "deadline": c.deadline,
                "priority": {"name": c.priority.name, "color": c.priority.color} if c.priority else None,
                "overdue": overdue, "due_soon": due_soon, "urgent": urgent, "co_assignees": len(c.members) - 1,
            })

    # open cards these people carry on their other boards (context, not counted in points)
    other = dict(db.query(models.card_members.c.user_id, func.count(models.Card.id))
                 .join(models.Card, models.Card.id == models.card_members.c.card_id)
                 .join(models.List, models.List.id == models.Card.list_id)
                 .join(models.Board, models.Board.id == models.List.board_id)
                 .filter(models.card_members.c.user_id.in_(list(users)), models.List.board_id != board_id,
                         models.Card.is_completed == False, models.Card.is_archived == False,  # noqa: E712
                         models.List.is_archived == False, models.Board.is_archived == False)  # noqa: E712
                 .group_by(models.card_members.c.user_id).all())

    role_of = {m.user_id: m.role for m in board.members}
    out = []
    for uid, st in stats.items():
        u = users[uid]
        st["cards"].sort(key=lambda x: (not x["overdue"], not x["urgent"], _naive(x["deadline"]) or datetime.max))
        out.append({"user": {"id": u.id, "full_name": u.full_name, "username": u.username, "avatar_color": u.avatar_color},
                    "role": "owner" if uid == board.owner_id else role_of.get(uid, "member"),
                    "other_boards_open": other.get(uid, 0), **st})
    out.sort(key=lambda x: -x["points"])
    return {"members": out, "unassigned": unassigned, "urgent_priorities": [p.name for p in prios[:2]]}


@app.get("/api/boards/{board_id}/duplicates")
def list_duplicates(board_id: int, status: str = "pending", db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    q = db.query(models.DuplicateFlag).filter(models.DuplicateFlag.board_id == board_id)
    if status != "all":
        q = q.filter(models.DuplicateFlag.status == status)
    flags = [f for f in q.order_by(models.DuplicateFlag.created_at.desc()).all()]
    cards = _cards_by_id([f.card_id for f in flags] + [f.similar_id for f in flags], db)
    uids = {f.created_by for f in flags if f.created_by}
    users = {u.id: u for u in db.query(models.User).filter(models.User.id.in_(uids)).all()} if uids else {}
    items = [_flag_out(f, db, cards, users) for f in flags]
    return {"can_merge": _can_merge(board, current_user, db), "items": [x for x in items if x["card"] and x["similar"]]}


@app.get("/api/cards/{card_id}/similar")
def card_similar(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    _assert_board_member(card.list.board_id, current_user.id, db)
    return [{"score": sc, "reasons": sh, "card": _card_brief(o)} for o, sc, sh in _find_similar(card, _board_cards(card.list.board_id, db))]


@app.post("/api/boards/{board_id}/duplicates/scan")
def scan_duplicates(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if not _can_merge(board, current_user, db):
        raise HTTPException(403, "You can’t review duplicates on this board")
    cards = sorted(_board_cards(board_id, db), key=lambda c: c.created_at or datetime.min)
    before = db.query(models.DuplicateFlag).filter(models.DuplicateFlag.board_id == board_id).count()
    for i, c in enumerate(cards):          # compare each card with the older ones
        for other, score, shared in _find_similar(c, cards[:i]):
            pair = db.query(models.DuplicateFlag).filter(
                ((models.DuplicateFlag.card_id == c.id) & (models.DuplicateFlag.similar_id == other.id)) |
                ((models.DuplicateFlag.card_id == other.id) & (models.DuplicateFlag.similar_id == c.id))).first()
            if not pair:
                db.add(models.DuplicateFlag(board_id=board_id, card_id=c.id, similar_id=other.id, score=score, reasons=", ".join(shared), created_by=current_user.id))
    db.commit()
    found = db.query(models.DuplicateFlag).filter(models.DuplicateFlag.board_id == board_id).count() - before
    manager.send(board_id, {"type": "duplicates_changed"})
    return {"new": found}


def _flag_for_action(flag_id: int, user: models.User, db: Session) -> tuple:
    f = db.query(models.DuplicateFlag).filter(models.DuplicateFlag.id == flag_id).first()
    if not f:
        raise HTTPException(404, "Not found")
    board = _get_board_or_404(f.board_id, db)
    if not _can_merge(board, user, db):
        raise HTTPException(403, "Only the board owner or someone with the merge permission can do this")
    if f.status != "pending":
        raise HTTPException(409, f"Already {f.status}")
    return f, board


@app.post("/api/duplicates/{flag_id}/dismiss")
def dismiss_duplicate(flag_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    f, board = _flag_for_action(flag_id, current_user, db)
    f.status, f.resolved_by, f.resolved_at = "dismissed", current_user.id, datetime.now(timezone.utc)
    _log(db, board.id, current_user, "card.duplicate_dismissed", "card", f.card_id, "", f"not a duplicate of #{f.similar_id}", card_id=f.card_id)
    db.commit()
    manager.send(board.id, {"type": "duplicates_changed"})
    return {"ok": True}


def _merge_plan(keep: models.Card, other: models.Card, title_from: int) -> dict:
    """What the merged card will look like, field by field, with where each value came from."""
    def pos(c):   # higher position = more urgent; no priority ranks lowest
        return c.priority.position if c.priority else -1
    prio_src = keep if pos(keep) >= pos(other) else other
    desc = keep.description or ""
    od = (other.description or "").strip()
    if od and od not in desc:
        desc = (desc.rstrip() + "\n\n" if desc.strip() else "") + f"---\n**Merged from \"{other.title}\"** (#{other.id})\n\n{od}"
    dls = [c.deadline for c in (keep, other) if c.deadline]
    sts = [c.start_date for c in (keep, other) if c.start_date]
    keep_label_ids = {l.id for l in keep.labels}
    keep_member_ids = {m.id for m in keep.members}
    return {
        "title": {"value": other.title if title_from == other.id else keep.title, "from": title_from},
        "description": {"value": desc, "from": "both" if od and od not in (keep.description or "") else keep.id},
        "priority": {"value": ({"name": prio_src.priority.name, "color": prio_src.priority.color} if prio_src.priority else None), "from": prio_src.id, "id": prio_src.priority_id},
        "deadline": {"value": min(dls) if dls else None, "from": (keep.id if keep.deadline and (not other.deadline or keep.deadline <= other.deadline) else other.id) if dls else None},
        "start_date": {"value": min(sts) if sts else None},
        "labels": [{"id": l.id, "name": l.name, "color": l.color, "from": keep.id if l.id in keep_label_ids else other.id, "both": l.id in keep_label_ids and l.id in {x.id for x in other.labels}}
                   for l in list(keep.labels) + [l for l in other.labels if l.id not in keep_label_ids]],
        "members": [{"id": m.id, "full_name": m.full_name, "avatar_color": m.avatar_color, "from": keep.id if m.id in keep_member_ids else other.id, "both": m.id in keep_member_ids and m.id in {x.id for x in other.members}}
                    for m in list(keep.members) + [m for m in other.members if m.id not in keep_member_ids]],
        "checklists": [{"title": cl.title, "items": len(cl.items), "from": keep.id} for cl in keep.checklists] +
                      [{"title": f"{cl.title} (from #{other.id})", "items": len(cl.items), "from": other.id} for cl in other.checklists],
        "comments": {"keep": len(keep.comments), "moved": len(other.comments)},
        "attachments": {"keep": len(keep.attachments), "moved": len(other.attachments)},
        "list": keep.list.title if keep.list else "",
        "archived": {"id": other.id, "title": other.title},
        "dropped": _dropped(keep, other, title_from, prio_src, dls),
        "already": {
            "labels": [l.name for l in other.labels if l.id in keep_label_ids],
            "members": [m.full_name for m in other.members if m.id in keep_member_ids],
            "description": bool(od) and od in (keep.description or ""),
        },
    }


def _dropped(keep: models.Card, other: models.Card, title_from: int, prio_src: models.Card, dls: list) -> list:
    """Values from either card that the merged card will NOT use (they stay on the archived card)."""
    out = []
    unused = keep if title_from == other.id else other
    out.append({"field": "Title", "value": unused.title, "from": unused.id, "why": "the other title was chosen"})
    loser = other if prio_src.id == keep.id else keep
    if loser.priority and (not prio_src.priority or loser.priority.id != prio_src.priority.id):
        out.append({"field": "Priority", "value": loser.priority.name, "from": loser.id, "why": "the higher priority wins"})
    later = [c for c in (keep, other) if c.deadline and dls and c.deadline != min(dls)]
    for c in later:
        out.append({"field": "Due date", "value": c.deadline.strftime("%b %d, %Y"), "from": c.id, "why": "the earlier date wins"})
    if other.list and keep.list and other.list_id != keep.list_id:
        out.append({"field": "List", "value": other.list.title, "from": other.id, "why": f"the card stays in {keep.list.title}"})
    if other.is_completed != keep.is_completed:
        out.append({"field": "Status", "value": "Done" if other.is_completed else "Not done", "from": other.id, "why": "the kept card’s status is used"})
    if other.cover_color and other.cover_color != keep.cover_color:
        out.append({"field": "Cover colour", "value": other.cover_color, "from": other.id, "why": "the kept card’s cover is used"})
    return out


def _pair(f: models.DuplicateFlag, keep_id: int, db: Session) -> tuple:
    if keep_id not in (f.card_id, f.similar_id):
        raise HTTPException(400, "Choose one of the two cards to keep")
    keep = _card_or_404(keep_id, db)
    other = _card_or_404(f.similar_id if keep_id == f.card_id else f.card_id, db)
    return keep, other


@app.get("/api/duplicates/{flag_id}/merge-preview")
def merge_preview(flag_id: int, keep: int, title_from: Optional[int] = None, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    f, _ = _flag_for_action(flag_id, current_user, db)
    k, o = _pair(f, keep, db)
    return {"keep": _card_brief(k), "other": _card_brief(o), "result": _merge_plan(k, o, title_from or k.id)}


class MergeBody(BaseModel):
    keep: int
    title_from: Optional[int] = None


@app.post("/api/duplicates/{flag_id}/merge")
def merge_duplicate(flag_id: int, body: MergeBody, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    f, board = _flag_for_action(flag_id, current_user, db)
    keep, other = _pair(f, body.keep, db)
    plan = _merge_plan(keep, other, body.title_from or keep.id)
    keep.title = plan["title"]["value"]
    keep.description = plan["description"]["value"]
    if plan["priority"]["id"]:
        keep.priority_id = plan["priority"]["id"]
    keep.deadline = plan["deadline"]["value"]
    keep.start_date = plan["start_date"]["value"]
    for l in list(other.labels):
        if l not in keep.labels:
            keep.labels.append(l)
    for m in list(other.members):
        if m not in keep.members and _is_board_member(keep.list.board_id, m.id, db):
            keep.members.append(m)
    base = len(keep.checklists)
    for i, cl in enumerate(list(other.checklists)):
        cl.card_id, cl.title, cl.position = keep.id, f"{cl.title} (from #{other.id})"[:100], base + i
    for c in list(other.comments):
        c.card_id = keep.id
    for a in list(other.attachments):
        a.card_id = keep.id
    other.is_archived, other.archived_at = True, datetime.now(timezone.utc)
    other.description = f"**Merged into \"{keep.title}\"** (#{keep.id}) by {current_user.full_name}.\n\n" + (other.description or "")
    now = datetime.now(timezone.utc)
    f.status, f.resolved_by, f.resolved_at = "merged", current_user.id, now
    # any other open flags that involve the archived card are settled too
    for g in db.query(models.DuplicateFlag).filter(models.DuplicateFlag.status == "pending",
            (models.DuplicateFlag.card_id == other.id) | (models.DuplicateFlag.similar_id == other.id)).all():
        g.status, g.resolved_by, g.resolved_at = "merged", current_user.id, now
    _log(db, board.id, current_user, "card.merged", "card", keep.id, keep.title, f"merged #{other.id} \"{other.title}\" into it", card_id=keep.id)
    creator = f.created_by
    if creator:
        _notify(db, [creator], current_user, "duplicate_merged", f"\"{other.title}\" was merged into \"{keep.title}\" on {board.title}.", board.id, keep.id)
    db.commit()
    db.expire_all()
    keep = _card_or_404(keep.id, db)
    manager.send(board.id, {"type": "board_refresh"})
    return {"card": schemas.CardOut.model_validate(keep).model_dump(mode="json"), "archived_id": other.id}


# ── Single-page app fallback (deployed on Vercel) ─────────────────────────────
# Page addresses such as /login or /boards/9 are drawn by the React app, so a direct visit or
# a reload must get the app's index.html. Vercel routes those paths here; we fetch index.html
# once from the frontend on the same site and keep it for the life of this instance.
_spa_index: dict = {}


# Claude connector (MCP) and the personal access tokens it signs in with
import sys as _sys
import mcp_server
mcp_server.register(app, _sys.modules[__name__])
import mcp_oauth
mcp_oauth.register(app, _sys.modules[__name__])


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str, request: Request):
    if full_path.startswith(("api/", "uploads/", "ws/")) or full_path in ("api", "uploads"):
        raise HTTPException(404, "Not found")
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    if not os.getenv("VERCEL") or not host:
        raise HTTPException(404, "Not found")
    html = _spa_index.get(host)
    if html is None:
        from urllib import request as _rq
        with _rq.urlopen(f"https://{host}/index.html", timeout=10) as r:
            html = r.read()
        _spa_index[host] = html
    return _Response(content=html, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})
