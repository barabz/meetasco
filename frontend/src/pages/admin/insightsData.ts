/* Shared data + formatters for the admin insight pages. */
import { useCallback, useEffect, useState } from 'react';
import api from '../../api/client';

export const compact = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n)));
export const bytes = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`);

/* ── data hook: one insights payload shared by every admin page ─────────── */
export interface Insights {
  days: number; labels: string[];
  series: Record<'signups' | 'logins' | 'failed_logins' | 'boards' | 'cards' | 'completed' | 'activity' | 'comments' | 'uploads' | 'revenue' | 'admin_actions', number[]>;
  totals: Record<string, number>; prev: Record<string, number>;
  users: { total: number; active: number; suspended: number; admins: number; support: number; pro: number; free: number; new_in_range: number; active_7d: number; active_30d: number; never_logged_in: number; custom_limit: number;
    top: { user_id: number; name: string; events: number }[]; recent: { id: number; name: string; username: string; created_at: string; color: string }[]; cumulative: number[] };
  boards: { total: number; live: number; archived: number; at_limit: number; near_limit: number; avg_members: number; avg_cards: number; stale: number;
    size_buckets: { label: string; count: number }[]; card_buckets: { label: string; count: number }[];
    top: { board_id: number; title: string; color: string; events: number; cards: number; members: number; done_pct: number }[] };
  cards: { total: number; open: number; completed: number; archived: number; overdue: number; due_week: number; no_deadline: number; unassigned: number; completion_rate: number;
    by_priority: { name: string; color: string; count: number }[]; by_stage: { name: string; count: number }[] };
  activity: { by_group: { name: string; count: number }[]; top_actions: { name: string; count: number }[]; heatmap: number[][]; busiest_day: string | null; busiest_hour: number | null };
  requests: { total: number; pending: number; approved: number; denied: number; approval_rate: number | null; avg_hours: number | null; series: number[]; oldest_pending: string | null };
  storage: { total_bytes: number; files: number; avg_bytes: number; by_type: { name: string; bytes: number; files: number }[]; bytes_series: number[]; uploaders: number };
  payments: { revenue_total: number; revenue_range: number; paid: number; pending: number; price: number; conversion: number; configured: boolean; test_mode: boolean };
  security: { logins: number; failed: number; fail_rate: number; by_group: { name: string; count: number }[]; top_actors: { name: string; count: number }[]; recent: { at: string; action: string; actor: string }[] };
}

const cache = new Map<number, Insights>();
const RANGE_KEY = 'taskboard_admin_range';

export function useInsights() {
  const [days, setDaysState] = useState<number>(() => Number(localStorage.getItem(RANGE_KEY)) || 30);
  const [data, setData] = useState<Insights | null>(() => cache.get(Number(localStorage.getItem(RANGE_KEY)) || 30) ?? null);
  const [error, setError] = useState(false);
  const load = useCallback((d: number, fresh = false) => {
    api.get<Insights>(`/api/admin/insights?days=${d}${fresh ? '&fresh=1' : ''}`)
      .then((r) => { cache.set(d, r.data); setData(r.data); setError(false); })
      .catch(() => setError(true));
  }, []);
  useEffect(() => { load(days); }, [days, load]);
  const setDays = (d: number) => { localStorage.setItem(RANGE_KEY, String(d)); setData(cache.get(d) ?? null); setDaysState(d); };
  return { data, days, setDays, error, refresh: () => load(days, true) };
}

