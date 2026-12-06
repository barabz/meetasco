import type { ReactNode } from 'react';
import Sidebar from './Sidebar';
import Header from './Header';

interface LayoutProps {
  children: ReactNode;
  collapseSidebar?: boolean;
}

export default function Layout({ children, collapseSidebar }: LayoutProps) {
  return (
    <div className="app-shell">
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
