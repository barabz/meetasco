import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Loader2, Moon, Sun, ArrowLeft, CalendarDays, Users, ShieldCheck, Check, X } from 'lucide-react';
import GoogleButton from '../components/GoogleButton';
import { passwordRules } from '../utils/password';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { afterLoginPath } from '../utils/afterLogin';
import api from '../api/client';
import Logo from '../components/Logo';


const USERNAME_RE = /^[A-Za-z0-9._-]{3,30}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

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
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [minLen, setMinLen] = useState(12);
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  useEffect(() => {
    api.get('/api/public/settings').then(({ data }) => {
      setMinLen(Math.max(12, Number(data.min_password_length) || 12));
      setGoogleClientId(data.google_client_id || null);
    }).catch(() => {});
  }, []);

  const [form, setForm] = useState({
    username: '',
    password: '',
    email: '',
    first_name: '',
    last_name: '',
    confirm_password: '',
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
    setTouched({});
  };

  const rules = passwordRules(form.password, form.username, minLen);
  const pwOk = rules.every((r) => r.ok);
  const strength = rules.filter((r) => r.ok).length;
  const fieldErrors: Record<string, string> = isLogin ? {} : {
    first_name: !form.first_name.trim() ? 'Enter your first name.' : form.first_name.trim().length > 50 ? 'Keep it under 50 characters.' : '',
    last_name: !form.last_name.trim() ? 'Enter your last name.' : form.last_name.trim().length > 50 ? 'Keep it under 50 characters.' : '',
    email: !EMAIL_RE.test(form.email.trim()) ? 'Enter a valid email, like you@company.com.' : '',
    username: !USERNAME_RE.test(form.username.trim()) ? '3–30 characters: letters, numbers, dots, dashes or underscores.' : '',
    password: !pwOk ? 'Your password doesn’t meet all the rules yet.' : '',
    confirm_password: !form.confirm_password ? 'Type your password again.' : form.confirm_password !== form.password ? 'The passwords don’t match.' : '',
  };
  const showErr = (name: string) => (touched[name] ? fieldErrors[name] : '');
  const blur = (name: string) => () => setTouched((t) => ({ ...t, [name]: true }));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (isLogin && (!form.username.trim() || !form.password)) {
      setError('Enter your username and password.');
      return;
    }
    if (!isLogin) {
      const bad = Object.keys(fieldErrors).filter((k) => fieldErrors[k]);
      if (bad.length) {
        setTouched({ first_name: true, last_name: true, email: true, username: true, password: true, confirm_password: true });
        setError('Please fix the highlighted fields.');
        document.getElementById(`${uid}-${bad[0]}`)?.focus();
        return;
      }
    }
    setLoading(true);
    try {
      const endpoint = isLogin ? '/api/auth/login' : '/api/auth/register';
      const body = isLogin
        ? { username: form.username.trim(), password: form.password }
        : {
            username: form.username.trim(), email: form.email.trim(), password: form.password, confirm_password: form.confirm_password,
            first_name: form.first_name.trim(), last_name: form.last_name.trim(),
            full_name: `${form.first_name.trim()} ${form.last_name.trim()}`,
          };
      const { data } = await api.post(endpoint, body);
      login(data.access_token, data.user);
      navigate(afterLoginPath());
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
    onBlur: blur(name),
    required: true,
    'aria-invalid': showErr(name) || (isLogin && error) ? true : undefined,
    'aria-describedby': showErr(name) ? `${uid}-${name}-err` : error ? errorId : undefined,
  });
  const fieldErr = (name: string) => showErr(name) ? <p id={`${uid}-${name}-err`} className="login-field-err">{showErr(name)}</p> : null;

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
        <Link to="/welcome" className="login-back"><ArrowLeft size={16} aria-hidden="true" /> Back to home</Link>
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

          <form onSubmit={handleSubmit} className="login-form" noValidate>
            {!isLogin && (
              <>
                <div className="login-name-row">
                  <div className="login-field">
                    <label htmlFor={`${uid}-first_name`}>First name</label>
                    <input {...field('first_name')} placeholder="Jane" autoComplete="given-name" maxLength={50} />
                    {fieldErr('first_name')}
                  </div>
                  <div className="login-field">
                    <label htmlFor={`${uid}-last_name`}>Last name</label>
                    <input {...field('last_name')} placeholder="Doe" autoComplete="family-name" maxLength={50} />
                    {fieldErr('last_name')}
                  </div>
                </div>
                <div className="login-field">
                  <label htmlFor={`${uid}-email`}>Email</label>
                  <input {...field('email')} type="email" placeholder="you@company.com" autoComplete="email" />
                  {fieldErr('email')}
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
              {fieldErr('username')}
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
              {!isLogin && (form.password || touched.password) && (
                <div className="login-pw-help" id={`${uid}-pw-rules`}>
                  <div className={`login-strength login-strength--${strength <= 3 ? 'weak' : strength <= 5 ? 'ok' : 'strong'}`} aria-hidden="true">
                    {rules.map((r, i) => <i key={r.key} className={i < strength ? 'on' : ''} />)}
                  </div>
                  <ul className="login-rules" aria-label="Password rules">
                    {rules.map((r) => (
                      <li key={r.key} className={r.ok ? 'ok' : ''}>
                        {r.ok ? <Check size={13} aria-hidden="true" /> : <X size={13} aria-hidden="true" />}
                        {r.label}<span className="sr-only">{r.ok ? ' (done)' : ' (missing)'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {!isLogin && (
              <div className="login-field">
                <label htmlFor={`${uid}-confirm_password`}>Confirm password</label>
                <input
                  {...field('confirm_password')}
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Type it again"
                  autoComplete="new-password"
                />
                {form.confirm_password && form.confirm_password === form.password && !showErr('confirm_password')
                  ? <p className="login-field-ok"><Check size={13} /> Passwords match</p>
                  : fieldErr('confirm_password')}
              </div>
            )}

            <div id={errorId} role="alert" className={`login-error${error ? ' login-error--show' : ''}`}>
              {error}
            </div>

            <button className="login-submit" type="submit" disabled={loading}>
              {loading ? (
                <><Loader2 size={16} className="login-spin" aria-hidden="true" /> {isLogin ? 'Signing in…' : 'Creating account…'}</>
              ) : (
                isLogin ? 'Sign in' : 'Create account'
              )}
            </button>
          </form>

          {googleClientId && (
            <>
              <div className="login-or"><span>or</span></div>
              <GoogleButton clientId={googleClientId} mode={mode}
                onSuccess={(data) => { login(data.access_token, data.user); navigate(afterLoginPath()); }}
                onError={(m) => setError(m)} />
            </>
          )}

          <p className="login-switch">
            {isLogin ? "New to meetasco?" : 'Already have an account?'}{' '}
            <button type="button" className="login-link" onClick={() => switchMode(isLogin ? 'register' : 'login')}>
              {isLogin ? 'Create an account' : 'Sign in'}
            </button>
          </p>

        </div>
      </main>
    </div>
  );
}
