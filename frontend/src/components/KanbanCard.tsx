import { GripVertical, CalendarClock, CheckSquare, MessageSquare, Paperclip, AlignLeft } from 'lucide-react';
import type { Card } from '../types';
import DeadlineBadge from './DeadlineBadge';

interface Props {
  card: Card;
  onClick: () => void;
  onPointerDownDrag: (e: React.PointerEvent, card: Card, el: HTMLElement) => void;
  isDragging?: boolean;
  dragDisabled?: boolean;
}

export default function KanbanCard({ card, onClick, onPointerDownDrag, isDragging, dragDisabled }: Props) {
  const items = (card.checklists ?? []).flatMap((c) => c.items);
  const done = items.filter((i) => i.is_done).length;
  const checklistComplete = items.length > 0 && done === items.length;

  return (
    <div
      className={`kanban-card${isDragging ? ' is-dragging' : ''}${card.is_completed ? ' kanban-card--done' : ''}`}
      data-card-id={card.id}
      onClick={onClick}
      onPointerDown={(e) => {
        if (dragDisabled || e.button !== 0) return;
        if ((e.target as HTMLElement).closest('button, a, input, textarea')) return;
        onPointerDownDrag(e, card, e.currentTarget as HTMLElement);
      }}
    >
      <div className="card-drag-handle" title="Drag to move">
        <GripVertical size={14} />
      </div>

      <div className="card-body">
        {card.cover_color && <div className="card-cover" style={{ background: card.cover_color }} />}

        {card.labels.length > 0 && (
          <div className="card-labels">
            {card.labels.map((label) => (
              <span key={label.id} className="card-label-chip" style={{ backgroundColor: label.color }} title={label.name}>
                {label.name}
              </span>
            ))}
          </div>
        )}

        <span className={`card-title${card.is_completed ? ' completed' : ''}`}>{card.title}</span>

        {card.priority && (
          <span className="priority-badge" style={{ '--pc': card.priority.color } as React.CSSProperties}>
            <i /> {card.priority.name}
          </span>
        )}

        <div className="card-footer">
          <div className="card-footer-left">
            {card.deadline && <DeadlineBadge deadline={card.deadline} completed={card.is_completed} />}
            {card.description && <span className="card-meta" title="Has a description"><AlignLeft size={12} /></span>}
            {items.length > 0 && (
              <span className={`card-meta${checklistComplete ? ' card-meta--done' : ''}`} title="Checklist progress">
                <CheckSquare size={12} /> {done}/{items.length}
              </span>
            )}
            {(card.comment_count ?? 0) > 0 && (
              <span className="card-meta" title="Comments"><MessageSquare size={12} /> {card.comment_count}</span>
            )}
            {(card.attachment_count ?? 0) > 0 && (
              <span className="card-meta" title="Attachments"><Paperclip size={12} /> {card.attachment_count}</span>
            )}
            {card.start_date && !card.deadline && (
              <span className="card-meta" title="Start date"><CalendarClock size={12} /></span>
            )}
          </div>
          <div className="card-footer-right">
            {card.members.length > 0 && (
              <div className="member-pile">
                {card.members.slice(0, 3).map((m) => (
                  <div key={m.id} className="member-avatar-sm" style={{ backgroundColor: m.avatar_color }} title={m.full_name}>
                    {m.full_name[0].toUpperCase()}
                  </div>
                ))}
                {card.members.length > 3 && <div className="member-avatar-sm member-overflow">+{card.members.length - 3}</div>}
              </div>
            )}
          </div>
        </div>

        {items.length > 0 && (
          <div className="card-progress" aria-hidden="true">
            <div style={{ width: `${(done / items.length) * 100}%` }} className={checklistComplete ? 'is-complete' : ''} />
          </div>
        )}
      </div>
    </div>
  );
}
