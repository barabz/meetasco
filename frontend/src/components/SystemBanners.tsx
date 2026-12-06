import { useEffect, useState } from 'react';
import { Eye, Megaphone, TriangleAlert, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';

interface PublicSettings { announcement: string; announcement_level: 'info' | 'warning' }

/** Workspace announcement + the "viewing as" bar shown during admin impersonation. */
export default function SystemBanners() {
  const { user, impersonatingFrom, exitImpersonation } = useAuth();
  const navigate = useNavigate();
  const [cfg, setCfg] = useState<PublicSettings | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => sessionStorage.getItem('taskboard_banner_dismissed'));

  useEffect(() => {
    api.get<PublicSettings>('/api/public/settings').then(({ data }) => setCfg(data)).catch(() => undefined);
  }, []);

  const showNotice = !!cfg?.announcement && dismissed !== cfg.announcement;

  return (
    <>
      {impersonatingFrom && (
        <div className="sys-banner sys-banner--viewas" role="status">
          <Eye size={15} />
          <span>Viewing as <strong>{user?.full_name}</strong> (@{user?.username}). You're acting as this user.</span>
          <button onClick={() => { exitImpersonation(); navigate('/admin'); }}>Exit view</button>
        </div>
      )}
      {showNotice && cfg && (
        <div className={`sys-banner sys-banner--${cfg.announcement_level}`} role="status">
          {cfg.announcement_level === 'warning' ? <TriangleAlert size={15} /> : <Megaphone size={15} />}
          <span>{cfg.announcement}</span>
          <button className="sys-banner-x" aria-label="Dismiss announcement" onClick={() => {
            sessionStorage.setItem('taskboard_banner_dismissed', cfg.announcement);
            setDismissed(cfg.announcement);
          }}><X size={14} /></button>
        </div>
      )}
    </>
  );
}
