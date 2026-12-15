from datetime import datetime, timedelta
from typing import Optional
from jose import JWTError, jwt
import bcrypt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session
from database import get_db
import models

import os, secrets

# The key that signs every login token. It must come from the environment: the old hard-coded value is in
# git history, so anyone with the repository could forge a login with it.
SECRET_KEY = (os.getenv("SECRET_KEY") or "").strip()
if not SECRET_KEY:
    if os.getenv("VERCEL"):
        raise RuntimeError("SECRET_KEY is not set. Add a long random value in Vercel's Environment Variables.")
    SECRET_KEY = secrets.token_urlsafe(48)   # local only: everyone is signed out when the API restarts
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7  # 7 days for local testing

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


PASSWORD_MIN = 12


def password_problems(password: str, username: str = "", min_len: int = PASSWORD_MIN) -> list:
    """Everything wrong with a new password, as plain sentences (empty list = OK)."""
    pw = password or ""
    need = max(PASSWORD_MIN, int(min_len or 0))
    out = []
    if len(pw) < need:
        out.append(f"at least {need} characters")
    if not any(c.islower() for c in pw):
        out.append("a lowercase letter")
    if not any(c.isupper() for c in pw):
        out.append("an uppercase letter")
    if not any(c.isdigit() for c in pw):
        out.append("a number")
    if not any(not c.isalnum() and not c.isspace() for c in pw):
        out.append("a symbol (like ! @ # $ %)")
    if pw != pw.strip():
        out.append("no spaces at the start or end")
    if username and len(username) >= 3 and username.lower() in pw.lower():
        out.append("not your username")
    return out


def check_password(password: str, username: str = "", min_len: int = PASSWORD_MIN) -> None:
    """Raise a 400 explaining what the password still needs."""
    probs = password_problems(password, username, min_len)
    if probs:
        raise HTTPException(status_code=400, detail="Password needs " + ", ".join(probs[:-1]) + (" and " if len(probs) > 1 else "") + probs[-1] + ".")


def _pw_bytes(password: str) -> bytes:
    # bcrypt only uses the first 72 bytes (older passlib cut them off silently; bcrypt 5 would raise)
    return (password or "").encode("utf-8")[:72]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_pw_bytes(password), bcrypt.gensalt()).decode("ascii")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(_pw_bytes(plain), (hashed or "").encode("ascii"))
    except ValueError:      # malformed or empty stored hash
        return False


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode["exp"] = expire
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def token_for(user: models.User, **extra) -> str:
    """Token carrying the user's session version so 'sign out everywhere' can revoke it."""
    return create_access_token({"sub": str(user.id), "tv": user.token_version or 0, **extra})


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> models.User:
    credentials_exc = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: int = payload.get("sub")
        if user_id is None:
            raise credentials_exc
    except JWTError:
        raise credentials_exc

    user = db.query(models.User).filter(models.User.id == int(user_id)).first()
    if user is None:
        raise credentials_exc
    if int(payload.get("tv", 0)) != (user.token_version or 0):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session ended. Please sign in again.",
                            headers={"WWW-Authenticate": "Bearer"})
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account suspended")
    return user


def get_current_admin(user: models.User = Depends(get_current_user)) -> models.User:
    """Full system admin (can change things)."""
    if not user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="System admin access required")
    return user


def get_admin_viewer(user: models.User = Depends(get_current_user)) -> models.User:
    """Read-only access to the admin console: full admins and support admins."""
    if not (user.is_admin or user.is_support):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="System admin access required")
    return user
