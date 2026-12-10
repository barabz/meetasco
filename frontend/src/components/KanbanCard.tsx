import { GripVertical, CalendarClock, CheckSquare, MessageSquare, Paperclip, Flag, RotateCcw, GitMerge } from 'lucide-react';
import type { Card } from '../types';
import DeadlineBadge from './DeadlineBadge';
import { descProgress } from '../utils/descChecklist';
import { useDuplicates } from './duplicates';

interface Props {
  card: Card;
  onClick: () => void;
  onPointerDownDrag: (e: React.PointerEvent, card: Card, el: HTMLElement) => void;
  isDragging?: boolean;
  dragDisabled?: boolean;
  idPrefix?: string;
}

export default function KanbanCard({ card, onClick, onPointerDownDrag, isDragging, dragDisabled }: Props) {
  const items = (card.checklists ?? []).flatMap((c) => c.items);
  const done = items.filter((i) => i.is_done).length;
  const dp = descProgress(card.description);
  const dupCtx = useDuplicates();
  const dupFlags = dupCtx.flagged.get(card.id);
  const topDup = dupFlags ? [...dupFlags].sort((a, b) => b.score - a.score)[0] : undefined;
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

        {(card.priority || card.labels.length > 0 || dp.openRevisions > 0 || !!dupFlags) && (
          <div className="card-top">
            {dupFlags && (
              <button type="button" className="card-dup"
                title={topDup ? `${topDup.score}% similar to “${(topDup.card.id === card.id ? topDup.similar : topDup.card).title}”. Click to ${dupCtx.canMerge ? 'review and merge' : 'see it'}.` : undefined}
                onClick={(e) => { e.stopPropagation(); if (topDup && dupCtx.canMerge) dupCtx.review(topDup); else dupCtx.openPanel(); }}>
                <GitMerge size={10} /> Duplicate? {topDup && <b>{topDup.score}%</b>}
              </button>
            )}
            {dp.openRevisions > 0 && (
              <span className="card-rev" title={`${dp.openRevisions} checklist item${dp.openRevisions === 1 ? '' : 's'} need revision`}>
                <RotateCcw size={10} /> Revision{dp.openRevisions > 1 ? ` ×${dp.openRevisions}` : ''}
              </span>
            )}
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

        <span className={`card-title${card.is_completed ? ' completed' : ''}`}>{card.title}</span>
        {preview && <p className="card-desc">{preview}</p>}

        <div className="card-progress" aria-hidden="true">
          <div style={{ width: `${pct}%` }} />
        </div>

        <div className="card-footer">
          <span className="card-pct">{pct}% complete</span>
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
