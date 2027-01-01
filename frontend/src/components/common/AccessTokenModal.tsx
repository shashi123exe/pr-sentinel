import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, ShieldAlert, X } from 'lucide-react';
import { apiClient, ApiClientError } from '../../api/client';
import { useCapabilities } from '../../context/capabilitiesStore';

interface AccessTokenModalProps {
  /** Optional manual trigger control */
  isOpen?: boolean;
  onClose?: () => void;
  onSuccess?: () => void;
}

export const AccessTokenModal: React.FC<AccessTokenModalProps> = ({
  isOpen: controlledIsOpen,
  onClose: controlledOnClose,
  onSuccess,
}) => {
  const { hasProvider, isPublicDemoMode } = useCapabilities();
  const [internalIsOpen, setInternalIsOpen] = useState<boolean>(false);
  const [tokenInput, setTokenInput] = useState<string>('');
  const [showToken, setShowToken] = useState<boolean>(false);
  const [rememberDevice, setRememberDevice] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const verifyGenRef = useRef<number>(0);

  const isVisible = controlledIsOpen !== undefined ? controlledIsOpen : internalIsOpen;
  const isAdminSignInMode = hasProvider && isPublicDemoMode;

  const resetTransientState = useCallback(() => {
    verifyGenRef.current += 1;
    setTokenInput('');
    setShowToken(false);
    setRememberDevice(false);
    setErrorMsg(null);
    setIsVerifying(false);
  }, []);

  const handleClose = useCallback(() => {
    resetTransientState();
    if (controlledOnClose) {
      controlledOnClose();
    } else {
      setInternalIsOpen(false);
    }
  }, [controlledOnClose, resetTransientState]);

  useEffect(() => {
    const handleUnauthorizedEvent = () => {
      verifyGenRef.current += 1;
      setErrorMsg('This instance requires an access token, or the existing token expired.');
      setTokenInput('');
      setShowToken(false);
      setRememberDevice(false);
      setIsVerifying(false);
      setInternalIsOpen(true);
    };

    const handleOpenAdminSignIn = () => {
      verifyGenRef.current += 1;
      setErrorMsg(null);
      setTokenInput('');
      setShowToken(false);
      setRememberDevice(false);
      setIsVerifying(false);
      setInternalIsOpen(true);
    };

    const handleLogoutEvent = () => {
      resetTransientState();
    };

    window.addEventListener('pr-sentinel:unauthorized', handleUnauthorizedEvent);
    window.addEventListener('pr-sentinel:open-admin-signin', handleOpenAdminSignIn);
    window.addEventListener('pr-sentinel:admin-logout', handleLogoutEvent);
    return () => {
      window.removeEventListener('pr-sentinel:unauthorized', handleUnauthorizedEvent);
      window.removeEventListener('pr-sentinel:open-admin-signin', handleOpenAdminSignIn);
      window.removeEventListener('pr-sentinel:admin-logout', handleLogoutEvent);
    };
  }, [resetTransientState]);

  // Body scroll lock, initial focus, Tab containment, Escape close, and focus restoration
  useEffect(() => {
    if (!isVisible) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
        return;
      }

      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);

        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus();
      }
    };
  }, [isVisible, handleClose]);

  const finishSuccess = (trimmed: string) => {
    apiClient.setAccessToken(trimmed, rememberDevice);
    resetTransientState();

    window.dispatchEvent(
      new CustomEvent('pr-sentinel:token-updated', {
        detail: { remembered: rememberDevice },
      })
    );

    if (controlledOnClose) {
      controlledOnClose();
    } else {
      setInternalIsOpen(false);
    }

    if (onSuccess) {
      onSuccess();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isVerifying) return;

    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setErrorMsg('Please enter an access token.');
      inputRef.current?.focus();
      return;
    }

    if (isAdminSignInMode) {
      const gen = ++verifyGenRef.current;
      setIsVerifying(true);
      setErrorMsg(null);
      try {
        await apiClient.verifyAdminToken(trimmed);
        if (gen !== verifyGenRef.current) return;
        finishSuccess(trimmed);
      } catch (err) {
        if (gen !== verifyGenRef.current) return;
        // Clear masked token input after failed verification so no rejected secret stays visible
        setTokenInput('');
        setShowToken(false);
        if (err instanceof ApiClientError) {
          setErrorMsg(
            err.status === 401 || err.status === 403
              ? 'Unable to sign in. Check your access token and try again.'
              : err.message
          );
        } else {
          setErrorMsg('Failed to verify administrator token.');
        }
        inputRef.current?.focus();
      } finally {
        if (gen === verifyGenRef.current) {
          setIsVerifying(false);
        }
      }
      return;
    }

    finishSuccess(trimmed);
  };

  const handleClear = () => {
    apiClient.clearAccessToken();
    setTokenInput('');
    setShowToken(false);
    setRememberDevice(false);
    setErrorMsg('Access token removed from this session and device storage.');
    inputRef.current?.focus();
  };

  if (!isVisible) return null;

  const hasStoredToken = Boolean(apiClient.getAccessToken());

  return (
    <div
      className="ps-dialog-backdrop modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        ref={panelRef}
        className="ps-dialog-card ps-signin-card modal-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby="access-token-title"
        aria-describedby="access-token-desc"
        data-testid="access-token-modal"
      >
        <div className="ps-dialog-top">
          <div className="ps-dialog-icon-badge" aria-hidden="true">
            <Lock size={19} />
          </div>
          <button
            type="button"
            className="ps-dialog-close-btn"
            onClick={handleClose}
            aria-label="Close dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <h2 id="access-token-title" className="ps-dialog-title">
          {isAdminSignInMode ? 'Admin sign in' : 'API Access Token Required'}
        </h2>
        <p id="access-token-desc" className="ps-dialog-desc">
          {isAdminSignInMode
            ? 'Use your PR Sentinel admin access token.'
            : 'Enter your shared PR Sentinel access token (APP_ACCESS_TOKEN) to authenticate API requests.'}
        </p>

        <form onSubmit={handleSubmit} className="ps-signin-form" noValidate>
          {errorMsg && (
            <div className="ps-dialog-error" role="alert" data-testid="signin-error-msg">
              <ShieldAlert size={15} aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="ps-signin-field">
            <label htmlFor="modal-token-input" className="ps-signin-label">
              {isAdminSignInMode ? 'Access token' : 'Access Token (X-Access-Token)'}
            </label>
            <div className="ps-token-input-wrap">
              <input
                id="modal-token-input"
                ref={inputRef}
                type={showToken ? 'text' : 'password'}
                className="ps-signin-input font-mono"
                placeholder="Enter access token"
                value={tokenInput}
                onChange={(e) => {
                  setTokenInput(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                autoComplete="off"
                spellCheck={false}
                disabled={isVerifying}
              />
              <button
                type="button"
                className="ps-token-reveal-btn"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Hide access token' : 'Show access token'}
                aria-pressed={showToken}
                disabled={isVerifying}
              >
                {showToken ? (
                  <EyeOff size={16} aria-hidden="true" />
                ) : (
                  <Eye size={16} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <label className="ps-signin-remember">
            <input
              id="modal-remember-device"
              type="checkbox"
              checked={rememberDevice}
              onChange={(e) => setRememberDevice(e.target.checked)}
              disabled={isVerifying}
              data-testid="remember-device-checkbox"
            />
            <span>Remember this device</span>
          </label>

          <div className="ps-dialog-footer">
            <div className="ps-dialog-footer-left">
              {(tokenInput || (!isAdminSignInMode && hasStoredToken)) && (
                <button
                  type="button"
                  className="ps-dialog-ghost-btn"
                  onClick={handleClear}
                  disabled={isVerifying}
                >
                  Clear Token
                </button>
              )}
            </div>

            <div className="ps-dialog-footer-right">
              <button
                type="button"
                className="ps-dialog-cancel-btn"
                onClick={handleClose}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="ps-dialog-primary-btn"
                disabled={isVerifying}
              >
                {isVerifying
                  ? 'Verifying...'
                  : isAdminSignInMode
                    ? 'Sign in'
                    : 'Save & Continue'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
