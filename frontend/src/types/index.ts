export interface User {
  id: number;
  username: string;
  email: string;
  full_name: string;
  avatar_color: string;
  is_admin?: boolean;
  unlimited_invites?: boolean;
  pro_until?: string | null;
  is_active?: boolean;
  is_support?: boolean;
  collaborator_limit?: number | null;
  created_at: string;
}

export interface Label {
  id: number;
  name: string;
  color: string;
  board_id: number;
}

export interface Comment {
  id: number;
  content: string;
  card_id: number;
  author_id: number;
  author: User;
  created_at: string;
  updated_at: string;
}

export interface Priority {
  id: number;
  name: string;
  color: string;
  position: number;
  board_id: number;
}

export interface ChecklistItem {
  id: number;
  text: string;
  is_done: boolean;
  position: number;
  checklist_id: number;
}

export interface Checklist {
  id: number;
  title: string;
  position: number;
  card_id: number;
  items: ChecklistItem[];
}

export interface Card {
  id: number;
  title: string;
  description: string;
  deadline: string | null;
  start_date?: string | null;
  is_completed: boolean;
  is_archived?: boolean;
  position: number;
  list_id: number;
  priority_id?: number | null;
  priority?: Priority | null;
  cover_color?: string | null;
  labels: Label[];
  members: User[];
  checklists?: Checklist[];
  comment_count?: number;
  attachment_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ArchivedCard extends Card {
  list_title: string;
}

export interface Activity {
  id: number;
  board_id: number | null;
  action: string;
  entity_type: string;
  entity_id: number | null;
  entity_title: string;
  card_id: number | null;
  details: string;
  user: User | null;
  created_at: string;
}

export interface AppNotification {
  id: number;
  type: string;
  message: string;
  board_id: number | null;
  card_id: number | null;
  is_read: boolean;
  created_at: string;
}

export interface List {
  id: number;
  title: string;
  position: number;
  board_id: number;
  is_archived?: boolean;
  cards: Card[];
  created_at: string;
  /* rules set in "Manage list" */
  color?: string | null;
  description?: string | null;
  auto_complete?: boolean;
  reopen_on_leave?: boolean;
  wip_limit?: number | null;
  allowed_roles?: string[];
  restrict_leave?: boolean;
  auto_assign_ids?: number[];
  notify_ids?: number[];
}

export interface Board {
  id: number;
  title: string;
  description: string;
  color: string;
  cover_image_url: string | null;
  owner_id: number;
  owner: User;
  lists: List[];
  labels: Label[];
  priorities: Priority[];
  is_archived?: boolean;
  is_demo?: boolean;
  created_at: string;
}

export interface Attachment {
  id: number;
  filename: string;
  file_size: number;
  content_type: string;
  card_id: number;
  uploader_id: number;
  uploader: User;
  created_at: string;
}

export interface BoardSummary {
  id: number;
  title: string;
  description: string;
  color: string;
  cover_image_url: string | null;
  owner_id: number;
  /** owner's name and avatar colour, to group boards shared with you by owner */
  owner_name?: string | null;
  owner_color?: string | null;
  is_archived?: boolean;
  archived_at?: string | null;
  /** shown to every account; view-only for people who aren't members */
  is_demo?: boolean;
  created_at: string;
}

export interface BoardPermission {
  id: number;
  board_id: number;
  role: string;
  can_add_list: boolean;
  can_delete_list: boolean;
  can_add_card: boolean;
  can_delete_card: boolean;
  can_edit_card: boolean;
  can_assign_members: boolean;
  can_manage_labels: boolean;
  can_manage_members: boolean;
  can_invite?: boolean;
  can_edit_board?: boolean;
}

export interface UserPerms {
  can_add_list: boolean;
  can_delete_list: boolean;
  can_add_card: boolean;
  can_delete_card: boolean;
  can_edit_card: boolean;
  can_assign_members: boolean;
  can_manage_labels: boolean;
  can_manage_members: boolean;
  can_invite: boolean;
  can_edit_board?: boolean;
}
