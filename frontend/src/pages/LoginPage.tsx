import { useId, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Loader2, Moon, Sun, ArrowRight, CalendarDays, Users, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import api from '../api/client';
import Logo from '../components/Logo';

const DEMO_ACCOUNTS = [
  { username: 'admin',    password: 'admin123',    role: 'Board owner' },
  { username: 'john',     password: 'john123',     role: 'Member' },
  { username: 'jane',     password: 'jane123',     role: 'Member' },
  { username: 'sysadmin', password: 'sysadmin123', role: 'System admin' },
];

function BoardPreview() {
  return (
    <div className="login-preview" aria-hidden="true">
      <div className="lp-col">
        <div className="lp-col-title">To do <span>3</span></div>
        <div className="lp-card"><i className="lp-chip lp-chip--clay" /><b>Audit existing site</b><div className="lp-meta"><u>Dec 9</u><s style={{ background: '#4e7c5e' }}>J</s></div></div>
        <div className="lp-card"><i className="lp-chip lp-chip--blue" /><b>Set up staging</b><div className="lp-meta"><u>Dec 12</u><s style={{ background: '#5a90a8' }}>A</s></div></div>
        <div className="lp-card lp-card--ghost" />
      </div>
      <div className="lp-col">
        <div className="lp-col-title">In progress <span>2</span></div>
        <div className="lp-card lp-card--lift"><i className="lp-chip lp-chip--clay" /><i className="lp-chip lp-chip--green" /><b>Homepage hero section</b><div className="lp-meta"><u className="lp-due">Tomorrow</u><s style={{ background: '#d97757' }}>J</s></div></div>
        <div className="lp-card"><i className="lp-chip lp-chip--blue" /><b>Navigation redesign</b><div className="lp-meta"><u>Dec 14</u><s style={{ background: '#7b8c60' }}>M</s></div></div>
      </div>
      <div className="lp-col lp-col--done">
        <div className="lp-col-title">Done <span>4</span></div>
        <div className="lp-card"><i className="lp-chip lp-chip--green" /><b>Kick-off & brief</b><div className="lp-meta"><u>Completed</u><s style={{ background: '#4e7c5e' }}>A</s></div></div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  const { login } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const uid = useId();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'login' | 'register'>(params.get('mode') === 'register' ? 'register' : 'login');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [form, setForm] = useState({
    username: '',
    password: '',
    email: '',
    full_name: '',
  });

  const isLogin = mode === 'login';
  const errorId = `${uid}-error`;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));
    if (error) setError('');
  };

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError('');
    setShowPassword(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = isLogin ? '/api/auth/login' : '/api/auth/register';
      const { data } = await api.post(endpoint, form);
      login(data.access_token, data.user);
      navigate('/');
    } catch (err: any) {
      const status = err.response?.status;
      const detail = err.response?.data?.detail;
      setError(
        status === 401 && isLogin
          ? 'Incorrect username or password. Please try again.'
          : typeof detail === 'string'
          ? detail
          : status
            ? 'Something went wrong. Please check your details and try again.'
            : "Can't reach the server. Check your connection and try again."
      );
    } finally {
      setLoading(false);
    }
  };

  const field = (name: string) => ({
    id: `${uid}-${name}`,
    name,
    value: form[name as keyof typeof form],
    onChange: handleChange,
    required: true,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  });

  return (
    <div className="login">
      <aside className="login-brand">
        <div className="login-brand-top">
          <div className="login-logo">
            <Logo />
          </div>
        </div>

        <div className="login-brand-body">
          <h2>Plan the work.<br />Move it forward.</h2>
          <p>One shared board for every project. Lists, cards, deadlines and the people responsible for them.</p>
          <BoardPreview />
        </div>

        <ul className="login-points">
          <li><CalendarDays size={15} aria-hidden="true" /> Deadlines at a glance</li>
          <li><Users size={15} aria-hidden="true" /> Invite your team</li>
          <li><ShieldCheck size={15} aria-hidden="true" /> Roles and permissions</li>
        </ul>
      </aside>

      <main className="login-main">
        <button
          type="button"
          className="login-theme"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>

        <div className="login-panel">
          <div className="login-logo login-logo--mobile">
            <Logo />
          </div>

          <h1 className="login-title">{isLogin ? 'Welcome back' : 'Create your account'}</h1>
          <p className="login-subtitle">
            {isLogin ? 'Sign in to pick up where you left off.' : 'Set up your workspace in a minute.'}
          </p>

          <form onSubmit={handleSubmit} className="login-form">
            {!isLogin && (
              <>
                <div className="login-field">
                  <label htmlFor={`${uid}-full_name`}>Full name</label>
                  <input {...field('full_name')} placeholder="Jane Doe" autoComplete="name" />
                </div>
                <div className="login-field">
                  <label htmlFor={`${uid}-email`}>Email</label>
                  <input {...field('email')} type="email" placeholder="you@company.com" autoComplete="email" />
                </div>
              </>
            )}

            <div className="login-field">
              <label htmlFor={`${uid}-username`}>Username</label>
              <input
                {...field('username')}
                placeholder="Your username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
              />
            </div>

            <div className="login-field">
              <label htmlFor={`${uid}-password`}>Password</label>
              <div className="login-password">
                <input
                  {...field('password')}
                  type={showPassword ? 'text' : 'password'}
                  placeholder={isLogin ? 'Your password' : 'Create a password'}
                  autoComplete={isLogin ? 'current-password' : 'new-password'}
                />
                <button
                  type="button"
                  className="login-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div id={errorId} role="alert" className={`login-error${error ? ' login-error--show' : ''}`}>
              {error}
            </div>

            <button className="login-submit" type="submit" disabled={loading}>
              {loading ? (
                <><Loader2 size={16} className="login-spin" aria-hidden="true" /> {isLogin ? 'Signing in…' : 'Creating account…'}</>
              ) : (
                <>{isLogin ? 'Sign in' : 'Create account'} <ArrowRight size={16} aria-hidden="true" /></>
              )}
            </button>
          </form>

          <p className="login-switch">
            {isLogin ? "New to meetasco?" : 'Already have an account?'}{' '}
            <button type="button" className="login-link" onClick={() => switchMode(isLogin ? 'register' : 'login')}>
              {isLogin ? 'Create an account' : 'Sign in'}
            </button>
          </p>

          {isLogin && (
            <section className="login-demo" aria-labelledby={`${uid}-demo`}>
              <h2 id={`${uid}-demo`}>Demo accounts</h2>
              <div className="login-demo-list">
                {DEMO_ACCOUNTS.map((a) => (
                  <button
                    key={a.username}
                    type="button"
                    className="login-demo-btn"
                    onClick={() => { setForm((f) => ({ ...f, username: a.username, password: a.password })); setError(''); }}
                  >
                    <strong>{a.username}</strong>
                    <span>{a.role}</span>
                  </button>
                ))}
              </div>
              <p className="login-demo-note">Tap one to fill the form, then sign in.</p>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
