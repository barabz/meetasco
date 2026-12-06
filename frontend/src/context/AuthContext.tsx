import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from '../types';
import api from '../api/client';

interface AuthContextType {
  token: string | null;
  user: User | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(
    () => localStorage.getItem('taskboard_token')
  );
  const [user, setUser] = useState<User | null>(() => {
    const stored = localStorage.getItem('taskboard_user');
    return stored ? JSON.parse(stored) : null;
  });

  const login = (newToken: string, newUser: User) => {
    localStorage.setItem('taskboard_token', newToken);
    localStorage.setItem('taskboard_user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    localStorage.removeItem('taskboard_token');
    localStorage.removeItem('taskboard_user');
    setToken(null);
    setUser(null);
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
    <AuthContext.Provider value={{ token, user, login, logout, isAuthenticated: !!token }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
