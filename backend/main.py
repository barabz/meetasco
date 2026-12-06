from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File, WebSocket, WebSocketDisconnect, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from typing import List, Optional
from jose import JWTError, jwt
import os, uuid, secrets, re
from datetime import datetime, timedelta, timezone

import models, schemas, auth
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


def _assert_board_member(board_id: int, user_id: int, db: Session):
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user_id,
    ).first()
    if not member:
        raise HTTPException(403, "Not a member of this board")


def _assert_board_admin(board_id: int, user: models.User, db: Session):
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user.id,
    ).first()
    if not member or member.role not in ("owner", "admin"):
        raise HTTPException(403, "Admin or owner access required")


FREE_COLLABORATOR_LIMIT = 2


def _collaborator_limit(board: models.Board) -> Optional[int]:
    """Cap follows the board owner: admins and users granted unlimited invites have none."""
    owner = board.owner
    if owner.is_admin or owner.unlimited_invites:
        return None
    return FREE_COLLABORATOR_LIMIT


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
            f"This board has reached its limit of {FREE_COLLABORATOR_LIMIT} collaborators. "
            "Ask a system admin for unlimited invites.",
        )


def _check_perm(board_id: int, user: models.User, field: str, db: Session):
    """Raise 403 if a 'member'-role user lacks the specified permission."""
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == user.id,
    ).first()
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
        for i, (name, color) in enumerate(DEFAULT_PRIORITIES):
            db.add(models.Priority(board_id=board.id, name=name, color=color, position=i))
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
    except (JWTError, TypeError, ValueError):
        await websocket.close(code=4001)
        return

    db = next(get_db())
    try:
        member = db.query(models.BoardMember).filter(
            models.BoardMember.board_id == board_id,
            models.BoardMember.user_id == user_id,
        ).first()
        if not member:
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
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    token = auth.create_access_token({"sub": str(user.id)})
    return {"access_token": token, "token_type": "bearer", "user": user}


@app.post("/api/auth/login", response_model=schemas.Token)
def login(creds: schemas.UserLogin, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.username == creds.username).first()
    if not user or not auth.verify_password(creds.password, user.hashed_password):
        raise HTTPException(401, "Invalid credentials")
    if not user.is_active:
        raise HTTPException(403, "This account has been suspended. Contact a system admin.")
    token = auth.create_access_token({"sub": str(user.id)})
    return {"access_token": token, "token_type": "bearer", "user": user}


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
@app.get("/api/admin/stats", response_model=schemas.AdminStats)
def admin_stats(db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    from datetime import datetime, timezone
    U, C = models.User, models.Card
    boards = db.query(models.Board).all()
    return {
        "users":           db.query(U).count(),
        "active_users":    db.query(U).filter(U.is_active.is_(True)).count(),
        "suspended_users": db.query(U).filter(U.is_active.is_(False)).count(),
        "admins":          db.query(U).filter(U.is_admin.is_(True)).count(),
        "unlimited_users": db.query(U).filter(U.unlimited_invites.is_(True)).count(),
        "boards":          len(boards),
        "cards":           db.query(C).count(),
        "completed_cards": db.query(C).filter(C.is_completed.is_(True)).count(),
        "overdue_cards":   db.query(C).filter(C.is_completed.is_(False), C.deadline < datetime.now(timezone.utc)).count(),
        "active_invites":  db.query(models.BoardInvite).filter(models.BoardInvite.is_active.is_(True)).count(),
        "boards_at_limit": sum(1 for b in boards if _board_is_full(b, db)),
    }


def _admin_user_out(user: models.User, db: Session) -> dict:
    owned = db.query(models.Board).filter(models.Board.owner_id == user.id).count()
    joined = db.query(models.BoardMember).filter(
        models.BoardMember.user_id == user.id, models.BoardMember.role != "owner"
    ).count()
    data = schemas.UserOut.model_validate(user).model_dump()
    return {**data, "owned_boards": owned, "joined_boards": joined}


@app.get("/api/admin/users", response_model=List[schemas.AdminUserOut])
def admin_list_users(db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    users = db.query(models.User).order_by(models.User.created_at).all()
    return [_admin_user_out(u, db) for u in users]


@app.patch("/api/admin/users/{user_id}", response_model=schemas.AdminUserOut)
def admin_update_user(user_id: int, body: schemas.AdminUserUpdate, db: Session = Depends(get_db), admin: models.User = Depends(auth.get_current_admin)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(404, "User not found")
    changes = body.model_dump(exclude_none=True)
    if user.id == admin.id and (changes.get("is_admin") is False or changes.get("is_active") is False):
        raise HTTPException(400, "You can't remove your own admin access or suspend yourself")
    for k, v in changes.items():
        setattr(user, k, v)
    db.commit()
    db.refresh(user)
    return _admin_user_out(user, db)


@app.post("/api/admin/users/{user_id}/reset-password", status_code=204)
def admin_reset_password(user_id: int, body: schemas.AdminPasswordReset, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(404, "User not found")
    if len(body.password) < 6:
        raise HTTPException(400, "Password must be at least 6 characters")
    user.hashed_password = auth.hash_password(body.password)
    db.commit()


@app.get("/api/admin/boards", response_model=List[schemas.AdminBoardOut])
def admin_list_boards(db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    result = []
    for b in db.query(models.Board).order_by(models.Board.created_at).all():
        result.append({
            "id": b.id,
            "title": b.title,
            "color": b.color,
            "owner": b.owner,
            "collaborators": _collaborator_count(b, db),
            "collaborator_limit": _collaborator_limit(b),
            "lists": len(b.lists),
            "cards": sum(len(l.cards) for l in b.lists),
            "created_at": b.created_at,
        })
    return result


@app.get("/api/admin/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def admin_board_members(board_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    _get_board_or_404(board_id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


@app.delete("/api/admin/boards/{board_id}/members/{user_id}", status_code=204)
async def admin_remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    if user_id == board.owner_id:
        raise HTTPException(400, "Cannot remove the board owner")
    member = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id, models.BoardMember.user_id == user_id
    ).first()
    if not member:
        raise HTTPException(404, "Member not found")
    db.delete(member)
    db.commit()
    await manager.broadcast(board_id, {"type": "member_removed", "user_id": user_id})


@app.delete("/api/admin/boards/{board_id}", status_code=204)
def admin_delete_board(board_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_admin)):
    board = _get_board_or_404(board_id, db)
    db.delete(board)
    db.commit()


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
    for i, (name, color) in enumerate(DEFAULT_PRIORITIES):
        db.add(models.Priority(board_id=board.id, name=name, color=color, position=i))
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
