import type { BoardPermission } from '../types';
import api from '../api/client';

interface Props {
  boardId: number;
  permissions: BoardPermission[];
  onClose: () => void;
  onPermissionsChanged: (perms: BoardPermission[]) => void;
}

interface PermCard {
  label: string;
  desc: string;
  getValue: (p: BoardPermission) => boolean;
  getUpdate: (val: boolean) => Partial<BoardPermission>;
}

const PERM_CARDS: PermCard[] = [
  {
    label: 'Edit the board',
    desc: 'Allow members to add cards and lists',
    getValue: (p) => p.can_add_list && p.can_add_card,
    getUpdate: (val) => ({ can_add_list: val, can_add_card: val }),
  },
  {
    label: 'Edit card content',
    desc: 'Allow members to edit card title, description and deadline',
    getValue: (p) => p.can_edit_card,
    getUpdate: (val) => ({ can_edit_card: val }),
  },
  {
    label: 'Delete cards and lists',
    desc: 'Allow members to delete cards and lists from the board',
    getValue: (p) => p.can_delete_card && p.can_delete_list,
    getUpdate: (val) => ({ can_delete_card: val, can_delete_list: val }),
  },
  {
    label: 'Manage labels',
    desc: 'Allow members to create, edit, and delete labels',
    getValue: (p) => p.can_manage_labels,
    getUpdate: (val) => ({ can_manage_labels: val }),
  },
  {
    label: 'Assign card members',
    desc: 'Allow members to add or remove assignees on cards',
    getValue: (p) => p.can_assign_members,
    getUpdate: (val) => ({ can_assign_members: val }),
  },
  {
    label: 'Invite people',
    desc: 'Allow members to create invite links for this board (links are unlimited)',
    getValue: (p) => p.can_invite ?? true,
    getUpdate: (val) => ({ can_invite: val }),
  },
  {
    label: 'Add or remove members',
    desc: 'Allow members to add people directly and remove them from the board',
    getValue: (p) => p.can_manage_members,
    getUpdate: (val) => ({ can_manage_members: val }),
  },
];

export default function PermissionsModal({ boardId, permissions, onClose, onPermissionsChanged }: Props) {
  const memberPerm = permissions.find(p => p.role === 'member');

  const handleToggle = async (card: PermCard) => {
    if (!memberPerm) return;
    const currentValue = card.getValue(memberPerm);
    const update = card.getUpdate(!currentValue);
    try {
      const { data } = await api.put(`/api/boards/${boardId}/permissions/member`, update);
      onPermissionsChanged(permissions.map(p => p.role === 'member' ? data : p));
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <>
      <p className="perm-intro">Control what members can do on this board. Admins and owners always have full access.</p>
      <div className="perm-cards">
        {PERM_CARDS.map((card) => {
          const value = memberPerm ? card.getValue(memberPerm) : false;
          return (
            <div key={card.label} className="perm-card">
              <div className="perm-card-info">
                <span className="perm-card-label">{card.label}</span>
                <span className="perm-card-desc">{card.desc}</span>
              </div>
              <button
                className={`perm-toggle${value ? ' perm-toggle--on' : ''}`}
                onClick={() => handleToggle(card)}
                aria-label={`${card.label}: ${value ? 'enabled' : 'disabled'}`}
              >
                <span className="perm-toggle-thumb" />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
