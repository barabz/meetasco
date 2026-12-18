from datetime import datetime
from typing import Optional, List
from pydantic import BaseModel, field_validator
import json as _json


# ── Auth ──────────────────────────────────────────────────────────────────────
class UserCreate(BaseModel):
    username: str
    email: str
    full_name: str = ""
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    password: str
    confirm_password: Optional[str] = None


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
    is_support: bool = False
    collaborator_limit: Optional[int] = None
    pro_until: Optional[datetime] = None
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
    custom_role_id: Optional[int] = None
    overrides: dict = {}          # this person's exceptions to their role, e.g. {"can_add_list": true}
    joined_at: datetime
    model_config = {"from_attributes": True}


class BoardMemberAdd(BaseModel):
    user_id: int
    role: str = "member"


class BoardMemberUpdate(BaseModel):
    role: str                     # "owner" (hand the board over), "admin" or "member"


class MemberPermsUpdate(BaseModel):
    overrides: dict               # {"can_add_list": true | false | null}; null removes the exception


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
    locked: bool = False  # more people than the limit (e.g. after Pro ended): read-only until people are removed
    board_used: int = 0   # people on this board (used counts every board the owner has)


# ── System admin ──────────────────────────────────────────────────────────────
class AdminUserOut(UserOut):
    owned_boards: int = 0
    joined_boards: int = 0
    effective_limit: Optional[int] = None   # None = unlimited
    last_login_at: Optional[datetime] = None


class AdminUserUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None
    is_admin: Optional[bool] = None
    is_support: Optional[bool] = None
    unlimited_invites: Optional[bool] = None
    is_active: Optional[bool] = None
    collaborator_limit: Optional[int] = None   # send null to go back to the system default
    pro_days: Optional[int] = None             # give (or extend) Pro by this many days
    clear_pro: Optional[bool] = None           # remove Pro
    start_trial: Optional[bool] = None         # 30 days of Pro; when it ends, boards over the free limit lock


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
    is_archived: bool = False
    is_demo: bool = False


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
    support_admins: int = 0
    archived_boards: int = 0
    pending_requests: int = 0
    storage_bytes: int = 0
    default_limit: int = 20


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


# ── Priority ──────────────────────────────────────────────────────────────────
class PriorityCreate(BaseModel):
    name: str
    color: str = "#64748b"


class PriorityUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None


class PriorityOut(BaseModel):
    id: int
    name: str
    color: str
    position: int
    board_id: int
    model_config = {"from_attributes": True}


# ── Checklist ─────────────────────────────────────────────────────────────────
class ChecklistItemOut(BaseModel):
    id: int
    text: str
    is_done: bool
    position: int
    checklist_id: int
    model_config = {"from_attributes": True}


class ChecklistOut(BaseModel):
    id: int
    title: str
    position: int
    card_id: int
    items: List[ChecklistItemOut] = []
    model_config = {"from_attributes": True}


class ChecklistCreate(BaseModel):
    title: str = "Checklist"


class ChecklistUpdate(BaseModel):
    title: str


class ChecklistItemCreate(BaseModel):
    text: str


class ChecklistItemUpdate(BaseModel):
    text: Optional[str] = None
    is_done: Optional[bool] = None


# ── Card ──────────────────────────────────────────────────────────────────────
class CardCreate(BaseModel):
    title: str
    description: Optional[str] = ""
    deadline: Optional[datetime] = None


class CardUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    deadline: Optional[datetime] = None
    start_date: Optional[datetime] = None
    priority_id: Optional[int] = None
    cover_color: Optional[str] = None
    is_completed: Optional[bool] = None
    list_id: Optional[int] = None
    position: Optional[int] = None


class CardOut(BaseModel):
    id: int
    title: str
    description: str
    deadline: Optional[datetime]
    start_date: Optional[datetime] = None
    is_completed: bool
    is_archived: bool = False
    position: int
    list_id: int
    priority_id: Optional[int] = None
    priority: Optional[PriorityOut] = None
    cover_color: Optional[str] = None
    labels: List[LabelOut] = []
    members: List[UserOut] = []
    checklists: List[ChecklistOut] = []
    comment_count: int = 0
    attachment_count: int = 0
    created_at: datetime
    updated_at: datetime
    model_config = {"from_attributes": True}


# ── List ──────────────────────────────────────────────────────────────────────
class ListCreate(BaseModel):
    title: str


class ListUpdate(BaseModel):
    title: Optional[str] = None
    position: Optional[int] = None


def _json_list(v):
    if v is None or v == "":
        return []
    if isinstance(v, str):
        try:
            v = _json.loads(v)
        except ValueError:
            return []
    return list(v) if isinstance(v, (list, tuple)) else []


class ListOut(BaseModel):
    id: int
    title: str
    position: int
    board_id: int
    is_archived: bool = False
    cards: List[CardOut] = []
    created_at: datetime
    color: Optional[str] = None
    description: Optional[str] = None
    auto_complete: bool = False
    reopen_on_leave: bool = False
    wip_limit: Optional[int] = None
    allowed_roles: List[str] = []
    restrict_leave: bool = False
    auto_assign_ids: List[int] = []
    notify_ids: List[int] = []
    model_config = {"from_attributes": True}

    @field_validator("allowed_roles", "auto_assign_ids", "notify_ids", mode="before")
    @classmethod
    def _parse(cls, v):
        return _json_list(v)

    @field_validator("auto_complete", "reopen_on_leave", "restrict_leave", mode="before")
    @classmethod
    def _bool(cls, v):
        return bool(v)


class ListSettings(BaseModel):
    title: Optional[str] = None
    color: Optional[str] = None
    description: Optional[str] = None
    auto_complete: Optional[bool] = None
    reopen_on_leave: Optional[bool] = None
    wip_limit: Optional[int] = None
    allowed_roles: Optional[List[str]] = None
    restrict_leave: Optional[bool] = None
    auto_assign_ids: Optional[List[int]] = None
    notify_ids: Optional[List[int]] = None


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
    is_archived: bool = False
    is_demo: bool = False
    lists: List[ListOut] = []
    labels: List[LabelOut] = []
    priorities: List[PriorityOut] = []
    created_at: datetime
    model_config = {"from_attributes": True}


class BoardSummary(BaseModel):
    id: int
    title: str
    description: str
    color: str
    cover_image_url: Optional[str] = None
    owner_id: int
    owner_name: Optional[str] = None
    owner_color: Optional[str] = None
    is_archived: bool = False
    archived_at: Optional[datetime] = None
    is_demo: bool = False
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
    can_invite: bool = True
    can_edit_board: bool = False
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
    can_invite: Optional[bool] = None
    can_edit_board: Optional[bool] = None


# ── Reorder ───────────────────────────────────────────────────────────────────
class ReorderLists(BaseModel):
    list_ids: List[int]


class ReorderCards(BaseModel):
    card_ids: List[int]


# ── Audit trail & notifications ───────────────────────────────────────────────
class ActivityOut(BaseModel):
    id: int
    board_id: Optional[int]
    action: str
    entity_type: str
    entity_id: Optional[int]
    entity_title: str = ""
    card_id: Optional[int] = None
    details: str = ""
    user: Optional[UserOut] = None
    created_at: datetime
    model_config = {"from_attributes": True}


class NotificationOut(BaseModel):
    id: int
    type: str
    message: str
    board_id: Optional[int]
    card_id: Optional[int]
    is_read: bool
    created_at: datetime
    model_config = {"from_attributes": True}


class ArchivedCard(CardOut):
    list_title: str = ""


class ArchiveOut(BaseModel):
    cards: List[ArchivedCard] = []
    lists: List[ListOut] = []


# ── Board roles (owner-defined) ───────────────────────────────────────────────
ROLE_PERMS = ["can_add_list", "can_delete_list", "can_add_card", "can_delete_card", "can_edit_card",
              "can_assign_members", "can_manage_labels", "can_manage_members", "can_invite", "can_merge_cards"]


class BoardRoleIn(BaseModel):
    name: str
    color: str = "#0F6E61"
    description: str = ""
    can_add_list: bool = False
    can_delete_list: bool = False
    can_add_card: bool = True
    can_delete_card: bool = False
    can_edit_card: bool = True
    can_assign_members: bool = False
    can_manage_labels: bool = False
    can_manage_members: bool = False
    can_invite: bool = True
    can_merge_cards: bool = False
    can_edit_board: bool = False


class BoardRoleOut(BoardRoleIn):
    id: int
    board_id: int
    position: int
    member_count: int = 0
    model_config = {"from_attributes": True}


class MemberRoleAssign(BaseModel):
    role_id: Optional[int] = None   # null = no custom role
