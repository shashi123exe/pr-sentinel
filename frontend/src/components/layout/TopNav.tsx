import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  History as HistoryIcon,
  LayoutDashboard,
  LayoutGrid,
  LogIn,
  LogOut,
  Menu,
  Moon,
  PlusCircle,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import markSvg from '../../assets/Mark.svg';
import { apiClient, clearAccessToken, getAccessToken } from '../../api/client';
import { useCapabilities } from '../../context/capabilitiesStore';
import type { Theme } from '../../hooks/useTheme';

interface TopNavProps {
  theme: Theme;
  onToggleTheme: () => void;
  isOpenMobile?: boolean;
  onCloseMobile?: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  theme,
  onToggleTheme,
  isOpenMobile = false,
  onCloseMobile,
}) => {
  const { isPublicDemoMode, isAdmin } = useCapabilities();
  const location = useLocation();
  const isOnHistoryPage = location.pathname === '/history';
  const [apiStatus, setApiStatus] = useState<'online' | 'offline' | 'checking'>('checking');
  const [hasToken, setHasToken] = useState<boolean>(() => Boolean(getAccessToken()));
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(isOpenMobile);
  const headerRef = useRef<HTMLElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasMobileOpenRef = useRef<boolean>(false);

  useEffect(() => {
    if (wasMobileOpenRef.current && !mobileMenuOpen) {
      menuButtonRef.current?.focus();
    }
    wasMobileOpenRef.current = mobileMenuOpen;
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        onCloseMobile?.();
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
        onCloseMobile?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [mobileMenuOpen, onCloseMobile]);

  useEffect(() => {
    if (isPublicDemoMode) {
      return;
    }

    let isMounted = true;
    const checkHealth = async () => {
      try {
        const res = await apiClient.getHealth();
        if (isMounted) {
          setApiStatus(res.status === 'ok' ? 'online' : 'offline');
        }
      } catch {
        if (isMounted) {
          setApiStatus('offline');
        }
      }
    };

    checkHealth();
    const interval = setInterval(checkHealth, 30000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [isPublicDemoMode]);

  useEffect(() => {
    const handleTokenChange = () => {
      setHasToken(Boolean(getAccessToken()));
    };
    window.addEventListener('pr-sentinel:token-updated', handleTokenChange);
    window.addEventListener('pr-sentinel:unauthorized', handleTokenChange);
    window.addEventListener('pr-sentinel:admin-logout', handleTokenChange);
    window.addEventListener('storage', handleTokenChange);
    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleTokenChange);
      window.removeEventListener('pr-sentinel:unauthorized', handleTokenChange);
      window.removeEventListener('pr-sentinel:admin-logout', handleTokenChange);
      window.removeEventListener('storage', handleTokenChange);
    };
  }, []);

  const handleOpenAdminSignIn = () => {
    setMobileMenuOpen(false);
    window.dispatchEvent(new CustomEvent('pr-sentinel:open-admin-signin'));
  };

  const handleLogout = () => {
    clearAccessToken();
    setHasToken(false);
    setMobileMenuOpen(false);
    if (isPublicDemoMode) {
      window.dispatchEvent(new CustomEvent('pr-sentinel:admin-logout'));
    } else {
      window.dispatchEvent(
        new CustomEvent('pr-sentinel:unauthorized', {
          detail: { message: 'You have logged out. Enter your access token to reconnect.' },
        })
      );
    }
  };

  const navItems = isPublicDemoMode
    ? [
        { to: '/', label: 'Workspace', icon: LayoutGrid, end: true },
        { to: '/history', label: 'History', icon: HistoryIcon, end: false },
      ]
    : [
        { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
        { to: '/new', label: 'New Review', icon: PlusCircle, end: true },
        { to: '/history', label: 'Review History', icon: HistoryIcon, end: false },
        { to: '/settings', label: 'Settings', icon: Settings, end: true },
      ];

  const closeMenu = () => {
    setMobileMenuOpen(false);
    onCloseMobile?.();
  };

  return (
    <header ref={headerRef} className="ps-topbar">
      <div className="ps-topbar-inner">
        <div className="ps-topbar-left">
          <Link to="/" className="ps-brand" onClick={closeMenu}>
            <img src={markSvg} alt="" className="ps-brand-mark" aria-hidden="true" />
            <span className="ps-brand-wordmark">PR Sentinel</span>
          </Link>

          <nav className="ps-nav-links" aria-label="Main Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `ps-nav-link ${isActive ? 'is-active' : ''}`
                  }
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>
        </div>

        <div className="ps-topbar-right">
          {!isPublicDemoMode && (
            <div
              className="ps-health-chip"
              title={`API Status: ${apiStatus}`}
              aria-label={`Backend status: ${apiStatus}`}
            >
              <span
                className={`status-dot ${
                  apiStatus === 'online'
                    ? 'dot-success'
                    : apiStatus === 'offline'
                      ? 'dot-danger'
                      : 'dot-warning'
                }`}
              />
              <span className="ps-health-label">
                {apiStatus === 'online'
                  ? 'Backend Online'
                  : apiStatus === 'offline'
                    ? 'Backend Offline'
                    : 'Checking API...'}
              </span>
            </div>
          )}

          {isPublicDemoMode && isAdmin && (
            <div className="ps-admin-desktop-links">
              {!isOnHistoryPage && (
                <NavLink
                  to="/new"
                  className={({ isActive }) =>
                    `ps-nav-link ps-nav-utility ${isActive ? 'is-active' : ''}`
                  }
                >
                  <PlusCircle size={15} aria-hidden="true" />
                  <span>New review</span>
                </NavLink>
              )}
              <NavLink
                to="/settings"
                className={({ isActive }) =>
                  `ps-nav-link ps-nav-utility ${isActive ? 'is-active' : ''}`
                }
              >
                <Settings size={15} aria-hidden="true" />
                <span>Settings</span>
              </NavLink>
            </div>
          )}

          <button
            type="button"
            className="ps-icon-btn"
            onClick={onToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            data-testid="theme-toggle-btn"
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>

          <span className="ps-divider-v ps-desktop-only" aria-hidden="true" />

          <div className="ps-auth-desktop">
            {isPublicDemoMode ? (
              isAdmin ? (
                <button
                  type="button"
                  className="ps-header-btn"
                  onClick={handleLogout}
                  aria-label="Log out of administrator session"
                  data-testid="sidebar-logout-btn"
                >
                  <LogOut size={15} aria-hidden="true" />
                  <span>Log out</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="ps-header-btn"
                  onClick={handleOpenAdminSignIn}
                  aria-label="Administrator sign in"
                  data-testid="sidebar-admin-signin-btn"
                >
                  <span>Admin sign in</span>
                </button>
              )
            ) : (
              hasToken && (
                <button
                  type="button"
                  className="ps-header-btn"
                  onClick={handleLogout}
                  aria-label="Log out and clear access token"
                  data-testid="sidebar-logout-btn"
                >
                  <LogOut size={15} aria-hidden="true" />
                  <span>Log Out</span>
                </button>
              )
            )}
          </div>

          <button
            ref={menuButtonRef}
            type="button"
            className="ps-mobile-menu-btn"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="ps-mobile-nav-panel"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            data-testid="mobile-menu-btn"
          >
            {mobileMenuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            <span className="sr-only">Menu</span>
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <div
          id="ps-mobile-nav-panel"
          className="ps-mobile-panel"
          role="dialog"
          aria-label="Mobile Navigation"
        >
          <div className="ps-mobile-panel-inner">
            <nav className="ps-mobile-nav-list" aria-label="Mobile Links">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `ps-mobile-nav-item ${isActive ? 'is-active' : ''}`
                    }
                    onClick={closeMenu}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}

              {isPublicDemoMode && isAdmin && (
                <>
                  <NavLink
                    to="/new"
                    className={({ isActive }) =>
                      `ps-mobile-nav-item ${isActive ? 'is-active' : ''}`
                    }
                    onClick={closeMenu}
                  >
                    <PlusCircle size={17} aria-hidden="true" />
                    <span>New review</span>
                  </NavLink>
                  <NavLink
                    to="/settings"
                    className={({ isActive }) =>
                      `ps-mobile-nav-item ${isActive ? 'is-active' : ''}`
                    }
                    onClick={closeMenu}
                  >
                    <Settings size={17} aria-hidden="true" />
                    <span>Settings</span>
                  </NavLink>
                </>
              )}
            </nav>

            <div className="ps-mobile-panel-footer">
              {isPublicDemoMode ? (
                isAdmin ? (
                  <button
                    type="button"
                    className="ps-mobile-action-btn"
                    onClick={handleLogout}
                  >
                    <LogOut size={16} aria-hidden="true" />
                    <span>Log out</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ps-mobile-action-btn"
                    onClick={handleOpenAdminSignIn}
                  >
                    <LogIn size={16} aria-hidden="true" />
                    <span>Admin sign in</span>
                  </button>
                )
              ) : (
                hasToken && (
                  <button
                    type="button"
                    className="ps-mobile-action-btn"
                    onClick={handleLogout}
                  >
                    <LogOut size={16} aria-hidden="true" />
                    <span>Log Out</span>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
