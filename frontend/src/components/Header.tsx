import { useState, useRef, useEffect } from 'react';
import { Search, LogOut, Settings, Activity, ClipboardList, X, Command, Sparkles } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Avatar from './Avatar';
import NotificationBell from './NotificationBell';
import Logo from './Logo';

export default function Header() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [search, setSearch] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) setDropdownOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape') setDropdownOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('mousedown', handleClick); document.removeEventListener('keydown', handleKey); };
  }, []);

  const handleLogout = () => {
    setDropdownOpen(false);
    // leave the protected page first, otherwise its guard bounces to /login
    navigate('/', { replace: true });
    logout();
  };

  return (
    <header className="topbar">
      <Link to="/" className="topbar-logo"><Logo /></Link>

      <div className="topbar-search">
        <Search size={15} className="topbar-search-icon" />
        <input
          ref={searchRef}
          placeholder="Search boards, cards…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search"
        />
        {search
          ? <button className="topbar-search-clear" onClick={() => setSearch('')} aria-label="Clear search"><X size={13} /></button>
          : <kbd className="topbar-kbd"><Command size={10} />K</kbd>}
      </div>

      <div className="topbar-right">
        <NotificationBell />
        <div className="header-user-wrap" ref={dropdownRef}>
          <button className="topbar-user" onClick={() => setDropdownOpen((v) => !v)} aria-haspopup="menu" aria-expanded={dropdownOpen}>
            <Avatar user={user} size="sm" />
            <span className="topbar-user-name">{user?.full_name?.split(' ')[0] ?? user?.username}</span>
          </button>

          {dropdownOpen && (
            <div className="user-dropdown" role="menu">
              <div className="user-dropdown-header">
                <Avatar user={user} size="md" />
                <div>
                  <p className="user-dropdown-name">{user?.full_name}</p>
                  <p className="user-dropdown-username">@{user?.username}</p>
                </div>
              </div>
              <div className="user-dropdown-divider" />
              <button className="user-dropdown-item" onClick={() => { setDropdownOpen(false); navigate('/billing'); }}><Sparkles size={15} /><span>Plan &amp; billing</span></button>
              <button className="user-dropdown-item" onClick={() => { setDropdownOpen(false); navigate('/settings'); }}><Settings size={15} /><span>Settings</span></button>
              <button className="user-dropdown-item" onClick={() => { setDropdownOpen(false); navigate('/activity'); }}><Activity size={15} /><span>Activity</span></button>
              <button className="user-dropdown-item" onClick={() => { setDropdownOpen(false); navigate('/tasks'); }}><ClipboardList size={15} /><span>Tasks History</span></button>
              <div className="user-dropdown-divider" />
              <button className="user-dropdown-item user-dropdown-item--danger" onClick={handleLogout}><LogOut size={15} /><span>Logout</span></button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
