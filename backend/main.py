from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from typing import List
import os, uuid, secrets

import models, schemas, auth
from database import engine, get_db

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
def update_board(board_id: int, board_in: schemas.BoardUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    if board.owner_id != current_user.id:
        raise HTTPException(403)
    for k, v in board_in.model_dump(exclude_none=True).items():
        setattr(board, k, v)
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


# ── Board Members ─────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/members", response_model=List[schemas.BoardMemberOut])
def list_board_members(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()


@app.post("/api/boards/{board_id}/members", response_model=schemas.BoardMemberOut, status_code=201)
def add_board_member(board_id: int, body: schemas.BoardMemberAdd, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
    if not db.query(models.User).filter(models.User.id == body.user_id).first():
        raise HTTPException(404, "User not found")
    existing = db.query(models.BoardMember).filter(
        models.BoardMember.board_id == board_id,
        models.BoardMember.user_id == body.user_id,
    ).first()
    if existing:
        raise HTTPException(409, "User is already a member")
    member = models.BoardMember(board_id=board_id, user_id=body.user_id, role=body.role)
    db.add(member)
    db.commit()
    db.refresh(member)
    return member


@app.put("/api/boards/{board_id}/members/{user_id}", response_model=schemas.BoardMemberOut)
def update_board_member(board_id: int, user_id: int, body: schemas.BoardMemberUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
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
    return member


@app.delete("/api/boards/{board_id}/members/{user_id}", status_code=204)
def remove_board_member(board_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    board = _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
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


# ── Board Invites ─────────────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/invites", response_model=List[schemas.BoardInviteOut])
def list_invites(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.BoardInvite).filter(models.BoardInvite.board_id == board_id).all()


@app.post("/api/boards/{board_id}/invites", response_model=schemas.BoardInviteOut, status_code=201)
def create_invite(board_id: int, body: schemas.BoardInviteCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_admin(board_id, current_user, db)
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


# ── Public invite endpoints (no auth required for info) ───────────────────────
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

    member = models.BoardMember(board_id=invite.board_id, user_id=current_user.id, role="member")
    db.add(member)
    invite.uses_count += 1
    db.commit()
    db.refresh(member)
    return member


# ── Labels (board-scoped) ──────────────────────────────────────────────────────
@app.get("/api/boards/{board_id}/labels", response_model=List[schemas.LabelOut])
def list_labels(board_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    return db.query(models.Label).filter(models.Label.board_id == board_id).all()


@app.post("/api/boards/{board_id}/labels", response_model=schemas.LabelOut)
def create_label(board_id: int, label_in: schemas.LabelCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    label = models.Label(**label_in.model_dump(), board_id=board_id)
    db.add(label)
    db.commit()
    db.refresh(label)
    return label


@app.put("/api/labels/{label_id}", response_model=schemas.LabelOut)
def update_label(label_id: int, label_in: schemas.LabelUpdate, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    for k, v in label_in.model_dump(exclude_none=True).items():
        setattr(label, k, v)
    db.commit()
    db.refresh(label)
    return label


@app.delete("/api/labels/{label_id}", status_code=204)
def delete_label(label_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not label:
        raise HTTPException(404)
    db.delete(label)
    db.commit()


# ── Card-label toggle ─────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/labels/{label_id}", status_code=204)
def add_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label not in card.labels:
        card.labels.append(label)
        db.commit()


@app.delete("/api/cards/{card_id}/labels/{label_id}", status_code=204)
def remove_card_label(card_id: int, label_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    label = db.query(models.Label).filter(models.Label.id == label_id).first()
    if not card or not label:
        raise HTTPException(404)
    if label in card.labels:
        card.labels.remove(label)
        db.commit()


# ── Card-member toggle ────────────────────────────────────────────────────────
@app.post("/api/cards/{card_id}/members/{user_id}", status_code=204)
def add_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    if user not in card.members:
        card.members.append(user)
        db.commit()


@app.delete("/api/cards/{card_id}/members/{user_id}", status_code=204)
def remove_card_member(card_id: int, user_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not card or not user:
        raise HTTPException(404)
    if user in card.members:
        card.members.remove(user)
        db.commit()


# ── Lists ─────────────────────────────────────────────────────────────────────
@app.post("/api/boards/{board_id}/lists", response_model=schemas.ListOut)
def create_list(board_id: int, list_in: schemas.ListCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    _get_board_or_404(board_id, db)
    _assert_board_member(board_id, current_user.id, db)
    max_pos = db.query(models.List).filter(models.List.board_id == board_id).count()
    lst = models.List(**list_in.model_dump(), board_id=board_id, position=max_pos)
    db.add(lst)
    db.commit()
    db.refresh(lst)
    return lst


@app.put("/api/lists/{list_id}", response_model=schemas.ListOut)
def update_list(list_id: int, list_in: schemas.ListUpdate, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    for k, v in list_in.model_dump(exclude_none=True).items():
        setattr(lst, k, v)
    db.commit()
    db.refresh(lst)
    return lst


@app.delete("/api/lists/{list_id}", status_code=204)
def delete_list(list_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    db.delete(lst)
    db.commit()


@app.patch("/api/boards/{board_id}/lists/reorder", status_code=204)
def reorder_lists(board_id: int, body: schemas.ReorderLists, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    for pos, list_id in enumerate(body.list_ids):
        db.query(models.List).filter(models.List.id == list_id, models.List.board_id == board_id).update({"position": pos})
    db.commit()


# ── Cards ─────────────────────────────────────────────────────────────────────
@app.post("/api/lists/{list_id}/cards", response_model=schemas.CardOut)
def create_card(list_id: int, card_in: schemas.CardCreate, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    lst = db.query(models.List).filter(models.List.id == list_id).first()
    if not lst:
        raise HTTPException(404)
    max_pos = db.query(models.Card).filter(models.Card.list_id == list_id).count()
    card = models.Card(**card_in.model_dump(), list_id=list_id, position=max_pos)
    db.add(card)
    db.commit()
    db.refresh(card)
    return card


@app.get("/api/cards/{card_id}", response_model=schemas.CardOut)
def get_card(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    return card


@app.put("/api/cards/{card_id}", response_model=schemas.CardOut)
def update_card(card_id: int, card_in: schemas.CardUpdate, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    for k, v in card_in.model_dump(exclude_none=True).items():
        setattr(card, k, v)
    db.commit()
    db.refresh(card)
    return card


@app.delete("/api/cards/{card_id}", status_code=204)
def delete_card(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    db.delete(card)
    db.commit()


@app.patch("/api/lists/{list_id}/cards/reorder", status_code=204)
def reorder_cards(list_id: int, body: schemas.ReorderCards, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    for pos, card_id in enumerate(body.card_ids):
        db.query(models.Card).filter(models.Card.id == card_id).update({"position": pos, "list_id": list_id})
    db.commit()


# ── Comments ──────────────────────────────────────────────────────────────────
@app.get("/api/cards/{card_id}/comments", response_model=List[schemas.CommentOut])
def list_comments(card_id: int, db: Session = Depends(get_db), _: models.User = Depends(auth.get_current_user)):
    return db.query(models.Comment).filter(models.Comment.card_id == card_id).order_by(models.Comment.created_at).all()


@app.post("/api/cards/{card_id}/comments", response_model=schemas.CommentOut)
def create_comment(card_id: int, body: schemas.CommentCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    card = db.query(models.Card).filter(models.Card.id == card_id).first()
    if not card:
        raise HTTPException(404)
    comment = models.Comment(content=body.content, card_id=card_id, author_id=current_user.id)
    db.add(comment)
    db.commit()
    db.refresh(comment)
    return comment


@app.put("/api/comments/{comment_id}", response_model=schemas.CommentOut)
def update_comment(comment_id: int, body: schemas.CommentUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    comment.content = body.content
    db.commit()
    db.refresh(comment)
    return comment


@app.delete("/api/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    comment = db.query(models.Comment).filter(models.Comment.id == comment_id).first()
    if not comment:
        raise HTTPException(404)
    if comment.author_id != current_user.id:
        raise HTTPException(403)
    db.delete(comment)
    db.commit()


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
