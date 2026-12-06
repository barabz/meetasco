export interface User {
  id: number;
  username: string;
  email: string;
  full_name: string;
  avatar_color: string;
  is_admin?: boolean;
  unlimited_invites?: boolean;
  is_active?: boolean;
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

export interface Card {
  id: number;
  title: string;
  description: string;
  deadline: string | null;
  is_completed: boolean;
  position: number;
  list_id: number;
  labels: Label[];
  members: User[];
  created_at: string;
  updated_at: string;
}

export interface List {
  id: number;
  title: string;
  position: number;
  board_id: number;
  cards: Card[];
  created_at: string;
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
}
