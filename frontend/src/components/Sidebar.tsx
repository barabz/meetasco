import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Home, Calendar, Users, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface SidebarProps {
  collapsed?: boolean;
}

export default function Sidebar({ collapsed }: SidebarProps) {
  const [hovered, setHovered] = useState(false);
  const { user } = useAuth();
  const expanded = !collapsed || hovered;

  return (
    <div
      className={`sidebar-host${collapsed ? ' sidebar-host--collapsed' : ''}`}
      onMouseEnter={() => collapsed && setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <aside className={`sidebar${collapsed ? (hovered ? ' sidebar--expanded' : ' sidebar--collapsed') : ''}`}>
        <nav className="sidebar-nav">
          <NavLink to="/" end className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`} title="Home">
            <Home size={18} />
            {expanded && <span>Home</span>}
          </NavLink>
          <NavLink to="/calendar" className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`} title="Calendar">
            <Calendar size={18} />
            {expanded && <span>Calendar</span>}
          </NavLink>
          <NavLink to="/members" className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`} title="Members">
            <Users size={18} />
            {expanded && <span>Members</span>}
          </NavLink>
          {(user?.is_admin || user?.is_support) && (
            <NavLink to="/admin" className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`} title="Admin">
              <ShieldCheck size={18} />
              {expanded && <span>Admin</span>}
            </NavLink>
          )}
        </nav>
      </aside>
    </div>
  );
}
