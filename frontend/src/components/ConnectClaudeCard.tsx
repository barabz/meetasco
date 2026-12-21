import { useEffect, useState } from 'react';
import { Bot, Copy, Check, KeyRound, Trash2, Loader2, TriangleAlert, Unplug } from 'lucide-react';
import api, { API_URL } from '../api/client';
import { askConfirm, showToast } from '../utils/dialog';
import { format, parseISO } from 'date-fns';

type Token = { id: number; name: string; prefix: string; created_at: string; last_used_at: string | null };
type Grant = { id: number; name: string; created_at: string; last_used_at: string | null };

const MARKETPLACE = 'barabz/meetasco';

function CopyBox({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); window.setTimeout(() => setDone(false), 1500); }
    catch { showToast("Couldn't copy. Select the text and copy it instead.", 'error'); }
  };
  return (
    <div className="cc-copy">
      <code>{text}</code>
      <button type="button" onClick={copy} aria-label={`Copy ${label}`} title="Copy">{done ? <Check size={14} /> : <Copy size={14} />}</button>
    </div>
  );
}

/** Settings card: personal access tokens and the steps to connect Claude (MCP) to meetasco. */
export default function ConnectClaudeCard() {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState('Claude Code');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);   // a new token, shown once
  const [grants, setGrants] = useState<Grant[] | null>(null); // apps connected with "Sign in with meetasco"

  const serverUrl = `${API_URL || window.location.origin}/api/mcp`;
  const token = fresh ?? 'mtk_your_token';

  useEffect(() => {
    api.get<Token[]>('/api/tokens').then((r) => setTokens(r.data)).catch(() => setTokens([]));
    api.get<Grant[]>('/api/oauth/grants').then((r) => setGrants(r.data)).catch(() => setGrants([]));
  }, []);

  const disconnect = async (g: Grant) => {
    if (!(await askConfirm(`Disconnect ${g.name}? It loses access to your meetasco account right away.`))) return;
    try {
      await api.delete(`/api/oauth/grants/${g.id}`);
      setGrants((list) => (list ?? []).filter((x) => x.id !== g.id));
      showToast('Disconnected');
    } catch { showToast("Couldn't disconnect it.", 'error'); }
  };

  const create = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<Token & { token: string }>('/api/tokens', { name: name.trim() || 'Claude' });
      setFresh(data.token);
      setTokens((t) => [data, ...(t ?? [])]);
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      showToast(typeof d === 'string' ? d : "Couldn't create the token.", 'error');
    } finally { setBusy(false); }
  };

  const revoke = async (t: Token) => {
    if (!(await askConfirm(`Revoke "${t.name}" (${t.prefix}…)? Anything using it, like Claude, loses access right away.`))) return;
    try {
      await api.delete(`/api/tokens/${t.id}`);
      setTokens((list) => (list ?? []).filter((x) => x.id !== t.id));
      showToast('Token revoked');
    } catch { showToast("Couldn't revoke the token.", 'error'); }
  };

  const when = (s: string | null) => (s ? format(parseISO(s), 'MMM d, yyyy h:mm a') : 'never');

  return (
    <section className="st-card cc">
      <h2><Bot size={17} /> Connect Claude</h2>
      <p className="st-hint cc-lead">
        Let Claude work on your boards: ask it to make lists and cards, write descriptions, move and tick off work,
        or report on who did what. Claude signs in as you and can do exactly what you can, nothing more.
      </p>

      <div className="cc-steps">
        <h3>Claude on the web or Claude Desktop</h3>
        <ol>
          <li><span>In Claude, open <strong>Settings → Connectors → Add custom connector</strong>.</span></li>
          <li><span>Name it <strong>meetasco</strong> and paste this address:</span><CopyBox text={serverUrl} label="server address" /></li>
          <li><span>Click <strong>Connect</strong>, sign in to meetasco if asked, and click <strong>Allow</strong>. No token needed.</span></li>
        </ol>
      </div>

      <div className="cc-steps">
        <h3>Claude Code</h3>
        <ol>
          <li>
            <span>Start <code>claude</code> and add the meetasco plugin:</span>
            <CopyBox text={`/plugin marketplace add ${MARKETPLACE}`} label="marketplace command" />
            <CopyBox text="/plugin install meetasco@meetasco" label="install command" />
          </li>
          <li><span>Restart Claude Code, run <code>/mcp</code>, pick <strong>meetasco</strong> and choose <strong>Authenticate</strong>. Your browser opens; click <strong>Allow</strong>.</span></li>
          <li><span>Try: “List my meetasco boards” or “Make a weekly report of who finished what on my board”.</span></li>
        </ol>
      </div>

      <details className="cc-alt">
        <summary>Use an access token instead (scripts, other MCP clients, or no browser)</summary>
        <div className="cc-create">
          <label className="st-field"><span>Token name</span>
            <input className="ls-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Claude Code on my laptop" />
          </label>
          <button className="btn-primary" type="button" onClick={create} disabled={busy}>
            {busy ? <><Loader2 size={14} className="spin" /> Creating…</> : <><KeyRound size={14} /> Create token</>}
          </button>
        </div>
        {fresh && (
          <div className="cc-fresh" role="status">
            <p><TriangleAlert size={15} /> Copy your token now. For your safety it won't be shown again.</p>
            <CopyBox text={fresh} label="token" />
          </div>
        )}
        <p className="st-hint">Add meetasco to Claude Code with the token:</p>
        <CopyBox text={`claude mcp add --transport http meetasco ${serverUrl} --header "Authorization: Bearer ${token}"`} label="claude mcp add command" />
        <p className="st-hint">Other MCP clients: server <code>{serverUrl}</code>, header <code>Authorization: Bearer {fresh ? 'mtk_…' : token}</code>.</p>
      </details>

      <div className="cc-list">
        <h3>Connected apps</h3>
        {grants === null ? <p className="st-hint">Loading…</p> : grants.length === 0 ? <p className="st-hint">Nothing connected yet.</p> : (
          <ul>
            {grants.map((g) => (
              <li key={g.id}>
                <div>
                  <strong>{g.name}</strong>
                  <small>Connected {when(g.created_at)} · Last used {when(g.last_used_at)}</small>
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => disconnect(g)}><Unplug size={14} /> Disconnect</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="cc-list">
        <h3>Access tokens</h3>
        {tokens === null ? <p className="st-hint">Loading…</p> : tokens.length === 0 ? <p className="st-hint">No tokens yet.</p> : (
          <ul>
            {tokens.map((t) => (
              <li key={t.id}>
                <div>
                  <strong>{t.name}</strong> <code>{t.prefix}…</code>
                  <small>Created {when(t.created_at)} · Last used {when(t.last_used_at)}</small>
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => revoke(t)}><Trash2 size={14} /> Revoke</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
