import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from '../types';
import api from '../api/client';

interface AdminSession { token: string; user: User }

interface AuthContextType {
  token: string | null;
  user: User | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  isAuthenticated: boolean;
  /** Set while a system admin is viewing the app as another user. */
  impersonatingFrom: User | null;
  startImpersonation: (token: string, user: User) => void;
  exitImpersonation: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);
const ADMIN_SESSION_KEY = 'taskboard_admin_session';

function readAdminSession(): AdminSession | null {
  try { return JSON.parse(localStorage.getItem(ADMIN_SESSION_KEY) || 'null'); } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(
    () => localStorage.getItem('taskboard_token')
  );
  const [user, setUser] = useState<User | null>(() => {
    const stored = localStorage.getItem('taskboard_user');
    return stored ? JSON.parse(stored) : null;
  });
  const [adminSession, setAdminSession] = useState<AdminSession | null>(readAdminSession);

  const store = (t: string, u: User) => {
    localStorage.setItem('taskboard_token', t);
    localStorage.setItem('taskboard_user', JSON.stringify(u));
    setToken(t);
    setUser(u);
  };

  const login = (newToken: string, newUser: User) => {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    setAdminSession(null);
    sessionStorage.removeItem('meetasco_signed_out');
    store(newToken, newUser);
  };

  const logout = () => {
    sessionStorage.setItem('meetasco_signed_out', '1');   // guards send you to the landing page, not /login
    localStorage.removeItem('taskboard_token');
    localStorage.removeItem('taskboard_user');
    localStorage.removeItem(ADMIN_SESSION_KEY);
    setToken(null);
    setUser(null);
    setAdminSession(null);
  };

  const startImpersonation = (newToken: string, newUser: User) => {
    // Remember the admin's own session so "Exit" can restore it.
    const own = adminSession ?? (token && user ? { token, user } : null);
    if (own) {
      localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(own));
      setAdminSession(own);
    }
    store(newToken, newUser);
  };

  const exitImpersonation = () => {
    if (!adminSession) return;
    localStorage.removeItem(ADMIN_SESSION_KEY);
    store(adminSession.token, adminSession.user);
    setAdminSession(null);
  };

  // The cached user can be stale (e.g. an admin granted a flag), so refresh it on load.
  useEffect(() => {
    if (!token) return;
    api.get('/api/auth/me')
      .then(({ data }) => {
        localStorage.setItem('taskboard_user', JSON.stringify(data));
        setUser(data);
      })
      .catch((err) => {
        if (err?.response?.status === 401 || err?.response?.status === 403) logout();
      });
  }, [token]);

  return (
    <AuthContext.Provider value={{
      token, user, login, logout, isAuthenticated: !!token,
      impersonatingFrom: adminSession?.user ?? null, startImpersonation, exitImpersonation,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
