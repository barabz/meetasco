/* Dependency-free SVG charts for the admin pages. Colours come from CSS tokens. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { compact } from './insightsData';

const PALETTE = ['var(--ch-1)', 'var(--ch-2)', 'var(--ch-3)', 'var(--ch-4)', 'var(--ch-5)', 'var(--ch-6)'];
const fmtDay = (iso: string) => format(parseISO(iso), 'MMM d');

export function RangePills({ days, setDays, options = [7, 30, 90, 180] }: { days: number; setDays: (d: number) => void; options?: number[] }) {
  return (
    <div className="adm-pills" role="group" aria-label="Date range">
      {options.map((d) => <button key={d} className={`adm-pill${days === d ? ' is-on' : ''}`} onClick={() => setDays(d)}>{d}d</button>)}
    </div>
  );
}

/* ── containers ────────────────────────────────────────────────────────── */
export function Panel({ title, sub, action, children, className = '' }: { title: string; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`ins-panel ${className}`}>
      <header className="ins-panel-head">
        <div><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Delta({ cur, prev, invert = false }: { cur: number; prev: number | undefined; invert?: boolean }) {
  if (prev === undefined) return null;
  if (prev === 0 && cur === 0) return <span className="ins-delta flat"><Minus size={11} /> 0%</span>;
  const pct = prev === 0 ? 100 : Math.round(((cur - prev) / prev) * 100);
  const up = pct > 0;
  const good = invert ? !up : up;
  return <span className={`ins-delta ${pct === 0 ? 'flat' : good ? 'good' : 'bad'}`} title={`Previous period: ${prev}`}>{pct === 0 ? <Minus size={11} /> : up ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}{Math.abs(pct)}%</span>;
}

export function Kpi({ label, value, sub, prev, cur, series, icon, tone, invert }: {
  label: string; value: ReactNode; sub?: ReactNode; prev?: number; cur?: number; series?: number[]; icon?: ReactNode; tone?: 'warn' | 'good'; invert?: boolean;
}) {
  return (
    <div className={`ins-kpi${tone ? ` ins-kpi--${tone}` : ''}`}>
      <div className="ins-kpi-top">
        <span className="ins-kpi-label">{icon}{label}</span>
        {cur !== undefined && <Delta cur={cur} prev={prev} invert={invert} />}
      </div>
      <strong className="ins-kpi-value">{value}</strong>
      <div className="ins-kpi-foot">
        {sub && <small>{sub}</small>}
        {series && series.length > 1 && <Sparkline values={series} />}
      </div>
    </div>
  );
}

/* ── sparkline ─────────────────────────────────────────────────────────── */
export function Sparkline({ values, width = 92, height = 28 }: { values: number[]; width?: number; height?: number }) {
  const id = useId().replace(/:/g, '');
  const max = Math.max(1, ...values), min = Math.min(0, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 2 - ((v - min) / (max - min || 1)) * (height - 4)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return (
    <svg className="ins-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><linearGradient id={`sp${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--ch-1)" stopOpacity=".28" /><stop offset="1" stopColor="var(--ch-1)" stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L${width},${height} L0,${height} Z`} fill={`url(#sp${id})`} />
      <path d={d} fill="none" stroke="var(--ch-1)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/* ── area / line chart with hover ──────────────────────────────────────── */
export function AreaChart({ labels, series, height = 220, format: fmtVal = (n: number) => compact(n) }: {
  labels: string[]; series: { name: string; values: number[]; color?: string; dashed?: boolean }[]; height?: number; format?: (n: number) => string;
}) {
  const id = useId().replace(/:/g, '');
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const padL = 34, padB = 22, padT = 10, H = height;
  const n = labels.length;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const niceMax = (() => { const p = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / p) * p; })();
  const x = (i: number) => padL + (n <= 1 ? 0 : (i / (n - 1)) * (w - padL - 6));
  const y = (v: number) => padT + (1 - v / niceMax) * (H - padT - padB);
  const path = (vals: number[]) => vals.map((v, i) => {
    if (i === 0) return `M${x(0)},${y(v)}`;
    const cx = (x(i - 1) + x(i)) / 2;
    return `C${cx},${y(vals[i - 1])} ${cx},${y(v)} ${x(i)},${y(v)}`;
  }).join(' ');
  const ticks = [0, .25, .5, .75, 1].map((t) => niceMax * t);
  const every = Math.max(1, Math.ceil(n / 7));
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left - padL) / (w - padL - 6)) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };
  return (
    <div className="ins-area" ref={ref}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={series.map((s) => s.name).join(', ')}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={i} id={`ag${id}${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={s.color ?? PALETTE[i]} stopOpacity={i === 0 ? .22 : .1} />
              <stop offset="1" stopColor={s.color ?? PALETTE[i]} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - 6} y1={y(t)} y2={y(t)} className="ins-gridline" />
            <text x={padL - 8} y={y(t) + 3} className="ins-axis" textAnchor="end">{compact(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % every === 0 || i === n - 1) && <text key={l} x={x(i)} y={H - 6} className="ins-axis" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{fmtDay(l)}</text>)}
        {series.map((s, i) => (
          <g key={s.name}>
            {!s.dashed && <path d={`${path(s.values)} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#ag${id}${i})`} />}
            <path d={path(s.values)} fill="none" stroke={s.color ?? PALETTE[i]} strokeWidth={i === 0 ? 2.2 : 1.8} strokeDasharray={s.dashed ? '5 5' : undefined} strokeLinecap="round" className="ins-line" />
          </g>
        ))}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} className="ins-cursor" />
            {series.map((s, i) => <circle key={s.name} cx={x(hover)} cy={y(s.values[hover])} r="4" fill="var(--surface)" stroke={s.color ?? PALETTE[i]} strokeWidth="2" />)}
          </g>
        )}
      </svg>
      {hover !== null && (
        <div className="ins-tip" style={{ left: Math.min(x(hover) + 12, w - 170) }}>
          <b>{fmtDay(labels[hover])}</b>
          {series.map((s, i) => <span key={s.name}><i style={{ background: s.color ?? PALETTE[i] }} />{s.name}<em>{fmtVal(s.values[hover])}</em></span>)}
        </div>
      )}
      <div className="ins-legend">{series.map((s, i) => <span key={s.name}><i style={{ background: s.color ?? PALETTE[i] }} className={s.dashed ? 'dash' : ''} />{s.name}</span>)}</div>
    </div>
  );
}

/* ── vertical bars ─────────────────────────────────────────────────────── */
export function Bars({ values, labels, height = 150, color = 'var(--ch-1)', format: fmtVal = compact, dates = true }: {
  values: number[]; labels: string[]; height?: number; color?: string; format?: (n: number) => string; dates?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...values);
  const every = Math.max(1, Math.ceil(labels.length / 7));
  return (
    <div className="ins-bars" style={{ height }} onMouseLeave={() => setHover(null)}>
      <div className="ins-bars-plot">
        {values.map((v, i) => (
          <div key={i} className={`ins-bar${hover === i ? ' on' : ''}`} onMouseEnter={() => setHover(i)}>
            <span style={{ height: `${v ? Math.max(4, (v / max) * 100) : 2}%`, background: v ? color : undefined, animationDelay: `${Math.min(i, 40) * 12}ms` }} />
            {hover === i && <em className="ins-bar-tip">{dates ? fmtDay(labels[i]) : labels[i]} · {fmtVal(v)}</em>}
          </div>
        ))}
      </div>
      <div className="ins-bars-x">{labels.map((l, i) => <span key={i}>{(i % every === 0 || !dates) ? (dates ? fmtDay(l) : l) : ''}</span>)}</div>
    </div>
  );
}

/* ── donut ─────────────────────────────────────────────────────────────── */
export function Donut({ items, center, sub, size = 150, format: fmtVal = compact }: {
  items: { name: string; value: number; color?: string }[]; center?: ReactNode; sub?: string; size?: number; format?: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const total = items.reduce((s, i) => s + i.value, 0);
  const r = 42, c = 2 * Math.PI * r;
  const lens = items.map((it) => (total ? (it.value / total) * c : 0));
  const offs = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="ins-donut">
      <div className="ins-donut-ring" style={{ width: size, height: size }}>
        <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={items.map((i) => `${i.name} ${i.value}`).join(', ')}>
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="12" />
          {total > 0 && items.map((it, i) => {
            const len = lens[i];
            return <circle key={it.name} cx="50" cy="50" r={r} fill="none" stroke={it.color ?? PALETTE[i % PALETTE.length]} strokeWidth={hover === i ? 15 : 12}
              strokeDasharray={`${Math.max(0, len - 1.2)} ${c}`} strokeDashoffset={-offs[i]} transform="rotate(-90 50 50)" className="ins-seg"
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />;
          })}
        </svg>
        <div className="ins-donut-center">
          <strong>{hover !== null ? fmtVal(items[hover].value) : center ?? compact(total)}</strong>
          <small>{hover !== null ? items[hover].name : sub}</small>
        </div>
      </div>
      <ul className="ins-donut-legend">
        {items.map((it, i) => (
          <li key={it.name} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} className={hover === i ? 'on' : ''}>
            <i style={{ background: it.color ?? PALETTE[i % PALETTE.length] }} /><span>{it.name}</span>
            <em>{fmtVal(it.value)}</em><small>{total ? Math.round((it.value / total) * 100) : 0}%</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── horizontal bars ───────────────────────────────────────────────────── */
export function HBars({ items, format: fmtVal = compact, empty = 'Nothing yet.' }: {
  items: { label: ReactNode; value: number; color?: string; sub?: ReactNode; key?: string | number }[]; format?: (n: number) => string; empty?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <p className="ins-empty">{empty}</p>;
  return (
    <ul className="ins-hbars">
      {items.map((it, i) => (
        <li key={it.key ?? i}>
          <div className="ins-hbars-row"><span className="ins-hbars-label">{it.label}</span><b>{fmtVal(it.value)}</b></div>
          <div className="ins-hbars-track"><i style={{ width: `${(it.value / max) * 100}%`, background: it.color ?? 'var(--ch-1)', animationDelay: `${i * 50}ms` }} /></div>
          {it.sub && <small>{it.sub}</small>}
        </li>
      ))}
    </ul>
  );
}

/* ── stacked single bar ────────────────────────────────────────────────── */
export function StackBar({ items }: { items: { name: string; value: number; color?: string }[] }) {
  const total = items.reduce((s, i) => s + i.value, 0) || 1;
  return (
    <div className="ins-stack">
      <div className="ins-stack-bar">
        {items.map((it, i) => it.value > 0 && <i key={it.name} style={{ width: `${(it.value / total) * 100}%`, background: it.color ?? PALETTE[i % PALETTE.length] }} title={`${it.name}: ${it.value}`} />)}
      </div>
      <div className="ins-stack-legend">
        {items.map((it, i) => <span key={it.name}><i style={{ background: it.color ?? PALETTE[i % PALETTE.length] }} />{it.name}<b>{it.value}</b></span>)}
      </div>
    </div>
  );
}

/* ── weekday × hour heatmap ────────────────────────────────────────────── */
export function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(1, ...grid.flat());
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const [tip, setTip] = useState<string | null>(null);
  return (
    <div className="ins-heat">
      <div className="ins-heat-grid">
        {grid.map((row, d) => (
          <div key={d} className="ins-heat-row">
            <span className="ins-heat-day">{days[d]}</span>
            {row.map((v, h) => (
              <i key={h} style={{ opacity: v ? 0.18 + 0.82 * (v / max) : 1 }} className={v ? 'v' : ''}
                onMouseEnter={() => setTip(`${days[d]} ${h}:00 · ${v} event${v === 1 ? '' : 's'}`)} onMouseLeave={() => setTip(null)} />
            ))}
          </div>
        ))}
        <div className="ins-heat-row ins-heat-hours"><span className="ins-heat-day" />{Array.from({ length: 24 }, (_, h) => <em key={h}>{h % 3 === 0 ? h : ''}</em>)}</div>
      </div>
      <div className="ins-heat-foot"><span>{tip ?? 'Hover a cell for details'}</span><span className="ins-heat-scale">Less <i /><i /><i /><i /> More</span></div>
    </div>
  );
}

