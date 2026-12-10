"""
Where uploaded files (board covers, card attachments) live.

- Supabase Storage when SUPABASE_URL and SUPABASE_SERVICE_KEY are set (needed on Vercel,
  whose file system is read-only and wiped between requests). Files go into a private
  bucket (SUPABASE_BUCKET, default "uploads") and are always served through the API.
- Otherwise the local backend/uploads folder (normal local development).

Uses only the standard library, so no new packages are needed.
"""
import json
import os
from typing import Optional
from urllib import request, error, parse

LOCAL_DIR = os.path.join(os.path.dirname(__file__), "uploads")


def _cfg():
    url = (os.getenv("SUPABASE_URL") or "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_KEY") or ""
    bucket = os.getenv("SUPABASE_BUCKET") or "uploads"
    return (url, key, bucket) if url and key else None


def using_supabase() -> bool:
    return _cfg() is not None


def _req(method: str, path: str, body: Optional[bytes] = None, content_type: Optional[str] = None, extra: Optional[dict] = None):
    url, key, _ = _cfg()
    req = request.Request(f"{url}/storage/v1/{path}", data=body, method=method)
    req.add_header("apikey", key)
    if not key.startswith("sb_"):
        # legacy service_role keys are JWTs and also go in Authorization;
        # new sb_secret_ keys must only be sent as `apikey` (Supabase turns them into a service-role token)
        req.add_header("Authorization", f"Bearer {key}")
    if content_type:
        req.add_header("Content-Type", content_type)
    for k, v in (extra or {}).items():
        req.add_header(k, v)
    return request.urlopen(req, timeout=30)


def _obj(name: str) -> str:
    _, _, bucket = _cfg()
    return f"object/{bucket}/{parse.quote(os.path.basename(name))}"


def save(name: str, data: bytes, content_type: str = "application/octet-stream") -> None:
    name = os.path.basename(name)
    if using_supabase():
        with _req("POST", _obj(name), data, content_type or "application/octet-stream", {"x-upsert": "true"}):
            return
    os.makedirs(LOCAL_DIR, exist_ok=True)
    with open(os.path.join(LOCAL_DIR, name), "wb") as f:
        f.write(data)


def read(name: str) -> Optional[bytes]:
    """The file's bytes, or None if it doesn't exist."""
    name = os.path.basename(name)
    if using_supabase():
        try:
            with _req("GET", _obj(name)) as r:
                return r.read()
        except error.HTTPError as e:
            if e.code in (400, 404):
                return None
            raise
    path = os.path.join(LOCAL_DIR, name)
    if not os.path.exists(path):
        return None
    with open(path, "rb") as f:
        return f.read()


def delete(name: str) -> None:
    """Remove a file; missing files are ignored."""
    name = os.path.basename(name or "")
    if not name:
        return
    if using_supabase():
        _, _, bucket = _cfg()
        try:
            with _req("DELETE", f"object/{bucket}", json.dumps({"prefixes": [name]}).encode(), "application/json"):
                return
        except error.HTTPError:
            return
    path = os.path.join(LOCAL_DIR, name)
    if os.path.exists(path):
        try:
            os.remove(path)
        except OSError:
            pass
