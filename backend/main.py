from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File, WebSocket, WebSocketDisconnect, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from typing import List, Optional
from jose import JWTError, jwt
import os, uuid, secrets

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
        .filter(models.card_members.c.user_id == user_id)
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
    boards = db.query(models.Board).filter(models.Board.id.in_(board_ids)).all()
    result = []
    for board in boards:
        for lst in board.lists:
            for card in lst.cards:
                if card.deadline:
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
def list_boards(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return (
        db.query(models.Board)
        .join(models.BoardMember, models.BoardMember.board_id == models.Board.id)
        .filter(models.BoardMember.user_id == current_user.id)
        .all()
    )


@app.post("/api/boards", response_model=schemas.BoardOut)
def create_board(board_in: schemas.BoardCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = models.Board(**board_in.model_dump(), owner_id=current_user.id)
    db.add(board)
    db.flush()
    membership = models.BoardMember(board_id=board.id, user_id=current_user.id, role="owner")
    db.add(membership)
    db.commit()
    db.refresh(board)
    return board


@app.get("/api/boards/{board_id}", response_model=schemas.BoardOut)
def get_board(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return board


@app.put("/api/boards/{board_id}", response_model=schemas.BoardOut)
async def update_board(board_id: int, board_in: schemas.BoardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403)
    for k, v in board_in.model_dump(exclude_none=True).items():
        setattr(board, k, v)
    db.commit()
    db.refresh(board)
    await manager.broadcast(board_id, {"type": "board_updated", "data": schemas.BoardOut.model_validate(board).model_dump(mode="json")})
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
    member.role = body.role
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
async def add_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label not in card.labels:
        card.labels.append(label)
        db.commit()
        db.refresh(card)
        board_id = db.query(models.List).filter(models.List.id == card.list_id).first().board_id
        await manager.broadcast(board_id, {"type": "card_updated", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


@app.delete("/api/cards/{card_id}/labels/{label_id}", status_code=204)
async def remove_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label in card.labels:
        card.labels.remove(label)
        db.commit()
        db.refresh(card)
        board_id = db.query(models.List).filter(models.List.id == card.list_id).first().board_id
        await manager.broadcast(board_id, {"type": "card_updated", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


# ── Card-member toggle ────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/members/{user_id}", status_code=204)
async def add_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    board_id = db.query(models.List).filter(models.List.id == card.list_id).first().board_id
    _check_perm(board_id, current_user, "can_assign_members", db)
    if user not in card.members:
        card.members.append(user)
        db.commit()
        db.refresh(card)
        await manager.broadcast(board_id, {"type": "card_updated", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


@app.delete("/api/cards/{card_id}/members/{user_id}", status_code=204)
async def remove_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    board_id = db.query(models.List).filter(models.List.id == card.list_id).first().board_id
    _check_perm(board_id, current_user, "can_assign_members", db)
    if user in card.members:
        card.members.remove(user)
        db.commit()
        db.refresh(card)
        await manager.broadcast(board_id, {"type": "card_updated", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})


# ── Lists ─────────────────────────────────────────────────────────────────────
@app.post("/api/boards/{board_id}/lists", response_model=schemas.ListOut)
async def create_list(board_id: int, list_in: schemas.ListCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _check_perm(board_id, current_user, "can_add_list", db)
    max_pos = db.query(models.List).filter(models.List.board_id == board_id).count()
    lst = models.List(**list_in.model_dump(), board_id=board_id, position=max_pos)
    db.add(lst)
    db.commit()
    db.refresh(lst)
    await manager.broadcast(board_id, {"type": "list_created", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return lst


@app.put("/api/lists/{list_id}", response_model=schemas.ListOut)
async def update_list(list_id: int, list_in: schemas.ListUpdate, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    for k, v in list_in.model_dump(exclude_none=True).items():
        setattr(lst, k, v)
    db.commit()
    db.refresh(lst)
    await manager.broadcast(board_id, {"type": "list_updated", "data": schemas.ListOut.model_validate(lst).model_dump(mode="json")})
    return lst


@app.delete("/api/lists/{list_id}", status_code=204)
async def delete_list(list_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    board_id = lst.board_id
    _check_perm(board_id, current_user, "can_delete_list", db)
    db.delete(lst)
    db.commit()
    await manager.broadcast(board_id, {"type": "list_deleted", "list_id": list_id})


@app.patch("/api/boards/{board_id}/lists/reorder", status_code=204)
async def reorder_lists(board_id: int, body: schemas.ReorderLists, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    for pos, list_id in enumerate(body.list_ids):
        db.query(models.List).filter(models.List.id == list_id, models.List.board_id == board_id).update({"position": pos})
    db.commit()
    await manager.broadcast(board_id, {"type": "lists_reordered", "board_id": board_id, "list_ids": body.list_ids})


# ── Cards ─────────────────────────────────────────────────────────────────────
@app.post("/api/lists/{list_id}/cards", response_model=schemas.CardOut)
async def create_card(list_id: int, card_in: schemas.CardCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    _check_perm(lst.board_id, current_user, "can_add_card", db)
    max_pos = db.query(models.Card).filter(models.Card.list_id == list_id).count()
    card = models.Card(**card_in.model_dump(), list_id=list_id, position=max_pos)
    db.add(card)
    db.commit()
    db.refresh(card)
    await manager.broadcast(lst.board_id, {"type": "card_created", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})
    return card


@app.get("/api/cards/{card_id}", response_model=schemas.CardOut)
def get_card(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    return card


@app.put("/api/cards/{card_id}", response_model=schemas.CardOut)
async def update_card(card_id: int, card_in: schemas.CardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    lst = db.query(models.List).filter(models.List.id == card.list_id).first()
    board_id = lst.board_id if lst else None
    if board_id:
        _check_perm(board_id, current_user, "can_edit_card", db)
    for k, v in card_in.model_dump(exclude_none=True).items():
        setattr(card, k, v)
    db.commit()
    db.refresh(card)
    if board_id:
        await manager.broadcast(board_id, {"type": "card_updated", "data": schemas.CardOut.model_validate(card).model_dump(mode="json")})
    return card


@app.delete("/api/cards/{card_id}", status_code=204)
async def delete_card(card_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    lst = db.query(models.List).filter(models.List.id == card.list_id).first()
    board_id = lst.board_id if lst else None
    if board_id:
        _check_perm(board_id, current_user, "can_delete_card", db)
    db.delete(card)
    db.commit()
    if board_id:
        await manager.broadcast(board_id, {"type": "card_deleted", "card_id": card_id})


@app.patch("/api/lists/{list_id}/cards/reorder", status_code=204)
async def reorder_cards(list_id: int, body: schemas.ReorderCards, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    board_id = lst.board_id if lst else None
    for pos, card_id in enumerate(body.card_ids):
        db.query(models.Card).filter(models.Card.id == card_id).update({"position": pos, "list_id": list_id})
    db.commit()
    if board_id:
        await manager.broadcast(board_id, {"type": "cards_reordered", "list_id": list_id, "card_ids": body.card_ids})


# ── Comments ──────────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/comments", response_model=List[schemas.CommentOut])
def list_comments(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return db.query(models.Comment).filter(models.Comment.card_id == card_id).order_by(models.Comment.created_at).all()


@app.post("/api/cards/{card_id}/comments", response_model=schemas.CommentOut)
async def create_comment(card_id: int, body: schemas.CommentCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    lst = db.query(models.List).filter(models.List.id == card.list_id).first()
    board_id = lst.board_id if lst else None
    comment = models.Comment(content=body.content, card_id=card_id, author_id=current_user.id)
    db.add(comment)
    db.commit()
    db.refresh(comment)
    if board_id:
        await manager.broadcast(board_id, {"type": "comment_created", "card_id": card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    return comment


@app.put("/api/comments/{comment_id}", response_model=schemas.CommentOut)
async def update_comment(comment_id: int, body: schemas.CommentUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    card = db.query(models.Card).filter(models.Card.id == comment.card_id).first()
    lst = db.query(models.List).filter(models.List.id == card.list_id).first() if card else None
    board_id = lst.board_id if lst else None
    comment.content = body.content
    db.commit()
    db.refresh(comment)
    if board_id:
        await manager.broadcast(board_id, {"type": "comment_updated", "card_id": comment.card_id, "data": schemas.CommentOut.model_validate(comment).model_dump(mode="json")})
    return comment


@app.delete("/api/comments/{comment_id}", status_code=204)
async def delete_comment(comment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    card_id = comment.card_id
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    lst = db.query(models.List).filter(models.List.id == card.list_id).first() if card else None
    board_id = lst.board_id if lst else None
    db.delete(comment)
    db.commit()
    if board_id:
        await manager.broadcast(board_id, {"type": "comment_deleted", "card_id": card_id, "comment_id": comment_id})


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
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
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
    db.commit()
    db.refresh(attachment)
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
def delete_attachment(attachment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    attachment = db.query(models.Attachment).filter(models.Attachment.id == attachment_id).first()
    if not attachment:
        raise HTTPException(404)
    if attachment.uploader_id != current_user.id:
        raise HTTPException(403)
    path = os.path.join(UPLOAD_DIR, attachment.stored_name)
    if os.path.exists(path):
        os.remove(path)
    db.delete(attachment)
    db.commit()
