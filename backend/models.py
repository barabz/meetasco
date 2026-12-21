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
    is_support        = Column(Boolean, nullable=False, default=False)   # read-only admin console access
    collaborator_limit = Column(Integer, nullable=True)                  # custom cap (None = system default)
    token_version     = Column(Integer, nullable=False, default=0)       # bump to sign the user out everywhere
    last_login_at     = Column(DateTime(timezone=True), nullable=True)
    pro_until         = Column(DateTime(timezone=True), nullable=True)       # paid plan: unlimited collaborators until this time
    google_sub        = Column(String(64), nullable=True, unique=True, index=True)   # linked Google account (Google's user id)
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
    is_archived     = Column(Boolean, nullable=False, default=False)
    archived_at     = Column(DateTime(timezone=True), nullable=True)
    is_demo         = Column(Boolean, nullable=False, default=False)   # template: everyone else gets a private copy
    demo_source_id  = Column(BigInteger, ForeignKey("boards.id", ondelete="SET NULL"), nullable=True, index=True)   # this board is someone's copy of that demo
    created_at  = Column(DateTime(timezone=True), default=datetime.utcnow)
    owner       = relationship("User", back_populates="boards")
    lists       = relationship("List",  back_populates="board", order_by="List.position",  cascade="all, delete-orphan")
    labels      = relationship("Label", back_populates="board", cascade="all, delete-orphan")
    members     = relationship("BoardMember", back_populates="board", cascade="all, delete-orphan")
    invites     = relationship("BoardInvite", back_populates="board", cascade="all, delete-orphan")
    permissions = relationship("BoardPermission", back_populates="board", cascade="all, delete-orphan")
    priorities  = relationship("Priority", back_populates="board", order_by="Priority.position", cascade="all, delete-orphan")

    # shown on the home page to group boards shared with you by their owner
    @property
    def owner_name(self):
        return self.owner.full_name if self.owner else None

    @property
    def owner_color(self):
        return self.owner.avatar_color if self.owner else None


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
    custom_role_id = Column(BigInteger, ForeignKey("board_roles.id", ondelete="SET NULL"), nullable=True)   # owner-defined role
    perm_overrides = Column(Text, nullable=True)   # JSON {"can_add_list": true, ...}: this person's exceptions to their role
    joined_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    board     = relationship("Board", back_populates="members")
    user      = relationship("User",  back_populates="board_memberships")

    @property
    def overrides(self) -> dict:
        import json
        try:
            data = json.loads(self.perm_overrides or "{}")
            return {k: bool(v) for k, v in data.items()} if isinstance(data, dict) else {}
        except ValueError:
            return {}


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
    is_archived = Column(Boolean, nullable=False, default=False)
    archived_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)
    # ── list rules (set in "Manage list") ──
    color           = Column(String(20), nullable=True)
    description     = Column(Text, nullable=True)
    auto_complete   = Column(Boolean, nullable=False, default=False)   # mark cards done on arrival
    reopen_on_leave = Column(Boolean, nullable=False, default=False)   # mark cards not done when they leave
    wip_limit       = Column(Integer, nullable=True)                   # max open cards in the list
    allowed_roles   = Column(Text, nullable=True)                      # JSON: ["admin","member","role:5"]; empty = everyone
    restrict_leave  = Column(Boolean, nullable=False, default=False)   # allowed_roles also needed to move cards out
    auto_assign_ids = Column(Text, nullable=True)                      # JSON user ids added to arriving cards
    notify_ids      = Column(Text, nullable=True)                      # JSON user ids notified when a card arrives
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
    start_date   = Column(DateTime(timezone=True), nullable=True)
    priority_id  = Column(BigInteger, ForeignKey("priorities.id", ondelete="SET NULL"), nullable=True)
    cover_color  = Column(String(20), nullable=True)
    is_archived  = Column(Boolean, nullable=False, default=False)
    archived_at  = Column(DateTime(timezone=True), nullable=True)
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at   = Column(DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow)
    list        = relationship("List", back_populates="cards")
    priority    = relationship("Priority", lazy="joined")
    checklists  = relationship("Checklist", back_populates="card", order_by="Checklist.position", cascade="all, delete-orphan", lazy="selectin")
    labels      = relationship("Label",  secondary=card_labels, back_populates="cards",   lazy="selectin")
    members     = relationship("User",   secondary=card_members,                           lazy="selectin")
    comments    = relationship("Comment",    back_populates="card", order_by="Comment.created_at",    cascade="all, delete-orphan", lazy="selectin")
    attachments = relationship("Attachment", back_populates="card", order_by="Attachment.created_at", cascade="all, delete-orphan", lazy="selectin")

    @property
    def comment_count(self) -> int:
        return len(self.comments)

    @property
    def attachment_count(self) -> int:
        return len(self.attachments)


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
    can_invite          = Column(Boolean, default=True, nullable=False)
    can_manage_members  = Column(Boolean, default=False, nullable=False)
    can_edit_board      = Column(Boolean, default=False, nullable=False)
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


class Priority(Base):
    """Board-scoped, user-defined priority levels (add / rename / delete)."""
    __tablename__ = "priorities"
    id       = Column(BigInteger, primary_key=True, index=True)
    name     = Column(String(40), nullable=False)
    color    = Column(String(20), nullable=False)
    position = Column(Integer, default=0)
    board_id = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=False)
    board    = relationship("Board", back_populates="priorities")


class Checklist(Base):
    __tablename__ = "checklists"
    id       = Column(BigInteger, primary_key=True, index=True)
    title    = Column(String(100), nullable=False, default="Checklist")
    position = Column(Integer, default=0)
    card_id  = Column(BigInteger, ForeignKey("cards.id", ondelete="CASCADE"), nullable=False)
    card     = relationship("Card", back_populates="checklists")
    items    = relationship("ChecklistItem", back_populates="checklist", order_by="ChecklistItem.position", cascade="all, delete-orphan", lazy="selectin")


class ChecklistItem(Base):
    __tablename__ = "checklist_items"
    id           = Column(BigInteger, primary_key=True, index=True)
    text         = Column(String(300), nullable=False)
    is_done      = Column(Boolean, nullable=False, default=False)
    position     = Column(Integer, default=0)
    checklist_id = Column(BigInteger, ForeignKey("checklists.id", ondelete="CASCADE"), nullable=False)
    checklist    = relationship("Checklist", back_populates="items")


class Activity(Base):
    """Audit trail. Titles are copied in so entries stay readable after the entity is deleted."""
    __tablename__ = "activities"
    id           = Column(BigInteger, primary_key=True, index=True)
    board_id     = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=True, index=True)
    user_id      = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    action       = Column(String(50), nullable=False)
    entity_type  = Column(String(20), nullable=False)
    entity_id    = Column(BigInteger, nullable=True)
    entity_title = Column(String(200), default="")
    card_id      = Column(BigInteger, nullable=True, index=True)
    details      = Column(Text, default="")
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)
    user         = relationship("User", lazy="joined")


class Notification(Base):
    __tablename__ = "notifications"
    id         = Column(BigInteger, primary_key=True, index=True)
    user_id    = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    type       = Column(String(30), nullable=False)
    message    = Column(Text, nullable=False)
    board_id   = Column(BigInteger, nullable=True)
    card_id    = Column(BigInteger, nullable=True)
    key        = Column(String(100), nullable=True, index=True)
    is_read    = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)


# ── System admin (v3) ────────────────────────────────────────────────────────
class SystemLog(Base):
    """System-wide audit log: logins, registrations and every admin action."""
    __tablename__ = "system_logs"
    id           = Column(BigInteger, primary_key=True, index=True)
    actor_id     = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    actor_name   = Column(String(100), default="")
    action       = Column(String(60), nullable=False, index=True)
    target_type  = Column(String(30), default="")
    target_id    = Column(BigInteger, nullable=True)
    target_label = Column(String(200), default="")
    details      = Column(Text, default="")
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)


class SystemSetting(Base):
    __tablename__ = "system_settings"
    key   = Column(String(60), primary_key=True)
    value = Column(Text, nullable=False, default="")


class LimitRequest(Base):
    """An owner asking the admins for more collaborator room (or unlimited)."""
    __tablename__ = "limit_requests"
    id           = Column(BigInteger, primary_key=True, index=True)
    user_id      = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    board_id     = Column(BigInteger, ForeignKey("boards.id", ondelete="SET NULL"), nullable=True)
    message      = Column(Text, default="")
    status       = Column(String(12), nullable=False, default="pending", index=True)  # pending|approved|denied
    resolved_by  = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    resolved_at  = Column(DateTime(timezone=True), nullable=True)
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    user         = relationship("User", foreign_keys=[user_id], lazy="joined")
    board        = relationship("Board", lazy="joined")


class Payment(Base):
    """One checkout attempt for the Pro plan (PayMongo Checkout Session)."""
    __tablename__ = "payments"
    id           = Column(BigInteger, primary_key=True, index=True)
    user_id      = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    provider     = Column(String(20), nullable=False, default="paymongo")
    checkout_id  = Column(String(80), unique=True, index=True, nullable=True)
    reference    = Column(String(60), unique=True, nullable=False)
    plan         = Column(String(30), nullable=False, default="pro_monthly")
    amount       = Column(Integer, nullable=False)               # centavos
    currency     = Column(String(3), nullable=False, default="PHP")
    status       = Column(String(20), nullable=False, default="pending")   # pending | paid | expired | failed
    method       = Column(String(30), nullable=True)             # card, gcash, paymaya …
    period_start = Column(DateTime(timezone=True), nullable=True)
    period_end   = Column(DateTime(timezone=True), nullable=True)
    paid_at      = Column(DateTime(timezone=True), nullable=True)
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    user         = relationship("User")


class BoardRole(Base):
    """Owner-defined role on a board (e.g. "QA", "Designer") with its own permission set."""
    __tablename__ = "board_roles"
    id                 = Column(BigInteger, primary_key=True, index=True)
    board_id           = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=False, index=True)
    name               = Column(String(40), nullable=False)
    color              = Column(String(20), nullable=False, default="#0F6E61")
    description        = Column(String(200), nullable=False, default="")
    position           = Column(Integer, nullable=False, default=0)
    can_add_list       = Column(Boolean, nullable=False, default=False)
    can_delete_list    = Column(Boolean, nullable=False, default=False)
    can_add_card       = Column(Boolean, nullable=False, default=True)
    can_delete_card    = Column(Boolean, nullable=False, default=False)
    can_edit_card      = Column(Boolean, nullable=False, default=True)
    can_assign_members = Column(Boolean, nullable=False, default=False)
    can_manage_labels  = Column(Boolean, nullable=False, default=False)
    can_manage_members = Column(Boolean, nullable=False, default=False)
    can_invite         = Column(Boolean, nullable=False, default=True)
    can_merge_cards    = Column(Boolean, nullable=False, default=False)   # sees duplicate alerts, can merge/dismiss
    can_edit_board     = Column(Boolean, nullable=False, default=False)
    created_at         = Column(DateTime(timezone=True), default=datetime.utcnow)


class DuplicateFlag(Base):
    """A newly created/edited card that looks like an existing one on the same board."""
    __tablename__ = "duplicate_flags"
    id          = Column(BigInteger, primary_key=True, index=True)
    board_id    = Column(BigInteger, ForeignKey("boards.id", ondelete="CASCADE"), nullable=False, index=True)
    card_id     = Column(BigInteger, ForeignKey("cards.id", ondelete="CASCADE"), nullable=False, index=True)     # the newer card
    similar_id  = Column(BigInteger, ForeignKey("cards.id", ondelete="CASCADE"), nullable=False, index=True)     # the existing card
    score       = Column(Integer, nullable=False)          # 0-100
    reasons     = Column(Text, default="")                  # shared words etc.
    status      = Column(String(12), nullable=False, default="pending", index=True)   # pending | merged | dismissed
    created_by  = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    resolved_by = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    created_at  = Column(DateTime(timezone=True), default=datetime.utcnow)


class Feedback(Base):
    """Bug reports and suggestions sent from the Feedback page; reviewed by system admins."""
    __tablename__ = "feedback"
    id          = Column(BigInteger, primary_key=True, index=True)
    user_id     = Column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    kind        = Column(String(20), nullable=False, default="bug")        # bug | suggestion | other
    title       = Column(String(150), nullable=False)
    description = Column(Text, nullable=False)                             # markdown: text, bullets, ![](/uploads/…) images
    status      = Column(String(20), nullable=False, default="new")        # new | reviewing | planned | resolved | closed
    admin_note  = Column(Text, nullable=True)
    page_url    = Column(String(300), nullable=True)
    created_at  = Column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at  = Column(DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow)
    user        = relationship("User")


# ── Personal access tokens (v14): let Claude (MCP) and other tools act as a user ──────────
class ApiToken(Base):
    __tablename__ = "api_tokens"
    id           = Column(BigInteger, primary_key=True, index=True)
    user_id      = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name         = Column(String(60), nullable=False)
    token_hash   = Column(String(64), unique=True, index=True, nullable=False)   # sha256; the token itself is shown once
    prefix       = Column(String(16), nullable=False)                            # "mtk_ab12…" so people can tell them apart
    created_at   = Column(DateTime(timezone=True), default=datetime.utcnow)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    user         = relationship("User", lazy="joined")


# ── OAuth for the Claude connector (v15): claude.ai / Claude Desktop sign in with meetasco ─────
class OAuthClient(Base):
    """An app registered itself (dynamic client registration), e.g. claude.ai's connector."""
    __tablename__ = "oauth_clients"
    id            = Column(BigInteger, primary_key=True, index=True)
    client_id     = Column(String(64), unique=True, index=True, nullable=False)
    secret_hash   = Column(String(64), nullable=True)              # only for clients that asked for a secret
    name          = Column(String(120), nullable=False, default="MCP client")
    redirect_uris = Column(Text, nullable=False)                     # JSON list
    created_at    = Column(DateTime(timezone=True), default=datetime.utcnow)


class OAuthCode(Base):
    """A one-time authorization code (lives a few minutes)."""
    __tablename__ = "oauth_codes"
    id             = Column(BigInteger, primary_key=True, index=True)
    code_hash      = Column(String(64), unique=True, index=True, nullable=False)
    client_id      = Column(String(64), nullable=False)
    user_id        = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    redirect_uri   = Column(Text, nullable=False)
    code_challenge = Column(String(128), nullable=False)
    expires_at     = Column(DateTime(timezone=True), nullable=False)


class OAuthGrant(Base):
    """One connected app for one person: its current access and refresh tokens (hashed)."""
    __tablename__ = "oauth_grants"
    id                 = Column(BigInteger, primary_key=True, index=True)
    client_id          = Column(String(64), nullable=False, index=True)
    client_name        = Column(String(120), nullable=False, default="MCP client")
    user_id            = Column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    access_hash        = Column(String(64), unique=True, index=True, nullable=False)
    refresh_hash       = Column(String(64), unique=True, index=True, nullable=False)
    access_expires_at  = Column(DateTime(timezone=True), nullable=False)
    refresh_expires_at = Column(DateTime(timezone=True), nullable=False)
    created_at         = Column(DateTime(timezone=True), default=datetime.utcnow)
    last_used_at       = Column(DateTime(timezone=True), nullable=True)
    user               = relationship("User", lazy="joined")
