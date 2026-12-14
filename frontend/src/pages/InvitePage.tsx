import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { UserPlus, AlertCircle } from 'lucide-react';
import api from '../api/client';
import Loader from '../components/Loader';

interface InviteInfo {
  board_id: number;
  board_title: string;
  board_color: string;
  token: string;
  is_active: boolean;
  uses_count: number;
  max_uses: number | null;
  expires_at: string | null;
  board_full?: boolean;
}

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get(`/api/invite/${token}`)
      .then((r) => { setInfo(r.data); setLoading(false); })
      .catch(() => { setError('This invite link is invalid or no longer exists.'); setLoading(false); });
  }, [token]);

  const handleJoin = async () => {
    setJoining(true);
    try {
      await api.post(`/api/invite/${token}/join`);
      navigate(`/boards/${info!.board_id}`, { state: { tour: 'member' } });
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      if (msg === 'Already a member of this board') {
        navigate(`/boards/${info!.board_id}`);
        return;
      }
      setError(msg || 'Failed to join the board.');
      setJoining(false);
    }
  };

  if (loading) {
    return (
      <div className="invite-page">
        <div className="invite-card">
          <Loader size="lg" label="Loading invite" />
        </div>
      </div>
    );
  }

  if (error && !info) {
    return (
      <div className="invite-page">
        <div className="invite-card">
          <AlertCircle size={32} className="invite-error-icon" />
          <h2 className="invite-title">Invalid invite</h2>
          <p className="invite-subtitle">{error}</p>
          <button className="btn-primary" onClick={() => navigate('/')}>Go home</button>
        </div>
      </div>
    );
  }

  if (!info) return null;

  const expired = info.expires_at ? new Date(info.expires_at) < new Date() : false;
  const maxed = info.max_uses !== null && info.uses_count >= info.max_uses;
  const full = !!info.board_full;
  const invalid = !info.is_active || expired || maxed || full;

  return (
    <div className="invite-page">
      <div className="invite-card">
        <div className="invite-board-dot" style={{ background: info.board_color }} />
        <h2 className="invite-title">You've been invited to</h2>
        <h1 className="invite-board-name">{info.board_title}</h1>

        {invalid ? (
          <>
            <div className="invite-invalid-badge">
              <AlertCircle size={14} />
              {!info.is_active ? 'This invite has been revoked' :
               expired ? 'This invite has expired' :
               full ? 'This board has reached its collaborator limit' :
               'This invite has reached its maximum uses'}
            </div>
            <button className="btn-ghost" onClick={() => navigate('/')}>Go home</button>
          </>
        ) : (
          <>
            {info.max_uses !== null && (
              <p className="invite-meta">{info.uses_count} / {info.max_uses} uses</p>
            )}
            {info.expires_at && (
              <p className="invite-meta">Expires {new Date(info.expires_at).toLocaleDateString()}</p>
            )}
            {error && <p className="invite-error">{error}</p>}
            <button className="btn-primary invite-join-btn" onClick={handleJoin} disabled={joining}>
              <UserPlus size={16} />
              {joining ? 'Joining...' : 'Join board'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
