import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Check, Sparkles, Infinity as InfinityIcon, Users, Link2, CreditCard, Wallet, Smartphone, QrCode,
  ShieldCheck, Loader2, RefreshCw, CircleAlert, CircleCheck, Receipt, ExternalLink,
} from 'lucide-react';
import { format, parseISO, differenceInCalendarDays } from 'date-fns';
import Layout from '../components/Layout';
import api from '../api/client';
import Loader from '../components/Loader';

interface BoardUse { id: number; title: string; color: string; used: number; limit: number | null }
interface Payment {
  id: number; reference: string; status: 'pending' | 'paid' | 'expired' | 'failed'; amount: number; currency: string;
  method: string | null; created_at: string; paid_at: string | null; period_start: string | null; period_end: string | null;
}
interface Billing {
  is_pro: boolean; via_admin: boolean; pro_until: string | null; price_php: number; period_days: number;
  free_limit: number; configured: boolean; test_mode: boolean; boards: BoardUse[]; payments: Payment[];
}

const peso = (centavos: number) => `₱${(centavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
const fmt = (iso: string | null) => (iso ? format(parseISO(iso), 'MMM d, yyyy') : '—');
const errMsg = (e: unknown, fb: string) =>
  (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;

export default function BillingPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Billing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ kind: 'paid' | 'pending' | 'cancelled' | 'expired'; until?: string | null } | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(() => api.get<Billing>('/api/billing').then((r) => setData(r.data)), []);

  const verify = useCallback(async (ref: string, quiet = false) => {
    setChecking(true);
    try {
      const { data: v } = await api.post<{ payment: Payment; billing: Billing }>(`/api/billing/verify?ref=${encodeURIComponent(ref)}`);
      setData(v.billing);
      if (v.payment.status === 'paid') setResult({ kind: 'paid', until: v.billing.pro_until });
      else if (v.payment.status === 'expired') setResult({ kind: 'expired' });
      else if (!quiet) setResult({ kind: 'pending' });
    } catch (e) { setError(errMsg(e, 'Could not check the payment with PayMongo')); }
    finally { setChecking(false); }
  }, []);

  // Coming back from PayMongo
  useEffect(() => {
    const state = params.get('checkout');
    const ref = params.get('ref');
    load().then(() => {
      if (ref && state === 'success') verify(ref);
      else if (ref && state === 'cancelled') { setResult({ kind: 'cancelled' }); verify(ref, true); }
    });
    if (state) { params.delete('checkout'); setParams(params, { replace: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkout = async () => {
    setBusy(true); setError('');
    try {
      const { data: c } = await api.post<{ checkout_url: string; reference: string }>('/api/billing/checkout');
      sessionStorage.setItem('meetasco_last_ref', c.reference);
      window.location.href = c.checkout_url;   // PayMongo hosted checkout
    } catch (e) {
      setError(errMsg(e, 'Could not start checkout'));
      setBusy(false);
    }
  };

  if (!data) return <Layout><div className="billing-page"><Loader size="lg" label="Loading your plan" /></div></Layout>;

  const daysLeft = data.pro_until ? Math.max(0, differenceInCalendarDays(parseISO(data.pro_until), new Date())) : 0;
  const pendingRef = data.payments.find((p) => p.status === 'pending')?.reference;
  const fullBoards = data.boards.filter((b) => b.limit !== null && b.used >= b.limit).length;

  return (
    <Layout>
      <div className="billing-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Plan &amp; billing</h1>
            <p className="page-sub">Inviting is always free and unlimited. Pro removes the collaborator cap on every board you own.</p>
          </div>
          {data.is_pro && !data.via_admin && <span className="plan-pill plan-pill--pro"><Sparkles size={14} /> Pro · {daysLeft} day{daysLeft === 1 ? '' : 's'} left</span>}
          {data.via_admin && <span className="plan-pill plan-pill--pro"><ShieldCheck size={14} /> Unlimited (system admin)</span>}
        </div>

        {result && (
          <div className={`bill-result bill-result--${result.kind}`} role="status">
            {result.kind === 'paid' && <><CircleCheck size={20} /><div><strong>Payment received, welcome to Pro!</strong><span>Unlimited collaborators on all your boards until {fmt(result.until ?? null)}.</span></div></>}
            {result.kind === 'pending' && <><Loader2 size={20} className="spin" /><div><strong>Waiting for PayMongo to confirm your payment…</strong><span>This usually takes a few seconds.</span></div>
              {pendingRef && <button className="btn-ghost btn-sm" onClick={() => verify(pendingRef)} disabled={checking}><RefreshCw size={13} /> Check again</button>}</>}
            {result.kind === 'cancelled' && <><CircleAlert size={20} /><div><strong>Checkout cancelled</strong><span>No payment was taken. You can try again any time.</span></div></>}
            {result.kind === 'expired' && <><CircleAlert size={20} /><div><strong>That checkout expired</strong><span>Start a new one below.</span></div></>}
          </div>
        )}
        {error && <div className="bill-result bill-result--error" role="alert"><CircleAlert size={20} /><div><strong>Something went wrong</strong><span>{error}</span></div></div>}

        <div className="plans">
          <section className={`plan${!data.is_pro ? ' plan--current' : ''}`}>
            <header>
              <h2>Free</h2>
              {!data.is_pro && <span className="plan-tag">Current plan</span>}
            </header>
            <p className="plan-price"><strong>₱0</strong></p>
            <ul>
              <li><Check size={15} /> All board features</li>
              <li><Link2 size={15} /> Unlimited invite links</li>
              <li><Users size={15} /> Up to {data.free_limit} collaborators per board</li>
            </ul>
          </section>

          <section className={`plan plan--pro${data.is_pro ? ' plan--current' : ''}`}>
            <div className="plan-glow" aria-hidden="true" />
            <header>
              <h2><Sparkles size={18} /> Pro</h2>
              {data.is_pro ? <span className="plan-tag">Active{data.pro_until && !data.via_admin ? ` until ${fmt(data.pro_until)}` : ''}</span> : <span className="plan-tag plan-tag--hot">Recommended</span>}
            </header>
            <p className="plan-price"><strong>₱{data.price_php.toLocaleString('en-PH')}</strong><span> / {data.period_days} days</span></p>
            <ul>
              <li><Check size={15} /> Everything in Free</li>
              <li><InfinityIcon size={15} /> <b>Unlimited collaborators</b> on every board you own</li>
              <li><Check size={15} /> Covers boards you create later, too</li>
              <li><Check size={15} /> No auto-charge: renew when you need it</li>
            </ul>
            {!data.via_admin && (
              <button className="btn-primary plan-cta" onClick={checkout} disabled={busy || !data.configured}>
                {busy ? <><Loader2 size={15} className="spin" /> Opening PayMongo…</>
                  : data.is_pro ? <>Add {data.period_days} more days</> : <>Upgrade to Pro</>}
              </button>
            )}
            {!data.configured && <p className="plan-note">Payments aren't set up on this server yet. An admin needs to add the PayMongo key.</p>}
            <div className="pay-methods" aria-label="Payment methods">
              <span><CreditCard size={13} /> Card</span><span><Wallet size={13} /> GCash</span>
              <span><Smartphone size={13} /> Maya</span><span><Wallet size={13} /> GrabPay</span><span><QrCode size={13} /> QR Ph</span>
            </div>
            <p className="plan-secure"><ShieldCheck size={13} /> Secure checkout by PayMongo{data.test_mode ? ' · test mode, no real money is charged' : ''}</p>
          </section>
        </div>

        {data.boards.length > 0 && (
          <section className="panel bill-boards">
            <header className="panel-head">
              <div><h3>Your boards</h3><p className="panel-sub">{data.is_pro ? 'All of these have unlimited room.' : fullBoards ? `${fullBoards} board${fullBoards === 1 ? ' is' : 's are'} full.` : 'Collaborators per board (owner not counted).'}</p></div>
            </header>
            <ul className="bill-board-list">
              {data.boards.map((b) => {
                const pct = b.limit ? Math.min(100, (b.used / b.limit) * 100) : 100;
                return (
                  <li key={b.id}>
                    <button onClick={() => navigate(`/boards/${b.id}`)}>
                      <span className="bp-dot" style={{ background: b.color }} />
                      <span className="bill-board-name">{b.title}</span>
                      <span className={`bill-meter${b.limit === null ? ' is-unl' : pct >= 100 ? ' is-full' : ''}`}><i style={{ width: `${pct}%` }} /></span>
                      <span className="bill-count">{b.limit === null ? <><InfinityIcon size={13} /> {b.used}</> : `${b.used} / ${b.limit}`}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="panel">
          <header className="panel-head"><div><h3><Receipt size={15} /> Payment history</h3><p className="panel-sub">PayMongo also emails a receipt for each payment.</p></div></header>
          {data.payments.length === 0 ? <p className="panel-empty">No payments yet.</p> : (
            <div className="admin-table-wrap">
              <table className="admin-table bill-table">
                <thead><tr><th>Date</th><th>Reference</th><th>Amount</th><th>Method</th><th>Covers</th><th>Status</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {data.payments.map((p) => (
                    <tr key={p.id}>
                      <td>{fmt(p.paid_at ?? p.created_at)}</td>
                      <td><code>{p.reference}</code></td>
                      <td>{peso(p.amount)}</td>
                      <td className="admin-muted">{p.method ?? '—'}</td>
                      <td className="admin-muted">{p.period_start ? `${fmt(p.period_start)} – ${fmt(p.period_end)}` : '—'}</td>
                      <td><span className={`chip ${p.status === 'paid' ? 'chip--good' : p.status === 'pending' ? 'chip--info' : 'chip--neutral'}`}>{p.status}</span></td>
                      <td>{p.status === 'pending' && <button className="btn-ghost btn-sm" onClick={() => verify(p.reference)} disabled={checking}><RefreshCw size={13} /> Check</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <p className="bill-foot"><ExternalLink size={12} /> You'll be taken to PayMongo's secure page to pay, then brought back here automatically.</p>
      </div>
    </Layout>
  );
}
