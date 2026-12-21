import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Check, ShieldCheck, Loader2, X, LayoutList, PencilLine, BarChart3 } from 'lucide-react';
import api from '../api/client';
import Logo from '../components/Logo';
import { useAuth } from '../context/AuthContext';
import { rememberAfterLogin, clearAfterLogin } from '../utils/afterLogin';

/**
 * "Allow Claude to use your meetasco account?" — the OAuth consent screen that claude.ai,
 * Claude Desktop and Claude Code send people to when they connect meetasco.
 */
export default function ConnectAuthorizePage() {
  const { isAuthenticated, user, logout } = useAuth();
  const [params] = useSearchParams();
  const [client, setClient] = useState<{ name: string; redirect_host: string } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);

  const req = {
    client_id: params.get('client_id') ?? '',
    redirect_uri: params.get('redirect_uri') ?? '',
    code_challenge: params.get('code_challenge') ?? '',
    code_challenge_method: params.get('code_challenge_method') ?? 'S256',
    state: params.get('state') ?? undefined,
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    clearAfterLogin();                     // we're here: sign-in no longer needs to bring people back
    if (!req.client_id || !req.redirect_uri) { setProblem('This link is missing details. Start connecting again from Claude.'); return; }
    api.get('/api/oauth/client', { params: { client_id: req.client_id, redirect_uri: req.redirect_uri } })
      .then((r) => setClient(r.data))
      .catch((e) => setProblem(e?.response?.data?.detail || "This connection request isn't valid any more. Start again from Claude."));
  }, [isAuthenticated]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!isAuthenticated) {
    rememberAfterLogin(window.location.pathname + window.location.search);
    return <Navigate to="/login" replace />;
  }

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'allow' : 'deny');
    try {
      const { data } = await api.post<{ redirect: string }>('/api/oauth/approve', { ...req, approve });
      window.location.assign(data.redirect);
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setProblem(typeof d === 'string' ? d : "Couldn't finish connecting. Please try again from Claude.");
      setBusy(null);
    }
  };

  const switchAccount = () => {
    rememberAfterLogin(window.location.pathname + window.location.search);
    logout();
  };

  return (
    <main className="oa-page">
      <div className="oa-card">
        <Logo className="oa-logo" />
        {problem ? (
          <>
            <h1>Can't connect</h1>
            <p className="oa-text">{problem}</p>
          </>
        ) : !client ? (
          <p className="oa-text oa-loading"><Loader2 size={16} className="spin" /> Checking the request…</p>
        ) : (
          <>
            <div className="oa-icon"><ShieldCheck size={26} /></div>
            <h1>Allow <span>{client.name}</span> to use your meetasco account?</h1>
            <p className="oa-text">It will be able to do what you can do on your boards, as <strong>{user?.full_name}</strong> (@{user?.username}):</p>
            <ul className="oa-list">
              <li><LayoutList size={16} /> See your boards, lists, cards, comments and activity</li>
              <li><PencilLine size={16} /> Create and change lists, cards, checklists, labels and comments</li>
              <li><BarChart3 size={16} /> Build reports on who did what</li>
            </ul>
            <p className="oa-note">You'll go back to <strong>{client.redirect_host}</strong>. You can disconnect it any time in Settings → Connect Claude.</p>
            <div className="oa-actions">
              <button className="btn-ghost" onClick={() => decide(false)} disabled={!!busy}>
                {busy === 'deny' ? <Loader2 size={15} className="spin" /> : <X size={15} />} Cancel
              </button>
              <button className="btn-primary" onClick={() => decide(true)} disabled={!!busy} autoFocus>
                {busy === 'allow' ? <Loader2 size={15} className="spin" /> : <Check size={15} />} Allow
              </button>
            </div>
            <button className="oa-switch" onClick={switchAccount}>Not you? Use another account</button>
          </>
        )}
      </div>
    </main>
  );
}
