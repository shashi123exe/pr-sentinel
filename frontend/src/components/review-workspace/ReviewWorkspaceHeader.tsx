import React from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Eye,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  ScanSearch,
  Trash2,
  User,
  XCircle,
} from 'lucide-react';
import type { ReviewOut } from '../../types/api';
import { ProgressStepper } from '../workflow/ProgressStepper';
import {
  formatAnalysisModeLabel,
  isNonRoutineReviewWarning,
  isSafeHttpUrl,
} from '../../utils/reviewWorkspace';

interface ReviewWorkspaceHeaderProps {
  review: ReviewOut;
  activeTab: 'findings' | 'files';
  findingsCount: number | null;
  filesCount?: number | null;
  returnTo: string;
  returnLabel: string;
  isRefreshing: boolean;
  canPublish: boolean;
  canDelete: boolean;
  runDetailsOpen: boolean;
  showTabs?: boolean;
  hideOnMobile?: boolean;
  hideRefresh?: boolean;
  onToggleRunDetails: () => void;
  onRefresh: () => void;
  onOpenPublish?: () => void;
  onOpenDelete?: () => void;
}

export const ReviewWorkspaceHeader: React.FC<ReviewWorkspaceHeaderProps> = ({
  review,
  activeTab,
  findingsCount,
  filesCount,
  returnTo,
  returnLabel,
  isRefreshing,
  canPublish,
  canDelete,
  runDetailsOpen,
  showTabs = true,
  hideOnMobile = false,
  hideRefresh = false,
  onToggleRunDetails,
  onRefresh,
  onOpenPublish,
  onOpenDelete,
}) => {
  if (hideOnMobile) {
    return null;
  }

  const isCompleted = review.status === 'completed';
  const isFailed = review.status === 'failed';
  const isProcessing = review.status === 'queued' || review.status === 'running';
  const preAnalysisEmpty =
    (isFailed || isProcessing) &&
    review.current_stage !== 'completed' &&
    review.files_changed === 0 &&
    review.additions === 0 &&
    review.deletions === 0;

  const summary = review.findings_summary || {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    total: 0,
  };

  const prUrlIsSafe = isSafeHttpUrl(review.pr_url);
  const modeLabel = formatAnalysisModeLabel(review.analysis_mode);
  const showNonRoutineNotice = !isProcessing && !isFailed && isNonRoutineReviewWarning(review);

  const effectiveFindingsBadge =
    preAnalysisEmpty || findingsCount === null ? '—' : findingsCount;
  const effectiveFilesCount = preAnalysisEmpty
    ? '—'
    : filesCount !== undefined
      ? filesCount === null
        ? '—'
        : filesCount
      : review.files_changed;

  return (
    <>
      <header className="ps-review-header">
        <div className="ps-review-crumb-bar">
          <div className="ps-review-crumb-left">
            <Link to={returnTo} className="ps-review-back-link">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>{returnLabel}</span>
            </Link>
            <span className="ps-crumb-slash" aria-hidden="true">
              /
            </span>
            {prUrlIsSafe ? (
              <a
                href={review.pr_url}
                target="_blank"
                rel="noreferrer"
                className="ps-review-pr-link font-mono"
              >
                <GitBranch size={14} aria-hidden="true" />
                <span>
                  {review.owner} / {review.repo} #{review.pr_number}
                </span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            ) : (
              <span className="ps-review-pr-link font-mono">
                <GitBranch size={14} aria-hidden="true" />
                <span>
                  {review.owner} / {review.repo} #{review.pr_number}
                </span>
              </span>
            )}
          </div>

          <div className="ps-review-crumb-right">
            {review.is_published_example === true && (
              <span className="ps-published-tag" data-testid="published-example-badge">
                <Eye size={14} aria-hidden="true" />
                <span>Published example</span>
              </span>
            )}
            {!hideRefresh && (
              <button
                type="button"
                className="ps-refresh-btn"
                onClick={onRefresh}
                aria-label="Refresh review"
              >
                <RefreshCw
                  size={14}
                  className={isRefreshing ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
                <span className="ps-refresh-label">Refresh</span>
              </button>
            )}
            {canPublish && isCompleted && onOpenPublish && (
              <button
                type="button"
                className="ps-admin-inline-btn"
                onClick={onOpenPublish}
                data-testid="publish-example-btn"
              >
                {review.is_published_example ? 'Unpublish' : 'Publish'}
              </button>
            )}
            {canDelete && onOpenDelete && (
              <button
                type="button"
                className="ps-admin-delete-btn"
                onClick={onOpenDelete}
                aria-label="Delete review"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="ps-review-title-row">
          <div className="ps-review-title-block">
            <h1 className="ps-review-pr-title">
              {review.pr_title || `Pull Request #${review.pr_number}`}
            </h1>

            <div className="ps-review-meta-line">
              <span className="ps-meta-piece">
                <User size={13} aria-hidden="true" />
                {isProcessing &&
                (!review.pr_author || review.pr_author.toLowerCase() === 'unknown') ? (
                  <span
                    className="skeleton ps-author-skeleton"
                    aria-label="Loading author"
                  />
                ) : (
                  <span>{review.pr_author || 'unknown'}</span>
                )}
              </span>
              {review.base_sha && review.head_sha && (
                <span
                  className="ps-meta-piece font-mono"
                  title={`${review.base_sha} -> ${review.head_sha}`}
                >
                  <GitCommitHorizontal size={13} aria-hidden="true" />
                  <span>
                    {review.base_sha.slice(0, 7)} → {review.head_sha.slice(0, 7)}
                  </span>
                </span>
              )}
              {!preAnalysisEmpty && (
                <>
                  <span className="ps-meta-sep" aria-hidden="true">
                    |
                  </span>
                  <span className="ps-meta-counts font-mono">
                    <span className="ps-count-add">+{review.additions}</span>{' '}
                    <span className="ps-count-del">-{review.deletions}</span>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="ps-review-status-col">
            <div className={`ps-review-status-pill is-${review.status}`}>
              {review.status === 'completed' ? (
                <CheckCircle2 size={15} aria-hidden="true" />
              ) : review.status === 'failed' ? (
                <XCircle size={15} aria-hidden="true" />
              ) : (
                <ScanSearch size={15} aria-hidden="true" />
              )}
              <span className="capitalize">{review.status}</span>
            </div>
            {review.analysis_mode && !isProcessing && (
              <div className="ps-review-mode-line" data-testid="analysis-mode-badge">
                {review.analysis_mode === 'ai_assisted' ? (
                  <Cpu size={14} aria-hidden="true" />
                ) : (
                  <ScanSearch size={14} aria-hidden="true" />
                )}
                <span>{modeLabel}</span>
              </div>
            )}
          </div>
        </div>

        {!isProcessing && (
          <div className="ps-mobile-subsummary">
            <div className="ps-mobile-status-line">
              <span className={`ps-review-status-pill is-${review.status}`}>
                {review.status === 'completed' ? (
                  <CheckCircle2 size={14} aria-hidden="true" />
                ) : (
                  <XCircle size={14} aria-hidden="true" />
                )}
                <span className="capitalize">{review.status}</span>
              </span>
              {review.analysis_mode && (
                <>
                  <span className="ps-dot-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="ps-mobile-mode-text">{modeLabel}</span>
                </>
              )}
            </div>
            <div className="ps-mobile-sub-actions">
              {review.is_published_example === true && (
                <span className="ps-published-tag">
                  <Eye size={13} aria-hidden="true" />
                  <span>Published example</span>
                </span>
              )}
              <button
                type="button"
                className="ps-run-details-toggle"
                aria-expanded={runDetailsOpen}
                aria-controls="ps-run-details-panel"
                onClick={onToggleRunDetails}
              >
                <span>Run details</span>
                <ChevronDown
                  size={14}
                  className={`ps-chevron ${runDetailsOpen ? 'is-open' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        )}
      </header>

      {showTabs && !isProcessing && (
        <div className="ps-tabs-bar">
          <nav className="ps-tabs-left" aria-label="Review sections">
            <Link
              to={`/reviews/${review.id}`}
              className={`ps-tab-item ps-tab-link ${activeTab === 'findings' ? 'is-active' : ''}`}
              aria-current={activeTab === 'findings' ? 'page' : undefined}
            >
              <AlertCircle size={15} aria-hidden="true" />
              <span>Findings</span>
              <span className="ps-tab-badge">{effectiveFindingsBadge}</span>
            </Link>
            <Link
              to={`/reviews/${review.id}/files`}
              className={`ps-tab-item ps-tab-link ${activeTab === 'files' ? 'is-active' : ''}`}
              aria-current={activeTab === 'files' ? 'page' : undefined}
              aria-label={`Files changed (${effectiveFilesCount})`}
            >
              <FileCode2 size={15} aria-hidden="true" />
              <span className="ps-tab-label-long">Files changed</span>
              <span className="ps-tab-label-short" aria-hidden="true">
                Files
              </span>
              <span className="ps-tab-badge">{effectiveFilesCount}</span>
            </Link>
          </nav>

          <button
            type="button"
            className="ps-run-details-toggle ps-desktop-run-toggle"
            aria-expanded={runDetailsOpen}
            aria-controls="ps-run-details-panel"
            onClick={onToggleRunDetails}
            data-testid="run-details-toggle-btn"
          >
            <span>Run details</span>
            <ChevronDown
              size={14}
              className={`ps-chevron ${runDetailsOpen ? 'is-open' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>
      )}

      {runDetailsOpen && !isProcessing && (
        <section
          id="ps-run-details-panel"
          className="ps-run-details-panel"
          aria-label="Run details"
          data-testid="run-details-panel"
        >
          <div className="ps-run-details-grid">
            <div>
              <span className="ps-rd-label">Analysis mode</span>
              <span className="ps-rd-val">{modeLabel}</span>
            </div>
            <div>
              <span className="ps-rd-label">Created</span>
              <span className="ps-rd-val">
                {new Date(review.created_at).toLocaleString()}
              </span>
            </div>
            {review.completed_at && (
              <div>
                <span className="ps-rd-label">Completed</span>
                <span className="ps-rd-val">
                  {new Date(review.completed_at).toLocaleString()}
                </span>
              </div>
            )}
            {!preAnalysisEmpty && (
              <div>
                <span className="ps-rd-label">Severity totals</span>
                <span className="ps-rd-val">
                  {summary.critical} critical · {summary.high} high · {summary.medium} medium ·{' '}
                  {summary.low} low
                  {review.dropped_findings_count > 0
                    ? ` · ${review.dropped_findings_count} unverified dropped`
                    : ''}
                </span>
              </div>
            )}
            {review.base_sha && (
              <div className="ps-rd-wide">
                <span className="ps-rd-label">Commit range</span>
                <span className="ps-rd-val font-mono">
                  {review.base_sha} → {review.head_sha}
                </span>
              </div>
            )}
            {(review.llm_model || (review.ai_requests_count ?? 0) > 0) && (
              <div className="ps-rd-wide">
                <span className="ps-rd-label">AI execution telemetry</span>
                <span className="ps-rd-val font-mono">
                  Model: {review.llm_model || 'none'} · Requests: {review.ai_requests_count ?? 0} ·
                  Tokens in/out: {review.llm_tokens_in}/{review.llm_tokens_out}
                </span>
              </div>
            )}
          </div>

          {review.warnings && review.warnings.length > 0 && (
            <ul className="ps-rd-warnings">
              {review.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}

          <div className="ps-rd-stepper-wrap">
            <ProgressStepper
              currentStage={review.current_stage}
              status={review.status}
              progressPercent={review.progress_percent}
              analysisMode={review.analysis_mode}
              warnings={review.warnings}
              aiRequestsCount={review.ai_requests_count}
              llmTokensIn={review.llm_tokens_in}
              llmTokensOut={review.llm_tokens_out}
            />
          </div>
        </section>
      )}

      {showNonRoutineNotice && (
        <div className="ps-review-notice is-warning" role="status">
          <AlertTriangle size={17} aria-hidden="true" />
          <div className="ps-review-notice-copy">
            <span>
              {review.analysis_mode === 'quota_exhausted'
                ? 'AI review quota was exhausted; displaying deterministic static analysis results only.'
                : review.truncated
                  ? 'Diff exceeded configured file/size cap and was partially truncated before analysis.'
                  : review.warnings?.[0] || 'This review completed with partial coverage.'}
            </span>
          </div>
        </div>
      )}
    </>
  );
};
