import { useEffect, useId, useState, type FormEvent } from 'react';
import { Check, X, Eye, EyeOff, Moon, Sun, UserRound, KeyRound, Palette, Loader2 } from 'lucide-react';
import api from '../api/client';
import Layout from '../components/Layout';
import ConnectClaudeCard from '../components/ConnectClaudeCard';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { passwordRules } from '../utils/password';
import type { User } from '../types';

const AVATARS = ['#7c3aed', '#2563eb', '#059669', '#d97706', '#dc2626', '#db2777', '#0d9488', '#475569'];
const errText = (e: unknown, fb: string) => {
  const d = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof d === 'string' ? d : fb;
};

function Note({ kind, text }: { kind: 'ok' | 'bad'; text: string }) {
  return <p className={`st-note st-note--${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>{kind === 'ok' ? <Check size={14} /> : <X size={14} />} {text}</p>;
}

export default function SettingsPage() {
  const uid = useId();
  const { user, login, token } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [first, ...rest] = (user?.full_name ?? '').split(' ');
  const [profile, setProfile] = useState({ first_name: first ?? '', last_name: rest.join(' '), email: user?.email ?? '', avatar_color: user?.avatar_color ?? AVATARS[0] });
  const [pSaving, setPSaving] = useState(false);
  const [pNote, setPNote] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [showPw, setShowPw] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwNote, setPwNote] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [minLen, setMinLen] = useState(12);
  useEffect(() => { api.get('/api/public/settings').then(({ data }) => setMinLen(Math.max(12, Number(data.min_password_length) || 12))).catch(() => {}); }, []);

  const currentToken = () => token ?? localStorage.getItem('taskboard_token') ?? '';

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile.first_name.trim() || !profile.last_name.trim()) { setPNote({ kind: 'bad', text: 'Enter both your first and last name.' }); return; }
    if (pSaving) return;
    setPSaving(true); setPNote(null);
    try {
      const { data } = await api.put<User>('/api/me', {
        first_name: profile.first_name.trim(), last_name: profile.last_name.trim(),
        email: profile.email.trim(), avatar_color: profile.avatar_color,
      });
      login(currentToken(), data);
      setPNote({ kind: 'ok', text: 'Profile saved.' });
    } catch (err) { setPNote({ kind: 'bad', text: errText(err, 'Could not save your profile.') }); }
    finally { setPSaving(false); }
  };

  const rules = passwordRules(pw.new_password, user?.username ?? '', minLen);
  const pwOk = rules.every((r) => r.ok);
  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwNote(null);
    if (!pw.current_password) { setPwNote({ kind: 'bad', text: 'Enter your current password.' }); return; }
    if (!pwOk) { setPwNote({ kind: 'bad', text: 'Your new password doesn’t meet all the rules yet.' }); return; }
    if (pw.new_password !== pw.confirm_password) { setPwNote({ kind: 'bad', text: 'The new passwords don’t match.' }); return; }
    if (pwSaving) return;
    setPwSaving(true);
    try {
      const { data } = await api.post<{ access_token: string; user: User }>('/api/me/password', pw);
      login(data.access_token, data.user);           // stay signed in here; other devices are signed out
      setPw({ current_password: '', new_password: '', confirm_password: '' });
      setPwNote({ kind: 'ok', text: 'Password changed. You were signed out on your other devices.' });
    } catch (err) { setPwNote({ kind: 'bad', text: errText(err, 'Could not change your password.') }); }
    finally { setPwSaving(false); }
  };

  return (
    <Layout>
      <div className="st-page">
        <header className="st-head">
          <h1>Settings</h1>
          <p>Your profile, password, Claude connection and how meetasco looks for you.</p>
        </header>

        <form className="st-card" onSubmit={saveProfile} noValidate>
          <h2><UserRound size={17} /> Profile</h2>
          <div className="st-row">
            <span className="st-avatar" style={{ background: profile.avatar_color }}>{(profile.first_name || user?.username || '?')[0]?.toUpperCase()}</span>
            <div className="st-avatar-pick" role="group" aria-label="Avatar colour">
              {AVATARS.map((c) => (
                <button key={c} type="button" className={`ls-color${profile.avatar_color === c ? ' on' : ''}`} style={{ background: c }}
                  onClick={() => setProfile((p) => ({ ...p, avatar_color: c }))} aria-label={`Avatar colour ${c}`} aria-pressed={profile.avatar_color === c} />
              ))}
            </div>
          </div>
          <div className="st-grid">
            <label className="st-field"><span>First name</span>
              <input className="ls-input" value={profile.first_name} maxLength={50} autoComplete="given-name" onChange={(e) => setProfile((p) => ({ ...p, first_name: e.target.value }))} /></label>
            <label className="st-field"><span>Last name</span>
              <input className="ls-input" value={profile.last_name} maxLength={50} autoComplete="family-name" onChange={(e) => setProfile((p) => ({ ...p, last_name: e.target.value }))} /></label>
            <label className="st-field"><span>Email</span>
              <input className="ls-input" type="email" value={profile.email} maxLength={100} autoComplete="email" onChange={(e) => setProfile((p) => ({ ...p, email: e.target.value }))} /></label>
            <label className="st-field"><span>Username <small>can’t be changed</small></span>
              <input className="ls-input" value={user?.username ?? ''} readOnly disabled /></label>
          </div>
          {pNote && <Note {...pNote} />}
          <div className="st-actions"><button className="btn-primary" type="submit" disabled={pSaving}>{pSaving ? <><Loader2 size={14} className="spin" /> Saving…</> : 'Save profile'}</button></div>
        </form>

        <form className="st-card" onSubmit={savePassword} noValidate>
          <h2><KeyRound size={17} /> Password</h2>
          <div className="st-grid">
            <label className="st-field st-field--full" htmlFor={`${uid}-cur`}><span>Current password</span>
              <div className="st-pw">
                <input id={`${uid}-cur`} className="ls-input" type={showPw ? 'text' : 'password'} autoComplete="current-password" value={pw.current_password}
                  onChange={(e) => setPw((p) => ({ ...p, current_password: e.target.value }))} />
                <button type="button" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide passwords' : 'Show passwords'}>{showPw ? <EyeOff size={15} /> : <Eye size={15} />}</button>
              </div>
            </label>
            <label className="st-field"><span>New password</span>
              <input className="ls-input" type={showPw ? 'text' : 'password'} autoComplete="new-password" value={pw.new_password}
                onChange={(e) => setPw((p) => ({ ...p, new_password: e.target.value }))} /></label>
            <label className="st-field"><span>Confirm new password</span>
              <input className="ls-input" type={showPw ? 'text' : 'password'} autoComplete="new-password" value={pw.confirm_password}
                onChange={(e) => setPw((p) => ({ ...p, confirm_password: e.target.value }))} /></label>
          </div>
          {pw.new_password && (
            <ul className="login-rules st-rules" aria-label="Password rules">
              {rules.map((r) => (
                <li key={r.key} className={r.ok ? 'ok' : ''}>{r.ok ? <Check size={13} /> : <X size={13} />}{r.label}</li>
              ))}
              <li className={pw.confirm_password && pw.confirm_password === pw.new_password ? 'ok' : ''}>
                {pw.confirm_password && pw.confirm_password === pw.new_password ? <Check size={13} /> : <X size={13} />}Both new passwords match
              </li>
            </ul>
          )}
          <p className="st-hint">Signed up with Google and never set a password? Ask a system admin to set one, or keep signing in with Google.</p>
          {pwNote && <Note {...pwNote} />}
          <div className="st-actions"><button className="btn-primary" type="submit" disabled={pwSaving}>{pwSaving ? <><Loader2 size={14} className="spin" /> Changing…</> : 'Change password'}</button></div>
        </form>

        <ConnectClaudeCard />

        <section className="st-card">
          <h2><Palette size={17} /> Appearance</h2>
          <div className="st-theme" role="radiogroup" aria-label="Theme">
            <button role="radio" aria-checked={theme !== 'dark'} className={theme !== 'dark' ? 'on' : ''} onClick={() => theme === 'dark' && toggleTheme()}><Sun size={16} /> Light</button>
            <button role="radio" aria-checked={theme === 'dark'} className={theme === 'dark' ? 'on' : ''} onClick={() => theme !== 'dark' && toggleTheme()}><Moon size={16} /> Dark</button>
          </div>
        </section>
      </div>
    </Layout>
  );
}
