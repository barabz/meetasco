from datetime import datetime
from typing import Optional, List
from pydantic import BaseModel


# ── Auth ──────────────────────────────────────────────────────────────────────
class UserCreate(BaseModel):
    username: str
    email: str
    full_name: str
    password: str


class UserLogin(BaseModel):
    username: str
    password: str


class UserOut(BaseModel):
    id: int
    username: str
    email: str
    full_name: str
    avatar_color: str
    is_admin: bool = False
    unlimited_invites: bool = False
    is_active: bool = True
    created_at: datetime
    model_config = {"from_attributes": True}


class Token(BaseModel):
    access_token: str
    token_type: str
    user: UserOut


# ── Board Members ─────────────────────────────────────────────────────────────
class BoardMemberOut(BaseModel):
    user: UserOut
    role: str
    joined_at: datetime
    model_config = {"from_attributes": True}


class BoardMemberAdd(BaseModel):
    user_id: int
    role: str = "member"


class BoardMemberUpdate(BaseModel):
    role: str


# ── Board Invites ─────────────────────────────────────────────────────────────
class BoardInviteCreate(BaseModel):
    max_uses: Optional[int] = None
    expires_at: Optional[datetime] = None


class BoardInviteOut(BaseModel):
    id: int
    board_id: int
    token: str
    max_uses: Optional[int]
    uses_count: int
    expires_at: Optional[datetime]
    is_active: bool
    created_at: datetime
    creator: UserOut
    model_config = {"from_attributes": True}


class InviteInfo(BaseModel):
    board_id: int
    board_title: str
    board_color: str
    token: str
    is_active: bool
    uses_count: int
    max_uses: Optional[int]
    expires_at: Optional[datetime]
    board_full: bool = False


class CollaboratorQuota(BaseModel):
    used: int
    limit: Optional[int]  # None = unlimited


# ── System admin ──────────────────────────────────────────────────────────────
class AdminUserOut(UserOut):
    owned_boards: int = 0
    joined_boards: int = 0


class AdminUserUpdate(BaseModel):
    is_admin: Optional[bool] = None
    unlimited_invites: Optional[bool] = None
    is_active: Optional[bool] = None


class AdminPasswordReset(BaseModel):
    password: str


class AdminBoardOut(BaseModel):
    id: int
    title: str
    color: str
    owner: UserOut
    collaborators: int
    collaborator_limit: Optional[int]
    lists: int
    cards: int
    created_at: datetime


class AdminStats(BaseModel):
    users: int
    active_users: int
    suspended_users: int
    admins: int
    unlimited_users: int
    boards: int
    cards: int
    completed_cards: int
    overdue_cards: int
    active_invites: int
    boards_at_limit: int


# ── Label ─────────────────────────────────────────────────────────────────────
class LabelCreate(BaseModel):
    name: Optional[str] = ""
    color: str


class LabelUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None


class LabelOut(BaseModel):
    id: int
    name: str
    color: str
    board_id: int
    model_config = {"from_attributes": True}


# ── Attachment ───────────────────────────────────────────────────────────────
class AttachmentOut(BaseModel):
    id: int
    filename: str
    file_size: int
    content_type: str
    card_id: int
    uploader_id: int
    uploader: UserOut
    created_at: datetime
    model_config = {"from_attributes": True}


# ── Comment ───────────────────────────────────────────────────────────────────
class CommentCreate(BaseModel):
    content: str


class CommentUpdate(BaseModel):
    content: str


class CommentOut(BaseModel):
    id: int
    content: str
    card_id: int
    author_id: int
    author: UserOut
    created_at: datetime
    updated_at: datetime
    model_config = {"from_attributes": True}


# ── Card ──────────────────────────────────────────────────────────────────────
class CardCreate(BaseModel):
    title: str
    description: Optional[str] = ""
    deadline: Optional[datetime] = None


class CardUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    deadline: Optional[datetime] = None
    is_completed: Optional[bool] = None
    list_id: Optional[int] = None
    position: Optional[int] = None


class CardOut(BaseModel):
    id: int
    title: str
    description: str
    deadline: Optional[datetime]
    is_completed: bool
    position: int
    list_id: int
    labels: List[LabelOut] = []
    members: List[UserOut] = []
    created_at: datetime
    updated_at: datetime
    model_config = {"from_attributes": True}


# ── List ──────────────────────────────────────────────────────────────────────
class ListCreate(BaseModel):
    title: str


class ListUpdate(BaseModel):
    title: Optional[str] = None
    position: Optional[int] = None


class ListOut(BaseModel):
    id: int
    title: str
    position: int
    board_id: int
    cards: List[CardOut] = []
    created_at: datetime
    model_config = {"from_attributes": True}


# ── Board ─────────────────────────────────────────────────────────────────────
class BoardCreate(BaseModel):
    title: str
    description: Optional[str] = ""
    color: Optional[str] = "#7c3aed"


class BoardUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None


class BoardOut(BaseModel):
    id: int
    title: str
    description: str
    color: str
    cover_image_url: Optional[str] = None
    owner_id: int
    owner: UserOut
    lists: List[ListOut] = []
    labels: List[LabelOut] = []
    created_at: datetime
    model_config = {"from_attributes": True}


class BoardSummary(BaseModel):
    id: int
    title: str
    description: str
    color: str
    cover_image_url: Optional[str] = None
    owner_id: int
    created_at: datetime
    model_config = {"from_attributes": True}


# ── Board Permissions ─────────────────────────────────────────────────────────
class BoardPermissionOut(BaseModel):
    id: int
    board_id: int
    role: str
    can_add_list: bool
    can_delete_list: bool
    can_add_card: bool
    can_delete_card: bool
    can_edit_card: bool
    can_assign_members: bool
    can_manage_labels: bool
    can_manage_members: bool
    model_config = {"from_attributes": True}


class BoardPermissionUpdate(BaseModel):
    can_add_list: Optional[bool] = None
    can_delete_list: Optional[bool] = None
    can_add_card: Optional[bool] = None
    can_delete_card: Optional[bool] = None
    can_edit_card: Optional[bool] = None
    can_assign_members: Optional[bool] = None
    can_manage_labels: Optional[bool] = None
    can_manage_members: Optional[bool] = None


# ── Reorder ───────────────────────────────────────────────────────────────────
class ReorderLists(BaseModel):
    list_ids: List[int]


class ReorderCards(BaseModel):
    card_ids: List[int]
