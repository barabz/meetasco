import { GripVertical, CalendarClock, CheckSquare, MessageSquare, Paperclip, Flag, Check } from 'lucide-react';
import type { Card } from '../types';
import DeadlineBadge from './DeadlineBadge';
import { descProgress } from '../utils/descChecklist';

interface Props {
  card: Card;
  onClick: () => void;
  onPointerDownDrag: (e: React.PointerEvent, card: Card, el: HTMLElement) => void;
  isDragging?: boolean;
  dragDisabled?: boolean;
  idPrefix?: string;
  /** tick the card off as done (or not), straight from the board */
  onToggleDone?: (card: Card) => void;
}

export default function KanbanCard({ card, onClick, onPointerDownDrag, isDragging, dragDisabled, onToggleDone }: Props) {
  const items = (card.checklists ?? []).flatMap((c) => c.items);
  const done = items.filter((i) => i.is_done).length;
  const dp = descProgress(card.description);
  // one-line preview: first prose line, markdown/checklist markers stripped
  const preview = (card.description ?? '').split(/\r?\n/)
    .map((l) => l.replace(/^\s*(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s?)?(\[[ xX]?\]\s*)?/, '').replace(/\*\*|`/g, '').trim())
    .find((l) => l.length > 0) ?? '';
  const checkTotal = items.length + dp.total;
  const checkDone = done + dp.done;
  const pct = card.is_completed ? 100 : checkTotal ? Math.round((checkDone / checkTotal) * 100) : 0;

  return (
    <div
      className={`kanban-card${isDragging ? ' is-dragging' : ''}${card.is_completed ? ' kanban-card--done' : ''}`}
      data-card-id={card.id}
      data-flip-id={card.id}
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

        {(card.priority || card.labels.length > 0) && (
          <div className="card-top">
            {card.priority && (
              <span className="card-prio" style={{ '--pc': card.priority.color } as React.CSSProperties}>
                <Flag size={10} /> {card.priority.name}
              </span>
            )}
            {card.labels.slice(0, 2).map((label) => (
              <span key={label.id} className="card-tag" style={{ '--lc': label.color } as React.CSSProperties} title={label.name}>{label.name}</span>
            ))}
            {card.labels.length > 2 && <span className="card-tag card-tag--more">+{card.labels.length - 2}</span>}
          </div>
        )}

        <div className={`card-title-row${onToggleDone ? ' can-check' : ''}`}>
          {onToggleDone && (
            <button type="button" className={`card-check${card.is_completed ? ' on' : ''}`} role="checkbox" aria-checked={!!card.is_completed}
              aria-label={card.is_completed ? `Mark "${card.title}" as not done` : `Mark "${card.title}" as done`}
              title={card.is_completed ? 'Mark as not done' : 'Mark as done'}
              onClick={(e) => { e.stopPropagation(); onToggleDone(card); }}>
              {card.is_completed && <Check size={11} strokeWidth={3.2} />}
            </button>
          )}
          <span className={`card-title${card.is_completed ? ' completed' : ''}`}>{card.title}</span>
        </div>
        {/* the description line is hidden on cards, but its space is kept so cards keep their rhythm */}
        {preview && <div className="card-desc-space" aria-hidden="true" />}

        {/* progress only means something once the card has checks */}
        {(checkTotal > 0 || card.is_completed) && (
          <div className="card-progress" aria-hidden="true">
            <div style={{ width: `${pct}%` }} />
          </div>
        )}

        <div className="card-footer">
          {(checkTotal > 0 || card.is_completed) && <span className="card-pct">{pct}% complete</span>}
          <div className="card-counts">
            {card.deadline && <DeadlineBadge deadline={card.deadline} completed={card.is_completed} />}
            {!card.deadline && card.start_date && <span title="Start date"><CalendarClock size={12} /></span>}
            {checkTotal > 0 && <span title="Checklist"><CheckSquare size={12} /> {checkDone}/{checkTotal}</span>}
            {(card.comment_count ?? 0) > 0 && <span title="Comments"><MessageSquare size={12} /> {card.comment_count}</span>}
            {(card.attachment_count ?? 0) > 0 && <span title="Attachments"><Paperclip size={12} /> {card.attachment_count}</span>}
            {card.members.length > 0 && (
              <div className="member-pile">
                {card.members.slice(0, 2).map((m) => (
                  <div key={m.id} className="member-avatar-sm" style={{ backgroundColor: m.avatar_color }} title={m.full_name}>
                    {m.full_name[0].toUpperCase()}
                  </div>
                ))}
                {card.members.length > 2 && <div className="member-avatar-sm member-overflow">+{card.members.length - 2}</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
