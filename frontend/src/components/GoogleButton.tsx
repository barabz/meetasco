import { useEffect, useRef, useState } from 'react';
import api from '../api/client';
import type { User } from '../types';

interface GoogleCredential { credential?: string }
interface GoogleId {
  accounts: { id: {
    initialize: (o: { client_id: string; callback: (r: GoogleCredential) => void; ux_mode?: string; auto_select?: boolean; context?: string }) => void;
    renderButton: (el: HTMLElement, o: Record<string, unknown>) => void;
  } };
}
declare global { interface Window { google?: GoogleId } }

const SCRIPT = 'https://accounts.google.com/gsi/client';
let loading: Promise<void> | null = null;
function loadGoogle(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!loading) {
    loading = afterPageLoad().then(() => new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT; s.async = true; s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => { loading = null; reject(new Error('Google sign-in could not load')); };
      document.head.appendChild(s);
    }));
  }
  return loading;
}

/** Google's script is large (~170 KB with its frame), so fetch it only once our own page has finished loading. */
function afterPageLoad(): Promise<void> {
  return new Promise((resolve) => {
    const idle = () => ('requestIdleCallback' in window
      ? window.requestIdleCallback(() => resolve(), { timeout: 1500 })
      : setTimeout(resolve, 200));
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  });
}

/** "Sign in / up with Google". Google returns a signed ID token; our server checks it and signs the person in. */
export default function GoogleButton({ clientId, mode, onSuccess, onError }: {
  clientId: string; mode: 'login' | 'register';
  onSuccess: (data: { access_token: string; user: User }) => void;
  onError: (message: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const cb = useRef({ onSuccess, onError });
  useEffect(() => { cb.current = { onSuccess, onError }; });

  useEffect(() => {
    let alive = true;
    loadGoogle().then(() => {
      if (!alive || !ref.current || !window.google) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        context: mode === 'register' ? 'signup' : 'signin',
        callback: async (r) => {
          if (!r.credential) { cb.current.onError('Google sign-in was cancelled.'); return; }
          setBusy(true);
          try {
            const { data } = await api.post('/api/auth/google', { credential: r.credential });
            cb.current.onSuccess(data);
          } catch (e) {
            const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
            cb.current.onError(typeof d === 'string' ? d : 'Google sign-in failed. Please try again.');
          } finally { setBusy(false); }
        },
      });
      ref.current.innerHTML = '';
      window.google.accounts.id.renderButton(ref.current, {
        type: 'standard', theme: 'outline', size: 'large', shape: 'pill', logo_alignment: 'center',
        text: mode === 'register' ? 'signup_with' : 'signin_with', width: ref.current.offsetWidth || 320, locale: 'en',
      });
    }).catch(() => alive && cb.current.onError('Google sign-in is unavailable right now.'));
    return () => { alive = false; };
  }, [clientId, mode]);

  return <div className={`login-google${busy ? ' is-busy' : ''}`} ref={ref} aria-busy={busy} />;
}
