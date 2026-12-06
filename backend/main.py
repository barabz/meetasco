from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File, WebSocket, WebSocketDisconnect, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from typing import List, Optional
from jose import JWTError, jwt
import os, uuid, secrets, re
from datetime import datetime, timedelta, timezone

import models, schemas, auth, sysutil
from sqlalchemy.orm import object_session
from database import engine, get_db
from websocket_manager import manager

UPLOAD_DIR = os.path.join(os.path.dirname(__file__), "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)


app = FastAPI(title="TaskBoard API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

from fastapi.staticfiles import StaticFiles
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")


def _get_board_or_404(board_id: int, db: Session) -> models.Board:
    board = db.query(models.Board).filter(models.Board.id == board_id).first()
    if not board:
        raise HTTPException(404, "Board not found")
    return board


def _is_sysadmin(user_id: int, db: Session) -> bool:
    u = db.get(models.User, user_id)
    return bool(u and u.is_admin and u.is_active)


def _assert_board_member(board_id: int, user_id: int, db: Session):
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member and not _is_sysadmin(user_id, db):
        raise HTTPException(403, "Not a member of this board")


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
    """One rule for both invites and board members, following the board owner:
    unlimited_invites (or a system admin) = no cap; otherwise the owner's custom limit,
    otherwise the system default (20)."""
    owner = board.owner
    if owner.is_admin or owner.unlimited_invites:
        return None
    if owner.collaborator_limit is not None:
        return owner.collaborator_limit
    db = object_session(board)
    return int(sysutil.get_settings(db)["default_collaborator_limit"]) if db else sysutil.DEFAULT_COLLABORATOR_LIMIT


def _collaborator_count(board: models.Board, db: Session) -> int:
    return db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board.id,
        models.BoardMember.user_id != board.owner_id,
    ).count()


def _board_is_full(board: models.Board, db: Session) -> bool:
    limit = _collaborator_limit(board)
    return limit is not None and _collaborator_count(board, db) >= limit


def _assert_room_for_collaborator(board: models.Board, db: Session):
    if _board_is_full(board, db):
        raise HTTPException(
            403,
            f"This board has reached its limit of {_collaborator_limit(board)} collaborators. "
            "Ask a system admin for more room.",
        )


def _check_perm(board_id: int, user: models.User, field: str, db: Session):
    """Raise 403 if a 'member'-role user lacks the specified permission."""
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user.id,
    ).first()
    if user.is_admin:
        return
    if not member:
        raise HTTPException(403, "Not a board member")
    if member.role in ("owner", "admin"):
        return
    perm = db.query(models.BoardPermission).filter(
        models.BoardPermission.board_id == board_id,
        models.BoardPermission.role == "member",
    ).first()
    if perm and not getattr(perm, field, True):
        raise HTTPException(403, "Permission denied")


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
    return manager.broadcast(board_id, {"type": kind, "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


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
        if not member and not ws_user.is_admin:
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
@app.post("/api/auth/register", response_model=schemas.Token)
def register(user_in: schemas.UserCreate, db: Session = Depends(get_db)):
    cfg = sysutil.get_settings(db)
    if not cfg["registration_open"]:
        raise HTTPException(403, "Registration is currently closed. Ask a system admin for access.")
    if len(user_in.password) < int(cfg["min_password_length"]):
        raise HTTPException(400, f"Password must be at least {cfg['min_password_length']} characters")
    if db.query(models.User).filter(models.User.username == user_in.username).first():
        raise HTTPException(400, "Username already taken")
    if db.query(models.User).filter(models.User.email == user_in.email).first():
        raise HTTPException(400, "Email already registered")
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


@app.post("/api/auth/login", response_model=schemas.Token)
def login(creds: schemas.UserLogin, db: Session = Depends(get_db)):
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


@app.get("/api/auth/me", response_model=schemas.UserOut)
def me(current_user: models.User = Depends(auth.get_current_user)):
    return current_user


@app.get("/api/users", response_model=List[schemas.UserOut])
def list_users(db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return db.query(models.User).all()


@app.get("/api/users/{user_id}/cards", response_model=List[schemas.CardOut])
def get_user_cards(user_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    if not db.query(models.User).filter(models.User.id == user_id).first():
        raise HTTPException(status_code=404, detail="User not found")
    return (
        db.query(models.Card)
        .join(models.card_members, models.card_members.c.card_id == models.Card.id)
        .filter(models.card_members.c.user_id == user_id, models.Card.is_archived.is_(False))
        .all()
    )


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
                    })
    return result


# ── Boards ────────────────────────────────────────────────────────────────────
@app.get("/api/boards", response_model=List[schemas.BoardSummary])
def list_boards(archived: bool = False, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return (
        db.query(models.Board)
        .join(models.BoardMember, models.BoardMember.board_id == models.Board.id)
        .filter(models.BoardMember.user_id == current_user.id, models.Board.is_archived.is_(archived))
        .all()
    )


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
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    _ensure_priorities(board, db)
    return _board_out(board)


@app.put("/api/boards/{board_id}", response_model=schemas.BoardOut)
async def update_board(board_id: int, board_in: schemas.BoardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403)
    changed = []
    for k, v in board_in.model_dump(exclude_none=True).items():
        if getattr(board, k) != v:
            changed.append(k)
        setattr(board, k, v)
    if changed:
        _log(db, board_id, current_user, "board.updated", "board", board_id, board.title, "changed " + ", ".join(changed))
    db.commit()
    db.refresh(board)
    await manager.broadcast(board_id, {"type": "board_updated", "data": schemas.BoardOut.model_validate(board).model_dump(mode="json")})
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
        raise HTTPException(403)
    db.delete(board)
    db.commit()


@app.post("/api/boards/{board_id}/cover", response_model=schemas.BoardSummary)
async def upload_board_cover(board_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user, db)
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        raise HTTPException(400, "Unsupported file type")
    filename = f"board_{board_id}_{int(__import__('time').time())}{ext}"
    path = os.path.join(UPLOAD_DIR, filename)
    content = await file.read()
    with open(path, "wb") as f:
        f.write(content)
    if board.cover_image_url:
        old = os.path.join(UPLOAD_DIR, os.path.basename(board.cover_image_url))
        if os.path.exists(old):
            os.remove(old)
    board.cover_image_url = f"/uploads/{filename}"
    db.commit()
    db.refresh(board)
    return board


@app.delete("/api/boards/{board_id}/cover", status_code=204)
async def remove_board_cover(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user, db)
    if board.cover_image_url:
        old = os.path.join(UPLOAD_DIR, os.path.basename(board.cover_image_url))
        if os.path.exists(old):
            os.remove(old)
    board.cover_image_url = None
    db.commit()


# ── Board Members ─────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def list_board_members(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


@app.post("/api/boards/{board_id}/members", response_model=schemas.BoardMemberOut, status_code=201)
async def add_board_member(board_id: int, body: schemas.BoardMemberAdd, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(board_id, {"type": "member_added", "user_id": body.user_id})
    return member


@app.put("/api/boards/{board_id}/members/{user_id}", response_model=schemas.BoardMemberOut)
async def update_board_member(board_id: int, user_id: int, body: schemas.BoardMemberUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member:
        raise HTTPException(404, "Member not found")
    old_role, member.role = member.role, body.role
    target = db.query(models.User).filter(models.User.id == user_id).first()
    _log(db, board_id, current_user, "member.role_changed", "member", user_id, target.full_name if target else "", f"{old_role} → {body.role}")
    db.commit()
    db.refresh(member)
    await manager.broadcast(board_id, {"type": "member_updated", "user_id": user_id, "role": body.role})
    return member


@app.delete("/api/boards/{board_id}/members/{user_id}", status_code=204)
async def remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_members", db)
    if user_id == board.owner_id:
        raise HTTPException(400, "Cannot remove the board owner")
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member:
        raise HTTPException(404, "Member not found")
    target = db.query(models.User).filter(models.User.id == user_id).first()
    _log(db, board_id, current_user, "member.removed", "member", user_id, target.full_name if target else "")
    db.delete(member)
    db.commit()
    await manager.broadcast(board_id, {"type": "member_removed", "user_id": user_id})


# ── Board Permissions ─────────────────────────────────────────────────────────
_PERM_DEFAULTS = {
    "admin":  dict(can_add_list=True,  can_delete_list=True,  can_add_card=True,  can_delete_card=True,  can_edit_card=True,  can_assign_members=True,  can_manage_labels=True,  can_manage_members=True),
    "member": dict(can_add_list=False, can_delete_list=False, can_add_card=True,  can_delete_card=False, can_edit_card=True,  can_assign_members=False, can_manage_labels=False, can_manage_members=False),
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
async def update_board_permissions(board_id: int, role: str, body: schemas.BoardPermissionUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(board_id, {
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
    _assert_board_admin(board_id, current_user, db)
    _assert_room_for_collaborator(board, db)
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
    _assert_board_admin(board_id, current_user, db)
    invite = db.query(models.BoardInvite).filter(
        models.BoardInvite.id == invite_id,
        models.BoardInvite.board_id == board_id,
    ).first()
    if not invite:
        raise HTTPException(404, "Invite not found")
    invite.is_active = False
    _log(db, board_id, current_user, "invite.revoked", "invite", invite_id)
    db.commit()


@app.get("/api/boards/{board_id}/collaborator-quota", response_model=schemas.CollaboratorQuota)
def get_collaborator_quota(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return {"used": _collaborator_count(board, db), "limit": _collaborator_limit(board)}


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
async def create_label(board_id: int, label_in: schemas.LabelCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_manage_labels", db)
    label = models.Label(**label_in.model_dump(), board_id=board_id)
    db.add(label)
    db.commit()
    db.refresh(label)
    await manager.broadcast(board_id, {"type": "label_created", "data": schemas.LabelOut.model_validate(label).model_dump(mode="json")})
    return label


@app.put("/api/labels/{label_id}", response_model=schemas.LabelOut)
async def update_label(label_id: int, label_in: schemas.LabelUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    _check_perm(label.board_id, current_user, "can_manage_labels", db)
    for k, v in label_in.model_dump(exclude_none=True).items():
        setattr(label, k, v)
    db.commit()
    db.refresh(label)
    await manager.broadcast(label.board_id, {"type": "label_updated", "data": schemas.LabelOut.model_validate(label).model_dump(mode="json")})
    return label


@app.delete("/api/labels/{label_id}", status_code=204)
async def delete_label(label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    board_id = label.board_id
    _check_perm(board_id, current_user, "can_manage_labels", db)
    db.delete(label)
    db.commit()
    await manager.broadcast(board_id, {"type": "label_deleted", "label_id": label_id})


# ── Card-label toggle ─────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/labels/{label_id}", status_code=204)
async def add_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label not in card.labels:
        card.labels.append(label)
        board_id = card.list.board_id
        _log(db, board_id, current_user, "card.label_added", "card", card.id, card.title, label.name or label.color, card_id=card.id)
        db.commit()
        db.refresh(card)
        await _broadcast_card(board_id, card)


@app.delete("/api/cards/{card_id}/labels/{label_id}", status_code=204)
async def remove_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label in card.labels:
        card.labels.remove(label)
        board_id = card.list.board_id
        _log(db, board_id, current_user, "card.label_removed", "card", card.id, card.title, label.name or label.color, card_id=card.id)
        db.commit()
        db.refresh(card)
        await _broadcast_card(board_id, card)


# ── Card-member toggle ────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/members/{user_id}", status_code=204)
async def add_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_assign_members", db)
    if user not in card.members:
        card.members.append(user)
        _log(db, board_id, current_user, "card.member_added", "card", card.id, card.title, user.full_name, card_id=card.id)
        _notify(db, [user.id], current_user, "assigned",
                f'{current_user.full_name} assigned you to "{card.title}"', board_id, card.id)
        db.commit()
        db.refresh(card)
        await _broadcast_card(board_id, card)


@app.delete("/api/cards/{card_id}/members/{user_id}", status_code=204)
async def remove_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
        await _broadcast_card(board_id, card)


# ── Lists ─────────────────────────────────────────────────────────────────────
def _list_out(lst: models.List) -> schemas.ListOut:
    out = schemas.ListOut.model_validate(lst)
    out.cards = [c for c in out.cards if not c.is_archived]
    return out


@app.post("/api/boards/{board_id}/lists", response_model=schemas.ListOut)
async def create_list(board_id: int, list_in: schemas.ListCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_add_list", db)
    max_pos = db.query(models.List).filter(models.List.board_id == board_id).count()
    lst = models.List(**list_in.model_dump(), board_id=board_id, position=max_pos)
    db.add(lst)
    db.flush()
    _log(db, board_id, current_user, "list.created", "list", lst.id, lst.title)
    db.commit()
    db.refresh(lst)
    await manager.broadcast(board_id, {"type": "list_created", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return lst


@app.put("/api/lists/{list_id}", response_model=schemas.ListOut)
async def update_list(list_id: int, list_in: schemas.ListUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    old_title = lst.title
    for k, v in list_in.model_dump(exclude_none=True).items():
        setattr(lst, k, v)
    if lst.title != old_title:
        _log(db, board_id, current_user, "list.renamed", "list", lst.id, lst.title, f'"{old_title}" → "{lst.title}"')
    db.commit()
    db.refresh(lst)
    await manager.broadcast(board_id, {"type": "list_updated", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return _list_out(lst)


@app.delete("/api/lists/{list_id}", status_code=204)
async def delete_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _check_perm(board_id, current_user, "can_delete_list", db)
    _log(db, board_id, current_user, "list.deleted", "list", lst.id, lst.title, f"{len(lst.cards)} cards removed")
    db.delete(lst)
    db.commit()
    await manager.broadcast(board_id, {"type": "list_deleted", "list_id": list_id})


@app.post("/api/lists/{list_id}/archive", status_code=204)
async def archive_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_delete_list", db)
    lst.is_archived, lst.archived_at = True, datetime.now(timezone.utc)
    _log(db, lst.board_id, current_user, "list.archived", "list", lst.id, lst.title)
    db.commit()
    await manager.broadcast(lst.board_id, {"type": "list_deleted", "list_id": list_id})


@app.post("/api/lists/{list_id}/restore", response_model=schemas.ListOut)
async def restore_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(lst.board_id, {"type": "list_created", "data": out.model_dump(mode="json")})
    return out


@app.patch("/api/boards/{board_id}/lists/reorder", status_code=204)
async def reorder_lists(board_id: int, body: schemas.ReorderLists, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _assert_board_member(board_id, current_user.id, db)
    existing = {l.id: l for l in db.query(models.List).filter(models.List.board_id == board_id).all()}
    moved = [existing[i] for pos, i in enumerate(body.list_ids) if i in existing and existing[i].position != pos]
    for pos, list_id in enumerate(body.list_ids):
        if list_id in existing:
            existing[list_id].position = pos
    if moved:
        _log(db, board_id, current_user, "list.reordered", "list", moved[0].id, moved[0].title, "lists were rearranged")
    db.commit()
    await manager.broadcast(board_id, {"type": "lists_reordered", "board_id": board_id, "list_ids": body.list_ids})


# ── Cards ─────────────────────────────────────────────────────────────────────
@app.post("/api/lists/{list_id}/cards", response_model=schemas.CardOut)
async def create_card(list_id: int, card_in: schemas.CardCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_add_card", db)
    max_pos = db.query(models.Card).filter(models.Card.list_id == list_id, models.Card.is_archived.is_(False)).count()
    card = models.Card(**card_in.model_dump(), list_id=list_id, position=max_pos)
    db.add(card)
    db.flush()
    _log(db, lst.board_id, current_user, "card.created", "card", card.id, card.title, f"in {lst.title}", card_id=card.id)
    db.commit()
    db.refresh(card)
    await _broadcast_card(lst.board_id, card, "card_created")
    return card


@app.get("/api/cards/{card_id}", response_model=schemas.CardOut)
def get_card(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return _card_or_404(card_id, db)


def _fmt_dt(d) -> str:
    return d.strftime("%b %d, %Y %H:%M") if d else "none"


def _naive(d):
    return d.replace(tzinfo=None) if d is not None else None


@app.put("/api/cards/{card_id}", response_model=schemas.CardOut)
async def update_card(card_id: int, card_in: schemas.CardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    db.commit()
    db.refresh(card)
    await _broadcast_card(board_id, card)
    return card


@app.delete("/api/cards/{card_id}", status_code=204)
async def delete_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_delete_card", db)
    _log(db, board_id, current_user, "card.deleted", "card", card.id, card.title, f"from {card.list.title}", card_id=card.id)
    db.delete(card)
    db.commit()
    await manager.broadcast(board_id, {"type": "card_deleted", "card_id": card_id})


@app.post("/api/cards/{card_id}/archive", response_model=schemas.CardOut)
async def archive_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)
    card.is_archived, card.archived_at = True, datetime.now(timezone.utc)
    _log(db, board_id, current_user, "card.archived", "card", card.id, card.title, f"from {card.list.title}", card_id=card.id)
    db.commit()
    db.refresh(card)
    await manager.broadcast(board_id, {"type": "card_deleted", "card_id": card_id})
    return card


@app.post("/api/cards/{card_id}/restore", response_model=schemas.CardOut)
async def restore_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
    _check_perm(board_id, current_user, "can_edit_card", db)
    card.is_archived, card.archived_at = False, None
    card.position = db.query(models.Card).filter(models.Card.list_id == card.list_id, models.Card.is_archived.is_(False)).count()
    _log(db, board_id, current_user, "card.restored", "card", card.id, card.title, f"to {card.list.title}", card_id=card.id)
    db.commit()
    db.refresh(card)
    if not card.list.is_archived:
        await _broadcast_card(board_id, card, "card_created")
    return card


@app.patch("/api/lists/{list_id}/cards/reorder", status_code=204)
async def reorder_cards(list_id: int, body: schemas.ReorderCards, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _assert_board_member(board_id, current_user.id, db)
    cards = {c.id: c for c in db.query(models.Card).filter(models.Card.id.in_(body.card_ids)).all()}
    for pos, card_id in enumerate(body.card_ids):
        c = cards.get(card_id)
        if not c:
            continue
        if c.list_id != list_id:
            old = db.query(models.List).filter(models.List.id == c.list_id).first()
            _log(db, board_id, current_user, "card.moved", "card", c.id, c.title,
                 f"{old.title if old else '?'} → {lst.title}", card_id=c.id)
        c.position = pos
        c.list_id = list_id
    db.commit()
    await manager.broadcast(board_id, {"type": "cards_reordered", "list_id": list_id, "card_ids": body.card_ids})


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
async def create_priority(board_id: int, body: schemas.PriorityCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(board_id, {"type": "priority_created", "data": schemas.PriorityOut.model_validate(pr).model_dump(mode="json")})
    return pr


@app.put("/api/priorities/{priority_id}", response_model=schemas.PriorityOut)
async def update_priority(priority_id: int, body: schemas.PriorityUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(pr.board_id, {"type": "priority_updated", "data": schemas.PriorityOut.model_validate(pr).model_dump(mode="json")})
    return pr


@app.delete("/api/priorities/{priority_id}", status_code=204)
async def delete_priority(priority_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    pr = db.query(models.Priority).filter(models.Priority.id == priority_id).first()
    if not pr:
        raise HTTPException(404)
    board_id = pr.board_id
    _check_perm(board_id, current_user, "can_manage_labels", db)
    in_use = db.query(models.Card).filter(models.Card.priority_id == priority_id).update({"priority_id": None})
    _log(db, board_id, current_user, "priority.deleted", "priority", pr.id, pr.name, f"removed from {in_use} card(s)")
    db.delete(pr)
    db.commit()
    await manager.broadcast(board_id, {"type": "priority_deleted", "priority_id": priority_id})


# ── Checklists ────────────────────────────────────────────────────────────────
async def _checklist_response(db: Session, card: models.Card):
    card_id = card.id
    board_id = card.list.board_id
    db.commit()
    db.expire_all()
    card = _card_or_404(card_id, db)
    await _broadcast_card(board_id, card)
    return card


@app.post("/api/cards/{card_id}/checklists", response_model=schemas.CardOut)
async def create_checklist(card_id: int, body: schemas.ChecklistCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    title = (body.title or "Checklist").strip()[:100] or "Checklist"
    db.add(models.Checklist(card_id=card_id, title=title, position=len(card.checklists)))
    _log(db, card.list.board_id, current_user, "checklist.added", "card", card.id, card.title, title, card_id=card.id)
    return await _checklist_response(db, card)


@app.put("/api/checklists/{checklist_id}", response_model=schemas.CardOut)
async def rename_checklist(checklist_id: int, body: schemas.ChecklistUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    cl = db.query(models.Checklist).filter(models.Checklist.id == checklist_id).first()
    if not cl:
        raise HTTPException(404)
    card = cl.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    cl.title = body.title.strip()[:100] or cl.title
    return await _checklist_response(db, card)


@app.delete("/api/checklists/{checklist_id}", response_model=schemas.CardOut)
async def delete_checklist(checklist_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    cl = db.query(models.Checklist).filter(models.Checklist.id == checklist_id).first()
    if not cl:
        raise HTTPException(404)
    card = cl.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    _log(db, card.list.board_id, current_user, "checklist.removed", "card", card.id, card.title, cl.title, card_id=card.id)
    db.delete(cl)
    return await _checklist_response(db, card)


@app.post("/api/checklists/{checklist_id}/items", response_model=schemas.CardOut)
async def add_checklist_item(checklist_id: int, body: schemas.ChecklistItemCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    return await _checklist_response(db, card)


@app.put("/api/checklist-items/{item_id}", response_model=schemas.CardOut)
async def update_checklist_item(item_id: int, body: schemas.ChecklistItemUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    return await _checklist_response(db, card)


@app.delete("/api/checklist-items/{item_id}", response_model=schemas.CardOut)
async def delete_checklist_item(item_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    item = db.query(models.ChecklistItem).filter(models.ChecklistItem.id == item_id).first()
    if not item:
        raise HTTPException(404)
    card = item.checklist.card
    _check_perm(card.list.board_id, current_user, "can_edit_card", db)
    db.delete(item)
    return await _checklist_response(db, card)


# ── Comments ──────────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/comments", response_model=List[schemas.CommentOut])
def list_comments(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return db.query(models.Comment).filter(models.Comment.card_id == card_id).order_by(models.Comment.created_at).all()


@app.post("/api/cards/{card_id}/comments", response_model=schemas.CommentOut)
async def create_comment(card_id: int, body: schemas.CommentCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = _card_or_404(card_id, db)
    board_id = card.list.board_id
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
    await manager.broadcast(board_id, {"type": "comment_created", "card_id": card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    await _broadcast_card(board_id, card)
    return comment


@app.put("/api/comments/{comment_id}", response_model=schemas.CommentOut)
async def update_comment(comment_id: int, body: schemas.CommentUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    board_id = comment.card.list.board_id
    comment.content = body.content
    db.commit()
    db.refresh(comment)
    await manager.broadcast(board_id, {"type": "comment_updated", "card_id": comment.card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    return comment


@app.delete("/api/comments/{comment_id}", status_code=204)
async def delete_comment(comment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    await manager.broadcast(board_id, {"type": "comment_deleted", "card_id": card_id, "comment_id": comment_id})
    await _broadcast_card(board_id, card)


# ── Attachments ───────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/attachments", response_model=List[schemas.AttachmentOut])
def list_attachments(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return db.query(models.Attachment).filter(models.Attachment.card_id == card_id).all()


@app.post("/api/cards/{card_id}/attachments", response_model=schemas.AttachmentOut)
async def upload_attachment(
    card_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    card = _card_or_404(card_id, db)
    ext = os.path.splitext(file.filename or "")[1]
    stored_name = f"{uuid.uuid4().hex}{ext}"
    path = os.path.join(UPLOAD_DIR, stored_name)
    contents = await file.read()
    max_mb = int(sysutil.get_settings(db)["max_upload_mb"])
    if len(contents) > max_mb * 1024 * 1024:
        raise HTTPException(413, f"File is too large (limit {max_mb} MB)")
    with open(path, "wb") as f:
        f.write(contents)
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
    await _broadcast_card(card.list.board_id, card)
    return attachment


@app.get("/api/attachments/{attachment_id}/download")
def download_attachment(attachment_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    attachment = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not attachment:
        raise HTTPException(404)
    path = os.path.join(UPLOAD_DIR, attachment.stored_name)
    if not os.path.exists(path):
        raise HTTPException(404, "File not found on disk")
    return FileResponse(path, filename=attachment.filename, media_type=attachment.content_type)


@app.delete("/api/attachments/{attachment_id}", status_code=204)
async def delete_attachment(attachment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    attachment = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not attachment:
        raise HTTPException(404)
    if attachment.uploader_id != current_user.id:
        raise HTTPException(403)
    card = attachment.card
    board_id = card.list.board_id
    path = os.path.join(UPLOAD_DIR, attachment.stored_name)
    if os.path.exists(path):
        os.remove(path)
    _log(db, board_id, current_user, "attachment.removed", "card", card.id, card.title, attachment.filename, card_id=card.id)
    db.delete(attachment)
    db.commit()
    db.refresh(card)
    await _broadcast_card(board_id, card)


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
def _generate_due_notifications(user: models.User, db: Session):
    """One 'due soon' / 'overdue' notification per card + deadline for cards assigned to the user."""
    now = datetime.now(timezone.utc)
    soon = now + timedelta(hours=24)
    cards = (
        db.query(models.Card)
        .join(models.card_members, models.card_members.c.card_id == models.Card.id)
        .filter(models.card_members.c.user_id == user.id, models.Card.is_archived.is_(False),
                models.Card.is_completed.is_(False), models.Card.deadline.isnot(None), models.Card.deadline < soon)
        .all()
    )
    added = False
    for c in cards:
        if c.list.is_archived:
            continue
        overdue = c.deadline < now
        key = f"{'overdue' if overdue else 'due'}:{c.id}:{c.deadline.date().isoformat()}"
        if db.query(models.Notification).filter(models.Notification.user_id == user.id, models.Notification.key == key).first():
            continue
        msg = f'"{c.title}" is overdue' if overdue else f'"{c.title}" is due {c.deadline.strftime("%b %d, %H:%M")}'
        db.add(models.Notification(user_id=user.id, type="overdue" if overdue else "due_soon", message=msg,
                                   board_id=c.list.board_id, card_id=c.id, key=key))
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
    if user.is_admin or user.unlimited_invites:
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
        "created_at": b.created_at, "is_archived": b.is_archived,
    }


def _user_or_404(user_id: int, db: Session) -> models.User:
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(404, "User not found")
    return user


def _remove_file(stored_name: str):
    path = os.path.join(UPLOAD_DIR, stored_name)
    if os.path.exists(path):
        try:
            os.remove(path)
        except OSError:
            pass


def _purge_board_files(board: models.Board):
    for lst in board.lists:
        for card in lst.cards:
            for att in card.attachments:
                _remove_file(att.stored_name)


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
        "unlimited_users": db.query(U).filter(U.unlimited_invites.is_(True)).count(),
        "boards":          len(live),
        "archived_boards": len(boards) - len(live),
        "cards":           db.query(C).count(),
        "completed_cards": db.query(C).filter(C.is_completed.is_(True)).count(),
        "overdue_cards":   db.query(C).filter(C.is_completed.is_(False), C.deadline < datetime.now(timezone.utc)).count(),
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
    min_len = int(sysutil.get_settings(db)["min_password_length"])
    if len(body.password) < min_len:
        raise HTTPException(400, f"Password must be at least {min_len} characters")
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
    valid = {"suspend", "activate", "grant_unlimited", "revoke_unlimited", "sign_out", "set_limit", "clear_limit"}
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
        elif body.action == "grant_unlimited":
            u.unlimited_invites = True
        elif body.action == "revoke_unlimited":
            u.unlimited_invites = False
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
    return [_admin_board_row(b, db) for b in db.query(models.Board).order_by(models.Board.created_at, models.Board.id).all()]


@app.get("/api/admin/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def admin_board_members(board_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_admin_viewer)):
    _get_board_or_404(board_id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


class AdminMemberBody(BaseModel):
    user_id: Optional[int] = None
    role: str = "member"


@app.post("/api/admin/boards/{board_id}/members", response_model=schemas.BoardMemberOut, status_code=201)
async def admin_add_board_member(board_id: int, body: AdminMemberBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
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
    await manager.broadcast(board_id, {"type": "member_added", "user_id": user.id})
    return member


@app.put("/api/admin/boards/{board_id}/members/{user_id}", response_model=schemas.BoardMemberOut)
async def admin_change_member_role(board_id: int, user_id: int, body: AdminMemberBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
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
    await manager.broadcast(board_id, {"type": "member_updated", "user_id": user_id, "role": body.role})
    return member


@app.delete("/api/admin/boards/{board_id}/members/{user_id}", status_code=204)
async def admin_remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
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
    await manager.broadcast(board_id, {"type": "member_removed", "user_id": user_id})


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
async def admin_transfer_board(board_id: int, body: TransferBody, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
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
    await manager.broadcast(board_id, {"type": "member_updated", "user_id": new_owner.id, "role": "owner"})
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
async def admin_delete_attachment(attachment_id: int, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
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
    await _broadcast_card(board_id, card)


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
    announcement: Optional[str] = Field(None, max_length=300)
    announcement_level: Optional[str] = None
    default_priorities: Optional[List[dict]] = None


@app.get("/api/public/settings")
def public_settings(db: Session = Depends(get_db)):
    cfg = sysutil.get_settings(db)
    return {k: cfg[k] for k in ("registration_open", "announcement", "announcement_level", "min_password_length")}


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
    if current_user.is_admin or current_user.unlimited_invites:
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
        user.unlimited_invites = True
        user.collaborator_limit = None
        detail, msg = "unlimited", "Your request was approved: you can now invite unlimited collaborators."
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
                         "unlimited_invites": u.unlimited_invites, "collaborator_limit": u.collaborator_limit if u.collaborator_limit is not None else "",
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
