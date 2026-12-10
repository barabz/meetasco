import { useEffect, useRef, useState } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { Home, Calendar, Users, Sun, Moon, LayoutGrid, Sparkles, MessageSquareHeart } from 'lucide-react';
import api from '../api/client';
import { ADMIN_TABS } from '../pages/admin/nav';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import Logo from './Logo';
import BoardsPanel from './BoardsPanel';

const link = ({ isActive }: { isActive: boolean }) => `rail-link${isActive ? ' active' : ''}`;

/** Icon rail that widens on hover/focus to show labels (overlays the page, no layout shift). */
export default function Sidebar() {
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { pathname } = useLocation();
  const [boardsOpen, setBoardsOpen] = useState(false);
  const [pending, setPending] = useState(0);
  const isStaff = !!(user?.is_admin || user?.is_support);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setBoardsOpen(false); }, [pathname]);
  // pending limit requests badge for staff
  useEffect(() => {
    if (!isStaff) return;
    let alive = true;
    api.get<{ pending_requests?: number }>('/api/admin/stats').then((r) => { if (alive) setPending(r.data.pending_requests ?? 0); }).catch(() => {});
    return () => { alive = false; };
  }, [isStaff, pathname]);
  useEffect(() => {
    if (!boardsOpen) return;
    const onDown = (e: MouseEvent) => { if (!hostRef.current?.contains(e.target as Node)) setBoardsOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setBoardsOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [boardsOpen]);

  return (
    <div className="rail-host" ref={hostRef}>
      <aside className="rail" aria-label="Main navigation">
        <Link to="/" className="rail-brand" aria-label="meetasco home">
          <span className="rail-logo"><Logo variant="mark" /></span>
          <span className="rail-label rail-brand-word"><Logo /></span>
        </Link>
        <nav className="rail-nav">
          <NavLink to="/" end className={link}><Home size={19} /><span className="rail-label">Home</span></NavLink>
          <button className={`rail-link${boardsOpen || pathname.startsWith('/boards/') ? ' active' : ''}`} onClick={() => setBoardsOpen((v) => !v)} aria-expanded={boardsOpen} aria-label="Boards">
            <LayoutGrid size={19} /><span className="rail-label">Boards</span>
          </button>
          <NavLink to="/calendar" className={link}><Calendar size={19} /><span className="rail-label">Calendar</span></NavLink>
          <NavLink to="/members" className={link}><Users size={19} /><span className="rail-label">Members</span></NavLink>
          <NavLink to="/billing" className={link}><Sparkles size={19} /><span className="rail-label">Plan &amp; billing</span></NavLink>
          <NavLink to="/feedback" className={link}><MessageSquareHeart size={19} /><span className="rail-label">Feedback</span></NavLink>
          {isStaff && (
            <div className="rail-group" role="group" aria-label="Admin">
              <span className="rail-section"><span className="rail-label">Admin</span></span>
              {ADMIN_TABS.map((t) => {
                const active = pathname === `/admin/${t.key}` || (t.key === 'overview' && pathname === '/admin');
                return (
                  <Link key={t.key} to={`/admin/${t.key}`} className={`rail-link${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined}>
                    <t.icon size={18} /><span className="rail-label">{t.label}</span>
                    {t.key === 'requests' && pending > 0 && <b className="rail-badge" aria-label={`${pending} pending`}>{pending}</b>}
                  </Link>
                );
              })}
            </div>
          )}
        </nav>
        <div className="rail-foot">
          <button className="rail-link" onClick={toggleTheme} aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}>
            <span className="rail-theme-icon" key={theme}>{theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}</span>
            <span className="rail-label">{theme === 'light' ? 'Dark mode' : 'Light mode'}</span>
          </button>
        </div>
      </aside>
      {boardsOpen && (
        <div className="boards-flyout">
          <BoardsPanel onHide={() => setBoardsOpen(false)} />
        </div>
      )}
    </div>
  );
}
