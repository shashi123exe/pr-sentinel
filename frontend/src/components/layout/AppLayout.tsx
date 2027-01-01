import React from 'react';
import { TopNav } from './TopNav';
import { AccessTokenModal } from '../common/AccessTokenModal';
import { useTheme } from '../../hooks/useTheme';

interface AppLayoutProps {
  children: React.ReactNode;
}

export const AppLayout: React.FC<AppLayoutProps> = ({ children }) => {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="app-root">
      <a href="#main-content" className="sr-only">
        Skip to main content
      </a>

      <TopNav theme={theme} onToggleTheme={toggleTheme} />

      <main id="main-content" className="app-main">
        <div className="content-container">{children}</div>
      </main>

      <AccessTokenModal />
    </div>
  );
};
