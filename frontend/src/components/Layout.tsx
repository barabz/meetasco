import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Header from './Header';
import SystemBanners from './SystemBanners';
import SaveIndicator from './SaveIndicator';

interface LayoutProps {
  children: ReactNode;
  /** kept for compatibility */
  collapseSidebar?: boolean;
  boardsPanel?: boolean;
}

export default function Layout({ children }: LayoutProps) {
  const { pathname } = useLocation();
  return (
    <div className="app-shell">
      <Sidebar />
      <div className="app-stage">
        <div className="stage-main">
          <SystemBanners />
          <Header />
          <SaveIndicator />
          <main className="app-main" key={pathname}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
