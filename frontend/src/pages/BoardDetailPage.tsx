import { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ChevronLeft, Users, Link2, X, Copy, Check, Plus, Trash2 } from 'lucide-react';
import type { Board, Card, User } from '../types';
import api from '../api/client';
import Layout from '../components/Layout';
import KanbanBoard from '../components/KanbanBoard';
import CardModal from '../components/CardModal';
import { trackBoardView } from './HomePage';

interface BoardInvite {
  id: number;
  token: string;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
}

export default function BoardDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [board, setBoard] = useState<Board | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [invites, setInvites] = useState<BoardInvite[]>([]);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      api.get(`/api/boards/${id}`),
      api.get('/api/users'),
    ]).then(([boardRes, usersRes]) => {
      const b: Board = boardRes.data;
      setBoard(b);
      setUsers(usersRes.data);
      setLoading(false);
      trackBoardView(b.id, b.title, b.color);
    }).catch(() => navigate('/'));
  }, [id, navigate]);

  const handleCardUpdated = (updated: Card) => {
    setBoard((b) => {
      if (!b) return b;
      return {
        ...b,
        lists: b.lists.map((l) => ({
          ...l,
          cards: l.cards
            .filter((c) => !(c.id === updated.id && l.id !== updated.list_id))
            .map((c) => (c.id === updated.id ? updated : c))
            .concat(l.id === updated.list_id && !l.cards.find((c) => c.id === updated.id) ? [updated] : []),
        })),
      };
    });
    setSelectedCard(updated);
  };

  const openInviteModal = async () => {
    setShowInviteModal(true);
    const r = await api.get(`/api/boards/${id}/invites`);
    setInvites(r.data);
  };

  const createInvite = async () => {
    const r = await api.post(`/api/boards/${id}/invites`, {});
    setInvites((prev) => [...prev, r.data]);
  };

  const revokeInvite = async (inviteId: number) => {
    await api.delete(`/api/boards/${id}/invites/${inviteId}`);
    setInvites((prev) => prev.map((inv) => inv.id === inviteId ? { ...inv, is_active: false } : inv));
  };

  const copyInviteLink = (token: string) => {
    const url = `${window.location.origin}/invite/${token}`;
    navigator.clipboard.writeText(url);
    setCopiedToken(token);
    setTimeout(() => setCopiedToken(null), 2000);
  };

  const handleCardDeleted = (cardId: number) => {
    setBoard((b) => {
      if (!b) return b;
      return { ...b, lists: b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== cardId) })) };
    });
    setSelectedCard(null);
  };

  if (loading) {
    return (
      <Layout>
        <div className="loading-state">Loading board...</div>
      </Layout>
    );
  }

  if (!board) return null;

  return (
    <Layout>
      <div className="board-page" style={{ '--board-color': board.color } as React.CSSProperties}>
        <div className="board-page-header">
          <button className="btn-ghost btn-sm back-btn" onClick={() => navigate('/')}>
            <ChevronLeft size={16} /> Home
          </button>
          <div className="board-page-title-row">
            <div className="board-dot" style={{ background: board.color }} />
            <h1 className="board-page-title">{board.title}</h1>
            <Link to={`/members?board=${board.id}`} className="board-members-link">
              <Users size={15} /> Members
            </Link>
            <button className="board-members-link" onClick={openInviteModal}>
              <Link2 size={15} /> Invite
            </button>
          </div>
          {board.description && <p className="board-page-desc">{board.description}</p>}
        </div>

        <KanbanBoard
          board={board}
          onCardClick={(card) => setSelectedCard(card)}
          onBoardChange={setBoard}
        />
      </div>

      {selectedCard && (
        <CardModal
          card={selectedCard}
          lists={board.lists}
          users={users}
          boardLabels={board.labels}
          onClose={() => setSelectedCard(null)}
          onUpdated={handleCardUpdated}
          onDeleted={handleCardDeleted}
          onLabelsChanged={(labels) => setBoard((b) => b ? { ...b, labels } : b)}
        />
      )}

      {showInviteModal && (
        <div className="modal-overlay" onClick={() => setShowInviteModal(false)}>
          <div className="modal-box invite-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Invite links</h2>
              <button className="btn-ghost btn-icon" onClick={() => setShowInviteModal(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="invite-modal-body">
              {invites.length === 0 && (
                <p className="invite-empty">No invite links yet. Create one to share access to this board.</p>
              )}
              {invites.map((inv) => (
                <div key={inv.id} className={`invite-row${!inv.is_active ? ' invite-row--revoked' : ''}`}>
                  <div className="invite-row-info">
                    <code className="invite-token">{`${window.location.origin}/invite/${inv.token}`}</code>
                    <span className="invite-row-meta">
                      {inv.max_uses !== null ? `${inv.uses_count}/${inv.max_uses} uses` : `${inv.uses_count} uses`}
                      {!inv.is_active && ' · revoked'}
                    </span>
                  </div>
                  <div className="invite-row-actions">
                    {inv.is_active && (
                      <>
                        <button
                          className="btn-ghost btn-icon btn-sm"
                          onClick={() => copyInviteLink(inv.token)}
                          title="Copy link"
                        >
                          {copiedToken === inv.token ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                        <button
                          className="btn-ghost btn-icon btn-sm btn-danger"
                          onClick={() => revokeInvite(inv.id)}
                          title="Revoke"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="invite-modal-footer">
              <button className="btn-primary btn-sm" onClick={createInvite}>
                <Plus size={14} /> New invite link
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
