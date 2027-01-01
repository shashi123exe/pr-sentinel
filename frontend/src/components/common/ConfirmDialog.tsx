import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Eye, EyeOff, Trash2, X } from 'lucide-react';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  contextRefText?: string;
  contextTitle?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  icon?: 'alert' | 'publish' | 'unpublish' | 'delete';
  isLoading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  contextRefText,
  contextTitle,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  icon,
  isLoading = false,
  onConfirm,
  onCancel,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const timer = window.setTimeout(() => {
      cancelBtnRef.current?.focus();
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        e.preventDefault();
        onCancel();
        return;
      }

      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
  }, [isOpen, isLoading, onCancel]);

  if (!isOpen) return null;

  const effectiveIcon =
    icon || (tone === 'danger' ? 'delete' : tone === 'primary' ? 'publish' : 'alert');

  const confirmBtnClass =
    tone === 'danger'
      ? 'ps-dialog-danger-btn'
      : tone === 'warning'
        ? 'ps-dialog-primary-btn'
        : 'ps-dialog-primary-btn';

  return (
    <div
      className="ps-dialog-backdrop modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className="ps-dialog-card modal-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-desc"
        data-testid="confirm-dialog"
      >
        <div className="ps-dialog-top">
          <div
            className={`ps-dialog-icon-badge ${tone === 'danger' ? 'is-danger' : ''}`}
            aria-hidden="true"
          >
            {effectiveIcon === 'publish' ? (
              <Eye size={19} />
            ) : effectiveIcon === 'unpublish' ? (
              <EyeOff size={19} />
            ) : effectiveIcon === 'delete' ? (
              <Trash2 size={19} />
            ) : (
              <AlertTriangle size={19} />
            )}
          </div>
          <button
            type="button"
            className="ps-dialog-close-btn"
            onClick={onCancel}
            aria-label="Close dialog"
            disabled={isLoading}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <h2 id="confirm-dialog-title" className="ps-dialog-title">
          {title}
        </h2>

        {(contextRefText || contextTitle) && (
          <div className="ps-dialog-context">
            {contextRefText && (
              <div className="ps-dialog-context-ref font-mono">{contextRefText}</div>
            )}
            {contextTitle && (
              <div className="ps-dialog-context-title">{contextTitle}</div>
            )}
          </div>
        )}

        <p id="confirm-dialog-desc" className="ps-dialog-desc">
          {message}
        </p>

        <div className="ps-dialog-footer">
          <div className="ps-dialog-footer-left" />
          <div className="ps-dialog-footer-right">
            <button
              ref={cancelBtnRef}
              type="button"
              className="ps-dialog-cancel-btn"
              onClick={onCancel}
              disabled={isLoading}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              className={confirmBtnClass}
              onClick={onConfirm}
              disabled={isLoading}
            >
              {isLoading ? 'Processing...' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
