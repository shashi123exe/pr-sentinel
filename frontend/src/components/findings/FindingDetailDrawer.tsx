import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  FileCode2,
  Lock,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import { useCapabilities } from '../../context/capabilitiesStore';
import type { FindingOut, FindingStatus, ReviewFileOut } from '../../types/api';
import { verifyFindingDiffTarget } from '../../utils/diffExcerpt';
import {
  formatCategoryDisplay,
  formatSeverityDisplay,
  formatToolDisplay,
} from '../../utils/reviewWorkspace';
import {
  getConciseRuleExplanation,
  isCodeLikeSuggestion,
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../../utils/findingPresentation';
import { ErrorBanner } from '../common/ErrorBanner';

interface VerifiedLineNavigation {
  file: ReviewFileOut;
  finding: FindingOut;
  lineNumber: number;
  side: 'add' | 'del' | 'context';
}

interface FindingDetailDrawerProps {
  finding: FindingOut | null;
  isOpen: boolean;
  onClose: () => void;
  onFindingUpdated?: (updated: FindingOut) => void;
  isPublishedExample?: boolean;
  matchedFile?: ReviewFileOut | null;
  onViewVerifiedLine?: (target: VerifiedLineNavigation) => void;
}

function getInitialTechExpanded(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return !window.matchMedia('(max-width: 600px)').matches;
}

const FindingDetailContent: React.FC<{
  finding: FindingOut;
  isPublishedExample: boolean;
  matchedFile?: ReviewFileOut | null;
  onClose: () => void;
  onFindingUpdated?: (updated: FindingOut) => void;
  onViewVerifiedLine?: (target: VerifiedLineNavigation) => void;
}> = ({
  finding,
  isPublishedExample,
  matchedFile,
  onClose,
  onFindingUpdated,
  onViewVerifiedLine,
}) => {
  const { hasProvider, isLoadingCapabilities, isPublicDemoMode, isAdmin } =
    useCapabilities();
  const inRouter = useInRouterContext();

  const [optimisticStatus, setOptimisticStatus] = useState<FindingStatus | null>(null);
  const [committedUpdate, setCommittedUpdate] = useState<{
    baseStatus: FindingStatus;
    nextStatus: FindingStatus;
  } | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [evidenceCopyState, setEvidenceCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fixCopyState, setFixCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [techExpanded, setTechExpanded] = useState<boolean>(getInitialTechExpanded);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const timerRefs = useRef<number[]>([]);

  const canTriage = !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const committedStatus =
    committedUpdate && committedUpdate.baseStatus === finding.status
      ? committedUpdate.nextStatus
      : finding.status;
  const currentStatus = optimisticStatus ?? committedStatus;

  useEffect(() => {
    const timers = timerRefs.current;
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  // Move keyboard focus inside dialog cleanly on open and trap Tab inside drawer
  useEffect(() => {
    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocused && document.contains(previousFocused)) {
        previousFocused.focus();
      }
    };
  }, [onClose]);

  const diffTarget = useMemo(() => {
    return verifyFindingDiffTarget(matchedFile, finding);
  }, [matchedFile, finding]);

  const handleCopyText = async (
    text: string,
    setter: React.Dispatch<React.SetStateAction<'idle' | 'copied' | 'failed'>>
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      setter('copied');
      timerRefs.current.push(window.setTimeout(() => setter('idle'), 2000));
    } catch {
      setter('failed');
      timerRefs.current.push(window.setTimeout(() => setter('idle'), 2500));
    }
  };

  const handleTriage = async (newStatus: FindingStatus) => {
    if (!canTriage || newStatus === currentStatus || isUpdating) return;

    setTriageError(null);
    setOptimisticStatus(newStatus);
    setIsUpdating(true);

    try {
      const updated = await apiClient.patchFinding(finding.id, {
        status: newStatus,
      });
      setCommittedUpdate({ baseStatus: finding.status, nextStatus: updated.status });
      setOptimisticStatus(null);
      onFindingUpdated?.(updated);
    } catch (err) {
      setOptimisticStatus(null);
      setTriageError(
        err instanceof Error ? err.message : 'Failed to update finding status.'
      );
    } finally {
      setIsUpdating(false);
    }
  };

  const lineLabel =
    finding.line_end && finding.line_end !== finding.line_start
      ? `${finding.line_start}-${finding.line_end}`
      : `${finding.line_start}`;

  const displayTitle = stripLeadingRulePrefix(finding.title, finding.rule_id);
  const displayExplanation = getConciseRuleExplanation(finding);
  const suggestionIsCode = finding.suggested_fix
    ? isCodeLikeSuggestion(finding.suggested_fix)
    : false;

  const sourceLabel = finding.source === 'ai' ? 'AI Review' : 'Static Analysis';
  const hasVerifiedTarget = Boolean(
    matchedFile && diffTarget.verified && diffTarget.lineNumber && diffTarget.side
  );
  const verifiedUrl =
    hasVerifiedTarget && matchedFile && diffTarget.lineNumber && diffTarget.side
      ? `/reviews/${finding.review_id}/files?fileId=${encodeURIComponent(String(matchedFile.id))}&findingId=${encodeURIComponent(String(finding.id))}&line=${encodeURIComponent(String(diffTarget.lineNumber))}&side=${encodeURIComponent(diffTarget.side)}`
      : `/reviews/${finding.review_id}/files`;

  return (
    <div
      className="ps-drawer-backdrop drawer-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className="ps-drawer-panel drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ps-drawer-title"
        data-testid="finding-detail-drawer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ps-drawer-header drawer-header">
          <div className="ps-drawer-header-meta">
            <span className={`ps-severity-chip is-${finding.severity}`}>
              {formatSeverityDisplay(finding.severity)}
            </span>
            <span className="ps-drawer-tool font-mono">
              {formatToolDisplay(finding.tool_name)}
              {finding.rule_id ? ` · ${finding.rule_id}` : ''}
            </span>
          </div>

          <div className="ps-drawer-header-right">
            <span className={`ps-detail-status is-${currentStatus}`}>
              <span className="ps-detail-status-ring" aria-hidden="true" />
              <span className="capitalize">{currentStatus}</span>
            </span>
            <button
              ref={closeBtnRef}
              type="button"
              className="ps-drawer-close-icon"
              onClick={onClose}
              aria-label="Close drawer"
              title="Close drawer (Esc)"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="ps-drawer-body drawer-body">
          {triageError && (
            <ErrorBanner
              message={triageError}
              onDismiss={() => setTriageError(null)}
            />
          )}

          <div className="ps-drawer-title-group">
            <h2 id="ps-drawer-title" className="ps-drawer-title">
              {renderInlineCodeText(displayTitle)}
            </h2>
            <p className="ps-drawer-subtitle">
              {formatCategoryDisplay(finding.category)} ·{' '}
              {Math.round((finding.confidence || 0) * 100)}% confidence
            </p>
          </div>

          {displayExplanation && (
            <section className="ps-drawer-section">
              <h3 className="ps-drawer-section-label">Explanation</h3>
              <p className="ps-drawer-explanation">
                {renderInlineCodeText(displayExplanation)}
              </p>
            </section>
          )}

          <section className="ps-drawer-section">
            <div className="ps-drawer-code-card">
              <div className="ps-drawer-code-head">
                <span className="ps-drawer-code-heading">Evidence</span>
                {finding.evidence && (
                  <button
                    type="button"
                    className="ps-suggestion-copy-btn"
                    onClick={() => void handleCopyText(finding.evidence, setEvidenceCopyState)}
                    aria-label="Copy evidence"
                  >
                    {evidenceCopyState === 'copied' ? (
                      <Check size={13} className="text-success" aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                    <span>
                      {evidenceCopyState === 'copied'
                        ? 'Copied'
                        : evidenceCopyState === 'failed'
                          ? 'Copy failed'
                          : 'Copy'}
                    </span>
                  </button>
                )}
              </div>

              {finding.evidence ? (
                <pre className="ps-drawer-code-pre">
                  <code>
                    {finding.evidence.split('\n').map((line, idx) => (
                      <span key={idx} className="ps-suggestion-line">
                        {line}
                      </span>
                    ))}
                  </code>
                </pre>
              ) : (
                <p className="ps-detail-evidence-missing">No verbatim evidence stored.</p>
              )}

              <div className="ps-drawer-code-foot">
                <span className="ps-drawer-file-loc font-mono">
                  <FileCode2 size={13} aria-hidden="true" />
                  <span>
                    {finding.file_path}:{lineLabel}
                  </span>
                </span>

                {hasVerifiedTarget &&
                onViewVerifiedLine &&
                matchedFile &&
                diffTarget.lineNumber &&
                diffTarget.side ? (
                  <button
                    type="button"
                    className="ps-view-files-link"
                    data-testid="drawer-view-line-btn"
                    onClick={() => {
                      onViewVerifiedLine({
                        file: matchedFile,
                        finding,
                        lineNumber: diffTarget.lineNumber!,
                        side: diffTarget.side!,
                      });
                      onClose();
                    }}
                  >
                    <span>View line</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                ) : inRouter ? (
                  <Link
                    to={verifiedUrl}
                    className="ps-view-files-link"
                    data-testid={hasVerifiedTarget ? 'drawer-view-line-link' : 'drawer-view-files-link'}
                    onClick={onClose}
                  >
                    <span>{hasVerifiedTarget ? 'View line' : 'View files'}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            </div>
          </section>

          {finding.suggested_fix && finding.suggested_fix.trim().length > 0 && (
            <section className="ps-drawer-section">
              <div className="ps-drawer-code-card">
                <div className="ps-drawer-code-head">
                  <span className="ps-drawer-code-heading">Suggested change</span>
                  <button
                    type="button"
                    className="ps-suggestion-copy-btn"
                    onClick={() =>
                      void handleCopyText(finding.suggested_fix || '', setFixCopyState)
                    }
                    aria-label="Copy suggested change"
                  >
                    {fixCopyState === 'copied' ? (
                      <Check size={13} className="text-success" aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                    <span>
                      {fixCopyState === 'copied'
                        ? 'Copied'
                        : fixCopyState === 'failed'
                          ? 'Copy failed'
                          : 'Copy'}
                    </span>
                  </button>
                </div>

                {suggestionIsCode ? (
                  <pre className="ps-drawer-code-pre">
                    <code>
                      {finding.suggested_fix.split('\n').map((line, idx) => (
                        <span key={idx} className="ps-suggestion-line">
                          {line}
                        </span>
                      ))}
                    </code>
                  </pre>
                ) : (
                  <p className="ps-suggestion-prose ps-drawer-suggestion-prose">
                    {renderInlineCodeText(finding.suggested_fix)}
                  </p>
                )}
              </div>
            </section>
          )}

          <section className="ps-drawer-section">
            <div className="ps-drawer-tech-card">
              <button
                type="button"
                className="ps-drawer-tech-toggle"
                aria-expanded={techExpanded}
                aria-controls="ps-drawer-tech-grid"
                onClick={() => setTechExpanded((prev) => !prev)}
                data-testid="drawer-tech-details-toggle"
              >
                <span>Technical details</span>
                <ChevronDown
                  size={15}
                  className={`ps-chevron ${techExpanded ? 'is-open' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {techExpanded && (
                <div id="ps-drawer-tech-grid" className="ps-drawer-tech-grid">
                  <div>
                    <span className="ps-drawer-tech-label">Rule ID</span>
                    <span className="ps-drawer-tech-val font-mono">
                      {finding.rule_id || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="ps-drawer-tech-label">Source</span>
                    <span className="ps-drawer-tech-val">{sourceLabel}</span>
                  </div>
                  <div>
                    <span className="ps-drawer-tech-label">Tool</span>
                    <span className="ps-drawer-tech-val font-mono">{finding.tool_name}</span>
                  </div>
                  <div>
                    <span className="ps-drawer-tech-label">Fingerprint</span>
                    <span className="ps-drawer-tech-val font-mono" title={finding.fingerprint}>
                      {finding.fingerprint ? finding.fingerprint.slice(0, 14) : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="ps-drawer-tech-label">Created</span>
                    <span className="ps-drawer-tech-val">
                      {new Date(finding.created_at).toLocaleString()}
                    </span>
                  </div>
                  {finding.updated_at && (
                    <div>
                      <span className="ps-drawer-tech-label">Updated</span>
                      <span className="ps-drawer-tech-val">
                        {new Date(finding.updated_at).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {finding.title && finding.title !== displayTitle && (
                    <div className="ps-rd-wide">
                      <span className="ps-drawer-tech-label">Original title</span>
                      <span className="ps-drawer-tech-val font-mono">
                        {finding.title}
                      </span>
                    </div>
                  )}
                  {finding.explanation &&
                    finding.explanation !== displayExplanation && (
                      <div className="ps-rd-wide">
                        <span className="ps-drawer-tech-label">Original diagnostic</span>
                        <span className="ps-drawer-tech-val">
                          {finding.explanation}
                        </span>
                      </div>
                    )}
                </div>
              )}
            </div>
          </section>
        </div>

        <footer className="ps-drawer-footer drawer-footer">
          <div className="ps-drawer-footer-left">
            {!canTriage ? (
              <div
                className="ps-drawer-readonly-note"
                data-testid="triage-readonly-note"
              >
                {isPublishedExample ? (
                  <>
                    <Eye size={14} aria-hidden="true" />
                    <span>Read-only example</span>
                  </>
                ) : (
                  <>
                    <Lock size={14} aria-hidden="true" />
                    <span>Read-only review — admin sign-in required for triage</span>
                  </>
                )}
              </div>
            ) : (
              <div className="ps-drawer-triage-actions">
                {currentStatus !== 'open' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isUpdating}
                    onClick={() => void handleTriage('open')}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reopen</span>
                  </button>
                )}
                {currentStatus !== 'dismissed' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isUpdating}
                    onClick={() => void handleTriage('dismissed')}
                  >
                    <XCircle size={14} aria-hidden="true" />
                    <span>Dismiss</span>
                  </button>
                )}
                {currentStatus !== 'approved' && (
                  <button
                    type="button"
                    className="ps-btn-action btn-sm"
                    disabled={isUpdating}
                    onClick={() => void handleTriage('approved')}
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>Approve</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className="ps-drawer-footer-close"
            onClick={onClose}
          >
            Close
          </button>
        </footer>
      </div>
    </div>
  );
};

export const FindingDetailDrawer: React.FC<FindingDetailDrawerProps> = ({
  finding,
  isOpen,
  onClose,
  onFindingUpdated,
  isPublishedExample = false,
  matchedFile = null,
  onViewVerifiedLine,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  if (!isOpen || !finding) return null;

  return (
    <FindingDetailContent
      key={finding.id}
      finding={finding}
      isPublishedExample={isPublishedExample}
      matchedFile={matchedFile}
      onClose={onClose}
      onFindingUpdated={onFindingUpdated}
      onViewVerifiedLine={onViewVerifiedLine}
    />
  );
};
