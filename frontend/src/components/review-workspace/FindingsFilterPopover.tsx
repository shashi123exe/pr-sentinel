import React, { useEffect, useRef, useState } from 'react';
import {
  ALL_CATEGORIES,
  type Category,
  type FindingStatus,
  type Severity,
  type Source,
} from '../../types/api';
import { formatCategoryDisplay } from '../../utils/reviewWorkspace';

export interface FindingFilterDraft {
  severities: Severity[];
  category: Category | '';
  source: Source | '';
  status: FindingStatus | '';
  filePath: string;
  minConfidence: number;
}

interface FindingsFilterPopoverProps {
  isOpen: boolean;
  applied: FindingFilterDraft;
  onApply: (next: FindingFilterDraft) => void;
  onResetDefaults: () => void;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

const DEFAULT_DRAFT: FindingFilterDraft = {
  severities: [],
  category: '',
  source: '',
  status: '',
  filePath: '',
  minConfidence: 0,
};

export const FindingsFilterPopover: React.FC<FindingsFilterPopoverProps> = ({
  isOpen,
  applied,
  onApply,
  onResetDefaults,
  onClose,
  triggerRef,
}) => {
  const [draft, setDraft] = useState<FindingFilterDraft>(applied);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const resetBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setDraft(applied);
      requestAnimationFrame(() => {
        resetBtnRef.current?.focus();
      });
    }
    if (!isOpen && wasOpenRef.current) {
      triggerRef.current?.focus();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, applied, triggerRef]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current &&
        !panelRef.current.contains(target) &&
        (!triggerRef.current || !triggerRef.current.contains(target))
      ) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen, onClose, triggerRef]);

  if (!isOpen) return null;

  const toggleSeverity = (sev: Severity) => {
    setDraft((prev) => ({
      ...prev,
      severities: prev.severities.includes(sev)
        ? prev.severities.filter((s) => s !== sev)
        : [...prev.severities, sev],
    }));
  };

  const handleResetClick = () => {
    setDraft(DEFAULT_DRAFT);
    onResetDefaults();
  };

  return (
    <div
      ref={panelRef}
      id="ps-filter-popover"
      className="ps-filter-popover"
      role="dialog"
      aria-label="Filter findings"
      data-testid="findings-filter-popover"
    >
      <div className="ps-filter-popover-header">
        <h3 className="ps-filter-popover-title">Filter findings</h3>
        <button
          ref={resetBtnRef}
          type="button"
          className="ps-filter-reset-btn"
          onClick={handleResetClick}
        >
          Reset all
        </button>
      </div>

      <div className="ps-filter-popover-body">
        <div className="ps-filter-group">
          <span className="ps-filter-label">Severity</span>
          <div className="ps-filter-sev-row" role="group" aria-label="Filter by severity">
            {(['critical', 'high', 'medium', 'low'] as const).map((sev) => {
              const active = draft.severities.includes(sev);
              return (
                <button
                  key={sev}
                  type="button"
                  className={`ps-filter-sev-btn is-${sev} ${active ? 'is-selected' : ''}`}
                  aria-pressed={active}
                  onClick={() => toggleSeverity(sev)}
                >
                  {sev.charAt(0).toUpperCase() + sev.slice(1)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="ps-filter-two-col">
          <label className="ps-filter-field">
            <span className="ps-filter-label">Category</span>
            <select
              className="ps-filter-select"
              value={draft.category}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, category: e.target.value as Category | '' }))
              }
              aria-label="Filter by category"
            >
              <option value="">All categories</option>
              {ALL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {formatCategoryDisplay(cat)}
                </option>
              ))}
            </select>
          </label>

          <label className="ps-filter-field">
            <span className="ps-filter-label">Source</span>
            <select
              className="ps-filter-select"
              value={draft.source}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, source: e.target.value as Source | '' }))
              }
              aria-label="Filter by source"
            >
              <option value="">All sources</option>
              <option value="ai">AI Review</option>
              <option value="static">Static Analysis</option>
            </select>
          </label>
        </div>

        <div className="ps-filter-two-col">
          <label className="ps-filter-field">
            <span className="ps-filter-label">Status</span>
            <select
              className="ps-filter-select"
              value={draft.status}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, status: e.target.value as FindingStatus | '' }))
              }
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="approved">Approved</option>
              <option value="dismissed">Dismissed</option>
            </select>
          </label>

          <label className="ps-filter-field">
            <span className="ps-filter-label">File path</span>
            <input
              type="text"
              className="ps-filter-input"
              placeholder="Filter by path"
              value={draft.filePath}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, filePath: e.target.value }))
              }
              aria-label="Filter by file path"
            />
          </label>
        </div>

        <div className="ps-filter-group">
          <div className="ps-filter-slider-head">
            <label htmlFor="ps-min-confidence-slider" className="ps-filter-label">
              Minimum confidence
            </label>
            <span className="ps-filter-confidence-val">
              {Math.round(draft.minConfidence * 100)}%
            </span>
          </div>
          <input
            id="ps-min-confidence-slider"
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={draft.minConfidence}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, minConfidence: parseFloat(e.target.value) }))
            }
            className="ps-filter-range"
          />
        </div>
      </div>

      <div className="ps-filter-popover-footer">
        <button type="button" className="ps-filter-cancel-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="ps-btn-action ps-filter-apply-btn"
          onClick={() => onApply(draft)}
        >
          Apply filters
        </button>
      </div>
    </div>
  );
};
