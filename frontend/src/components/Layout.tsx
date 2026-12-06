import type { ReactNode } from 'react';
import Sidebar from './Sidebar';
import Header from './Header';
import SystemBanners from './SystemBanners';

interface LayoutProps {
  children: ReactNode;
  collapseSidebar?: boolean;
}

export default function Layout({ children, collapseSidebar }: LayoutProps) {
  return (
    <div className="app-shell">
      <SystemBanners />
      <Header />
      <div className="app-body">
        <Sidebar collapsed={collapseSidebar} />
        <main className="app-main">
          {children}
        </main>
      </div>
    </div>
  );
}
