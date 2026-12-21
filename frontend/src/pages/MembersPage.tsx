import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Calendar, Tag } from 'lucide-react';
import type { User, Board, Card } from '../types';
import Layout from '../components/Layout';
import api from '../api/client';
import { format, isPast } from 'date-fns';
import Loader from '../components/Loader';
import { wallDate } from '../utils/dates';

interface MemberWithCards {
  user: User;
  cards: Card[];
}

interface BoardTeam {
  board: Board;
  members: MemberWithCards[];
}

function getLabelColor(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5 ? '#000' : '#fff';
}

function deriveMembersFromBoard(board: Board): MemberWithCards[] {
  const map = new Map<number, MemberWithCards>();
  for (const list of board.lists) {
    for (const card of list.cards) {
      for (const member of card.members) {
        if (!map.has(member.id)) map.set(member.id, { user: member, cards: [] });
        map.get(member.id)!.cards.push(card);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.user.full_name.localeCompare(b.user.full_name));
}

function TaskRow({ card }: { card: Card }) {
  const done = card.is_completed;
  const overdue = card.deadline && !done && isPast(wallDate(card.deadline));
  return (
    <div className={`task-row${done ? ' task-row--done' : ''}${overdue ? ' task-row--overdue' : ''}`}>
      <div className="task-row-left">
        <span className={`task-row-title${done ? ' line-through' : ''}`}>{card.title}</span>
        {card.labels.length > 0 && (
          <div className="task-row-labels">
            {card.labels.map((l) => (
              <span
                key={l.id}
                className="task-row-label"
                style={{ backgroundColor: l.color, color: getLabelColor(l.color) }}
              >
                {l.name || <Tag size={9} />}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="task-row-right">
        {card.deadline && (
          <span className={`task-row-deadline${overdue ? ' overdue' : ''}`}>
            <Calendar size={12} />
            {format(wallDate(card.deadline), 'MMM d, yyyy')}
          </span>
        )}
      </div>
    </div>
  );
}

function MemberRow({ mwc }: { mwc: MemberWithCards }) {
  const [expanded, setExpanded] = useState(false);
  const active = mwc.cards.filter((c) => !c.is_completed);
  const done = mwc.cards.filter((c) => c.is_completed);

  return (
    <div className="team-member-row">
      <button className="team-member-header" onClick={() => setExpanded((v) => !v)}>
        <div className="member-card-avatar" style={{ backgroundColor: mwc.user.avatar_color }}>
          {mwc.user.full_name[0].toUpperCase()}
        </div>
        <div className="member-card-info">
          <span className="member-card-name">{mwc.user.full_name}</span>
          <span className="member-card-username">@{mwc.user.username}</span>
        </div>
        <div className="member-card-stats">
          <span className="member-stat">{active.length} active</span>
          {done.length > 0 && <span className="member-stat done">{done.length} done</span>}
        </div>
        {expanded ? <ChevronDown size={14} className="member-chevron" /> : <ChevronRight size={14} className="member-chevron" />}
      </button>

      {expanded && (
        <div className="team-member-tasks">
          {active.length === 0 && done.length === 0 && (
            <p className="member-tasks-empty">No tasks assigned in this board.</p>
          )}
          {active.length > 0 && (
            <div className="member-tasks-group">
              <span className="member-tasks-group-label">Active</span>
              {active.map((c) => <TaskRow key={c.id} card={c} />)}
            </div>
          )}
          {done.length > 0 && (
            <div className="member-tasks-group">
              <span className="member-tasks-group-label">Completed</span>
              {done.map((c) => <TaskRow key={c.id} card={c} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BoardTeamSection({ team }: { team: BoardTeam }) {
  const totalActive = team.members.reduce((n, m) => n + m.cards.filter((c) => !c.is_completed).length, 0);
  const totalDone   = team.members.reduce((n, m) => n + m.cards.filter((c) => c.is_completed).length, 0);

  return (
    <div className="board-team-section">
      <div className="board-team-header board-team-header--static">
        <div className="board-team-dot" style={{ background: team.board.color }} />
        <span className="board-team-title">{team.board.title}</span>
        <span className="board-team-meta">
          {team.members.length} member{team.members.length !== 1 ? 's' : ''}
          {' · '}{totalActive} active
          {totalDone > 0 && ` · ${totalDone} done`}
        </span>
      </div>

      <div className="board-team-members">
        {team.members.length === 0 ? (
          <p className="member-tasks-empty" style={{ padding: '12px 20px' }}>No assigned members in this board.</p>
        ) : (
          team.members.map((m) => <MemberRow key={m.user.id} mwc={m} />)
        )}
      </div>
    </div>
  );
}

export default function MembersPage() {
  const [searchParams] = useSearchParams();
  const boardIdParam = searchParams.get('board');

  const [teams, setTeams] = useState<BoardTeam[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (boardIdParam) {
      api.get(`/api/boards/${boardIdParam}`).then(({ data }) => {
        const board: Board = data;
        const members = deriveMembersFromBoard(board);
        setTeams([{ board, members }]);
      }).finally(() => setLoading(false));
    } else {
      api.get('/api/boards').then(async ({ data }) => {
        const summaries: { id: number; title: string; color: string }[] = data;
        const details: Board[] = await Promise.all(
          summaries.map((s) => api.get(`/api/boards/${s.id}`).then((r) => r.data))
        );
        setTeams(
          details.map((board) => ({ board, members: deriveMembersFromBoard(board) }))
        );
      }).finally(() => setLoading(false));
    }
  }, [boardIdParam]);

  const filteredTeams = search
    ? teams.map((t) => ({
        ...t,
        members: t.members.filter(
          (m) =>
            m.user.full_name.toLowerCase().includes(search.toLowerCase()) ||
            m.user.username.toLowerCase().includes(search.toLowerCase())
        ),
      })).filter((t) => t.members.length > 0)
    : teams;

  const totalMembers = new Set(teams.flatMap((t) => t.members.map((m) => m.user.id))).size;

  return (
    <Layout>
      <div className="members-page">
        <div className="members-page-header">
          <div>
            <h1 className="members-page-title">
              {boardIdParam && teams[0] ? `${teams[0].board.title} — Members` : 'Members'}
            </h1>
            <p className="members-page-sub">
              {boardIdParam
                ? `${totalMembers} member${totalMembers !== 1 ? 's' : ''} in this board`
                : `${teams.length} board${teams.length !== 1 ? 's' : ''} · ${totalMembers} unique member${totalMembers !== 1 ? 's' : ''}`}
            </p>
          </div>
          <div className="members-search-wrap">
            <input
              className="members-search"
              placeholder="Search members…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <Loader size="lg" label="Loading members" />
        ) : (
          <div className="members-list">
            {filteredTeams.length === 0 && (
              <p className="members-loading">No members found.</p>
            )}
            {filteredTeams.map((t) => (
              <BoardTeamSection key={t.board.id} team={t} />
            ))}
          </div>
        )}
      </div>
    </Layout>
  );
}
