import { useMemo, useState } from 'react';
import { ArrowUpDown, Paperclip, MessageSquare } from 'lucide-react';
import type { Board, Card } from '../types';
import DeadlineBadge from './DeadlineBadge';
import { wallDate } from '../utils/dates';

type SortKey = 'title' | 'list' | 'priority' | 'deadline';

/** Spreadsheet-style view of every card on the board. */
export default function BoardTable({ board, cardFilter, onCardClick }: {
  board: Board; cardFilter?: (c: Card) => boolean; onCardClick: (c: Card) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'list', dir: 1 });
  const lists = useMemo(() => [...board.lists].sort((a, b) => a.position - b.position), [board.lists]);

  const rows = useMemo(() => {
    const out = lists.flatMap((l, li) =>
      [...l.cards].sort((a, b) => a.position - b.position)
        .filter((c) => !cardFilter || cardFilter(c))
        .map((c) => ({ card: c, list: l.title, listIdx: li })));
    const prio = (c: Card) => c.priority?.position ?? 999;
    const cmp: Record<SortKey, (a: typeof out[0], b: typeof out[0]) => number> = {
      title: (a, b) => a.card.title.localeCompare(b.card.title),
      list: (a, b) => a.listIdx - b.listIdx || a.card.position - b.card.position,
      priority: (a, b) => prio(a.card) - prio(b.card),
      deadline: (a, b) => (a.card.deadline ? +wallDate(a.card.deadline) : Infinity) - (b.card.deadline ? +wallDate(b.card.deadline) : Infinity),
    };
    return out.sort((a, b) => cmp[sort.key](a, b) * sort.dir);
  }, [lists, cardFilter, sort]);

  const th = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="th-sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))}>
        {label} <ArrowUpDown size={12} />
      </button>
    </th>
  );

  return (
    <div className="board-table-wrap">
      <table className="board-table">
        <thead>
          <tr>{th('title', 'Card')}{th('list', 'Status')}{th('priority', 'Priority')}{th('deadline', 'Due')}<th>People</th><th>Activity</th></tr>
        </thead>
        <tbody>
          {rows.map(({ card, list, listIdx }, i) => (
            <tr key={card.id} onClick={() => onCardClick(card)} tabIndex={0} style={{ animationDelay: `${Math.min(i, 20) * 22}ms` }}
              onKeyDown={(e) => { if (e.key === 'Enter') onCardClick(card); }}>
              <td>
                <span className={`tbl-title${card.is_completed ? ' is-done' : ''}`}>{card.title}</span>
                {card.labels.length > 0 && (
                  <span className="tbl-labels">{card.labels.slice(0, 3).map((l) => <i key={l.id} style={{ background: l.color }} title={l.name} />)}</span>
                )}
              </td>
              <td><span className={`status-pill sp-${listIdx % 6}`}>{list}</span></td>
              <td>{card.priority ? <span className="priority-badge" style={{ '--pc': card.priority.color } as React.CSSProperties}><i /> {card.priority.name}</span> : <span className="muted">—</span>}</td>
              <td>{card.deadline ? <DeadlineBadge deadline={card.deadline} completed={card.is_completed} /> : <span className="muted">—</span>}</td>
              <td>
                <div className="member-pile">
                  {card.members.slice(0, 3).map((m) => (
                    <div key={m.id} className="member-avatar-sm" style={{ backgroundColor: m.avatar_color }} title={m.full_name}>{m.full_name[0].toUpperCase()}</div>
                  ))}
                  {card.members.length === 0 && <span className="muted">—</span>}
                </div>
              </td>
              <td className="tbl-meta">
                {(card.attachment_count ?? 0) > 0 && <span><Paperclip size={12} /> {card.attachment_count}</span>}
                {(card.comment_count ?? 0) > 0 && <span><MessageSquare size={12} /> {card.comment_count}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="panel-empty">No cards to show.</p>}
    </div>
  );
}
