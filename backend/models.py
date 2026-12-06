from datetime import datetime
from sqlalchemy import Column, BigInteger, String, Text, DateTime, ForeignKey, Boolean, Integer, Table, CheckConstraint
from sqlalchemy.orm import relationship
from database import Base

card_labels = Table(
    'card_labels', Base.metadata,
    Column('card_id',  BigInteger, ForeignKey('cards.id',  ondelete='CASCADE'), primary_key=True),
    Column('label_id', BigInteger, ForeignKey('labels.id', ondelete='CASCADE'), primary_key=True),
)

card_members = Table(
    'card_members', Base.metadata,
    Column('card_id', BigInteger, ForeignKey('cards.id', ondelete='CASCADE'), primary_key=True),
    Column('user_id', BigInteger, ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
)


class User(Base):
    __tablename__ = "users"
    id              = Column(BigInteger, primary_key=True, index=True)
    username        = Column(String(50),  unique=True, index=True, nullable=False)
    email           = Column(String(100), unique=True, index=True, nullable=False)
    full_name       = Column(String(100), nullable=False)
    hashed_password = Column(Text, nullable=False)
    avatar_color    = Column(String(20),  default="#7c3aed")
    is_admin          = Column(Boolean, nullable=False, default=False)
    unlimited_invites = Column(Boolean, nullable=False, default=False)
    is_active         = Column(Boolean, nullable=False, default=True)
    created_at      = Column(DateTime(timezone=True), default=datetime.utcnow)
    boards          = relationship("Board", back_populates="owner")
    board_memberships = relationship("BoardMember", back_populates="user", cascade="all, delete-orphan")


class Board(Base):
    __tablename__ = "boards"
    id          = Column(BigInteger, primary_key=True, index=True)
    title       = Column(String(100), nullable=False)
    description = Column(Text, default="")
    color           = Column(String(20), default="#7c3aed")
    cover_image_url = Column(Text, nullable=True)
    owner_id        = Column(BigInteger, ForeignKey("users.id"), nullable=False)
    created_at  = Column(DateTime(timezone=True), default=datetime.utcnow)
    owner       = relationship("User", back_populates="boards")
    lists       = relationship("List",  back_populates="board", order_by="List.position",  cascade="all, delete-orphan")
    labels      = relationship("Label", back_populates="board", cascade="all, delete-orphan")
    members     = relationship("BoardMember", back_populates="board", cascade="all, delete-orphan")
    invites     = relationship("BoardInvite", back_populates="board", cascade="all, delete-orphan")
    permissions = relationship("BoardPermission", back_populates="board", cascade="all, delete-orphan")


class BoardMember(Base):
    """Tracks which users belong to which boards and their role.
    3NF: role and joined_at depend only on the composite PK (board_id, user_id).
    """
    __tablename__ = "board_members"
    __table_args__ = (
        CheckConstraint("role IN ('owner', 'admin', 'member')", name="board_members_role_check"),
    )
    board_id  = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), primary_key=True)
    user_id   = Column(BigInteger, ForeignKey("users.id",  ondelete="CASCADE"), primary_key=True)
    role      = Column(String(20), nullable=False, default="member")
    joined_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    board     = relationship("Board", back_populates="members")
    user      = relationship("User",  back_populates="board_memberships")


class BoardInvite(Base):
    """Invite link tokens for a board.
    3NF: all non-key attributes depend only on id.
    token is a candidate key but introduces no transitive deps.
    """
    __tablename__ = "board_invites"
    id         = Column(BigInteger, primary_key=True, index=True)
    board_id   = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=False)
    created_by = Column(BigInteger, ForeignKey("users.id",  ondelete="CASCADE"), nullable=False)
    token      = Column(Text, unique=True, nullable=False, index=True)
    max_uses   = Column(Integer, nullable=True)
    uses_count = Column(Integer, nullable=False, default=0)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    is_active  = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    board      = relationship("Board", back_populates="invites")
    creator    = relationship("User", foreign_keys=[created_by])


class List(Base):
    __tablename__ = "lists"
    id         = Column(BigInteger, primary_key=True, index=True)
    title      = Column(String(100), nullable=False)
    position   = Column(Integer, default=0)
    board_id   = Column(BigInteger, ForeignKey("boards.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    board      = relationship("Board", back_populates="lists")
    cards      = relationship("Card", back_populates="list", order_by="Card.position", cascade="all, delete-orphan")


class Card(Base):
    __tablename__ = "cards"
    id           = Column(BigInteger, primary_key=True, index=True)
    title        = Column(String(200), nullable=False)
    description  = Column(Text, default="")
    deadline     = Column(DateTime(timezone=True), nullable=True)
    is_completed = Column(Boolean, default=False)
    position     = Column(Integer, default=0)
    list_id      = Column(BigInteger, ForeignKey("lists.id"), nullable=False)
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at   = Column(DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow)
    list        = relationship("List", back_populates="cards")
    labels      = relationship("Label",  secondary=card_labels, back_populates="cards",   lazy="selectin")
    members     = relationship("User",   secondary=card_members,                           lazy="selectin")
    comments    = relationship("Comment",    back_populates="card", order_by="Comment.created_at",    cascade="all, delete-orphan")
    attachments = relationship("Attachment", back_populates="card", order_by="Attachment.created_at", cascade="all, delete-orphan")


class Label(Base):
    __tablename__ = "labels"
    id       = Column(BigInteger, primary_key=True, index=True)
    name     = Column(String(50), default="")
    color    = Column(String(20), nullable=False)
    board_id = Column(BigInteger, ForeignKey("boards.id"), nullable=False)
    board    = relationship("Board", back_populates="labels")
    cards    = relationship("Card",  secondary=card_labels, back_populates="labels")


class Comment(Base):
    __tablename__ = "comments"
    id         = Column(BigInteger, primary_key=True, index=True)
    content    = Column(Text, nullable=False)
    card_id    = Column(BigInteger, ForeignKey("cards.id"), nullable=False)
    author_id  = Column(BigInteger, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at = Column(DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow)
    card       = relationship("Card", back_populates="comments")
    author     = relationship("User")


class BoardPermission(Base):
    __tablename__ = "board_permissions"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'member')", name="board_permissions_role_check"),
    )
    id               = Column(BigInteger, primary_key=True, index=True)
    board_id         = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=False)
    role             = Column(String(20), nullable=False)
    can_add_list     = Column(Boolean, default=True, nullable=False)
    can_delete_list  = Column(Boolean, default=False, nullable=False)
    can_add_card     = Column(Boolean, default=True, nullable=False)
    can_delete_card  = Column(Boolean, default=False, nullable=False)
    can_edit_card       = Column(Boolean, default=True,  nullable=False)
    can_assign_members  = Column(Boolean, default=False, nullable=False)
    can_manage_labels   = Column(Boolean, default=False, nullable=False)
    can_manage_members  = Column(Boolean, default=False, nullable=False)
    board = relationship("Board", back_populates="permissions")


class Attachment(Base):
    __tablename__ = "attachments"
    id           = Column(BigInteger, primary_key=True, index=True)
    filename     = Column(String(255), nullable=False)
    stored_name  = Column(String(255), nullable=False)
    file_size    = Column(BigInteger, nullable=False)
    content_type = Column(String(100), nullable=False)
    card_id      = Column(BigInteger, ForeignKey("cards.id"), nullable=False)
    uploader_id  = Column(BigInteger, ForeignKey("users.id"), nullable=False)
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    card         = relationship("Card", back_populates="attachments")
    uploader     = relationship("User")
