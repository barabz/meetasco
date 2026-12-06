import { formatDistanceToNow, parseISO, format } from 'date-fns';
import type { Activity } from '../types';

const VERBS: Record<string, string> = {
  'board.created': 'created this board',
  'board.updated': 'updated the board',
  'board.archived': 'archived this board',
  'board.restored': 'restored this board',
  'list.created': 'added list',
  'list.renamed': 'renamed list',
  'list.deleted': 'deleted list',
  'list.archived': 'archived list',
  'list.restored': 'restored list',
  'list.reordered': 'rearranged the lists',
  'card.created': 'added card',
  'card.renamed': 'renamed card',
  'card.description_updated': 'edited the description of',
  'card.due_changed': 'changed the due date of',
  'card.start_changed': 'changed the start date of',
  'card.priority_changed': 'changed the priority of',
  'card.cover_changed': 'changed the cover of',
  'card.completed': 'completed',
  'card.reopened': 'reopened',
  'card.moved': 'moved',
  'card.archived': 'archived',
  'card.restored': 'restored',
  'card.deleted': 'deleted card',
  'card.label_added': 'added a label to',
  'card.label_removed': 'removed a label from',
  'card.member_added': 'assigned someone to',
  'card.member_removed': 'unassigned someone from',
  'checklist.added': 'added a checklist to',
  'checklist.removed': 'removed a checklist from',
  'checklist.item_added': 'added a checklist item on',
  'checklist.item_done': 'checked off an item on',
  'checklist.item_undone': 'unchecked an item on',
  'comment.added': 'commented on',
  'comment.deleted': 'deleted a comment on',
  'attachment.added': 'attached a file to',
  'attachment.removed': 'removed an attachment from',
  'priority.created': 'created priority',
  'priority.updated': 'updated priority',
  'priority.deleted': 'deleted priority',
  'member.added': 'added member',
  'member.removed': 'removed member',
  'member.joined': 'joined the board',
  'member.role_changed': 'changed the role of',
  'permissions.updated': 'updated permissions for',
  'invite.created': 'created an invite link',
  'invite.revoked': 'revoked an invite link',
};

const TONE: Record<string, string> = {
  created: 'add', added: 'add', joined: 'add', restored: 'add', completed: 'add',
  deleted: 'del', removed: 'del', archived: 'warn', revoked: 'del',
};

function tone(action: string) {
  const suffix = action.split('.')[1] ?? '';
  return TONE[suffix] ?? 'edit';
}

export default function ActivityFeed({ items, showTarget = true, empty = 'No activity yet.' }: {
  items: Activity[];
  showTarget?: boolean;
  empty?: string;
}) {
  if (items.length === 0) return <p className="panel-empty">{empty}</p>;
  return (
    <ul className="activity-feed">
      {items.map((a) => {
        const who = a.user?.full_name ?? 'Someone';
        const when = parseISO(a.created_at);
        return (
          <li key={a.id} className={`activity-item activity-item--${tone(a.action)}`}>
            <span className="activity-dot" aria-hidden="true" />
            <div className="activity-body">
              <p className="activity-text">
                <strong>{who}</strong> {VERBS[a.action] ?? a.action}
                {showTarget && a.entity_title && a.action !== 'board.created' && a.action !== 'board.updated' && a.entity_type !== 'invite' && (
                  <> <em>“{a.entity_title}”</em></>
                )}
              </p>
              {a.details && <p className="activity-details">{a.details}</p>}
              <time className="activity-time" dateTime={a.created_at} title={format(when, 'PPpp')}>
                {formatDistanceToNow(when, { addSuffix: true })}
              </time>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
