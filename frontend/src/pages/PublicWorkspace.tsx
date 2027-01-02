import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  Cpu,
  History as HistoryIcon,
  RefreshCw,
  ScanSearch,
} from 'lucide-react';
import layersDarkSvg from '../assets/Layers-Dark.svg';
import layersLightSvg from '../assets/Layers-Light.svg';
import { apiClient, ApiClientError } from '../api/client';
import { validateExampleDetails } from '../utils/exampleValidation';
import { useCapabilities } from '../context/capabilitiesStore';
import { useResolvedTheme } from '../hooks/useTheme';
import type { CapabilitiesOut, FindingOut, ReviewFileOut, ReviewListItem } from '../types/api';
import { formatBytesCompact, formatRetryAfter } from '../utils/diffExcerpt';
import { ReviewSubmitForm } from '../components/review/ReviewSubmitForm';
import { ExampleReviewCard } from '../components/workspace/ExampleReviewCard';
import { FindingDetailDrawer } from '../components/findings/FindingDetailDrawer';
import { StatusPill } from '../components/badges/StatusPill';

function formatLocalResetTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) return null;
  try {
    // Round up to the next whole minute so displayed time is never early
    const rounded = new Date(parsedMs);
    if (rounded.getSeconds() > 0 || rounded.getMilliseconds() > 0) {
      rounded.setSeconds(0, 0);
      rounded.setMinutes(rounded.getMinutes() + 1);
    }
    return rounded.toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return null;
  }
}

function describeModeStatus(capabilities: CapabilitiesOut): {
  label: string;
  isWarning: boolean;
  isAiAssisted: boolean;
  disabled: boolean;
  disabledReason: string | null;
} {
  const { limits } = capabilities;
  if (!capabilities.public_submissions_enabled) {
    return {
      label: 'Public submissions disabled',
      isWarning: true,
      isAiAssisted: false,
      disabled: true,
      disabledReason: 'Public pull request submissions are currently disabled on this server.',
    };
  }

  if (capabilities.public_github_rate_limited) {
    const localTime = formatLocalResetTime(capabilities.public_github_reset_at);
    return {
      label: 'GitHub rate limit active',
      isWarning: true,
      isAiAssisted: false,
      disabled: true,
      disabledReason: localTime
        ? `GitHub is temporarily limiting requests. Please try again after ${localTime}.`
        : 'GitHub is temporarily limiting requests. Please try again later.',
    };
  }

  const queueFull =
    limits.max_concurrent_reviews > 0 &&
    limits.active_reviews_count >= limits.max_concurrent_reviews;
  const visitorExhausted = limits.visitor_daily_reviews_remaining === 0;
  const globalExhausted = limits.global_daily_reviews_remaining === 0;

  if (visitorExhausted || globalExhausted || !capabilities.public_submissions_available) {
    if (queueFull) {
      return {
        label: 'Queue at capacity',
        isWarning: true,
        isAiAssisted: false,
        disabled: true,
        disabledReason: 'Another public review is currently running. Retry in a moment.',
      };
    }
    let retryText = '';
    if (limits.next_quota_reset_at) {
      const resetMs = Date.parse(limits.next_quota_reset_at);
      if (Number.isFinite(resetMs)) {
        const diffSec = Math.ceil((resetMs - Date.now()) / 1000);
        if (diffSec > 0) {
          retryText = ` Next slot opens in ${formatRetryAfter(diffSec)}.`;
        }
      }
    }
    return {
      label: 'Daily limit reached',
      isWarning: true,
      isAiAssisted: false,
      disabled: true,
      disabledReason: `Review limit reached. You can still explore published reviews.${retryText}`,
    };
  }

  if (capabilities.ai_review_available && capabilities.ai_review_mode === 'ai_assisted') {
    return {
      label: 'AI + static analysis',
      isWarning: false,
      isAiAssisted: true,
      disabled: false,
      disabledReason: null,
    };
  }

  if (capabilities.ai_review_mode === 'quota_exhausted') {
    return {
      label: 'Static analysis only (AI quota exhausted)',
      isWarning: true,
      isAiAssisted: false,
      disabled: false,
      disabledReason: null,
    };
  }

  return {
    label: 'Static analysis only',
    isWarning: false,
    isAiAssisted: false,
    disabled: false,
    disabledReason: null,
  };
}

export const PublicWorkspace: React.FC = () => {
  const theme = useResolvedTheme();
  const { capabilities, isAdmin } = useCapabilities();

  const [limitsOpen, setLimitsOpen] = useState(false);

  const [exampleReview, setExampleReview] = useState<ReviewListItem | null>(null);
  const [exampleFiles, setExampleFiles] = useState<ReviewFileOut[]>([]);
  const [exampleFindings, setExampleFindings] = useState<FindingOut[]>([]);
  const [recentReviews, setRecentReviews] = useState<ReviewListItem[]>([]);
  const [isLoadingExample, setIsLoadingExample] = useState(true);
  const [isLoadingExampleDetails, setIsLoadingExampleDetails] = useState(false);
  const [exampleError, setExampleError] = useState<string | null>(null);
  const [exampleDetailsError, setExampleDetailsError] = useState<string | null>(null);
  const [contractGapMessage, setContractGapMessage] = useState<string | null>(null);
  const [selectedFinding, setSelectedFinding] = useState<FindingOut | null>(null);
  const lastLoadedExampleIdRef = useRef<string | null>(null);

  const loadGenerationRef = useRef(0);

  const loadWorkspaceData = useCallback(async (silentStart = false) => {
    const generation = ++loadGenerationRef.current;
    if (!silentStart) {
      setIsLoadingExample(true);
      setExampleError(null);
      setExampleDetailsError(null);
      setContractGapMessage(null);
    }

    try {
      const [examplesPage, minePage] = await Promise.all([
        apiClient.listReviews(
          { scope: 'examples', page: 1, page_size: 10 },
          { includeAuth: false }
        ),
        apiClient
          .listReviews(
            { scope: 'mine', page: 1, page_size: 5 },
            { includeAuth: false }
          )
          .catch(() => null),
      ]);

      if (generation !== loadGenerationRef.current) return;

      const exampleItems = examplesPage.items || [];
      let selectedExampleId: string | null = null;
      if (
        exampleItems.length > 0 &&
        exampleItems.every((item) => typeof item.is_published_example !== 'boolean')
      ) {
        setExampleReview(null);
        setExampleFiles([]);
        setExampleFindings([]);
        setContractGapMessage(
          'Published example preview omitted: API response did not include is_published_example verification.'
        );
      } else {
        const verifiedCompleted = exampleItems.find(
          (item) => item.is_published_example === true && item.status === 'completed'
        );

        if (verifiedCompleted) {
          selectedExampleId = verifiedCompleted.id;
          setExampleReview(verifiedCompleted);
          setExampleDetailsError(null);
          setIsLoadingExampleDetails(true);
          try {
            const [filesResult, findingsResult] = await Promise.allSettled([
              apiClient.listReviewFiles(
                verifiedCompleted.id,
                { page: 1, page_size: 20 },
                { includeAuth: false }
              ),
              apiClient.listReviewFindings(
                verifiedCompleted.id,
                { page: 1, page_size: 20 },
                { includeAuth: false }
              ),
            ]);
            if (generation !== loadGenerationRef.current) return;

            const rejections: unknown[] = [];
            if (filesResult.status === 'rejected') rejections.push(filesResult.reason);
            if (findingsResult.status === 'rejected') rejections.push(findingsResult.reason);

            if (rejections.length > 0) {
              const hasAuthOrGone = rejections.some(
                (err) =>
                  err instanceof ApiClientError &&
                  (err.status === 401 || err.status === 403 || err.status === 404)
              );
              if (hasAuthOrGone || lastLoadedExampleIdRef.current !== verifiedCompleted.id) {
                lastLoadedExampleIdRef.current = null;
                setExampleFiles([]);
                setExampleFindings([]);
                setExampleDetailsError(
                  'Example details are temporarily unavailable. Please retry or open the full review.'
                );
              } else {
                // Both endpoints settled and every rejection was transient:
                // keep last valid results for the same verified review ID.
                setExampleDetailsError(
                  'Showing previously loaded results. Refresh failed.'
                );
              }
            } else if (
              filesResult.status === 'fulfilled' &&
              findingsResult.status === 'fulfilled'
            ) {
              const validated = validateExampleDetails(
                verifiedCompleted,
                filesResult.value,
                findingsResult.value
              );

              if (validated.status === 'inconsistent') {
                lastLoadedExampleIdRef.current = null;
                setExampleFiles([]);
                setExampleFindings([]);
                setExampleDetailsError(validated.reason);
              } else {
                lastLoadedExampleIdRef.current = verifiedCompleted.id;
                setExampleFiles(validated.files);
                setExampleFindings(validated.findings);
                setExampleDetailsError(null);
              }
            }
          } finally {
            if (generation === loadGenerationRef.current) {
              setIsLoadingExampleDetails(false);
            }
          }
        } else {
          lastLoadedExampleIdRef.current = null;
          setExampleReview(null);
          setExampleFiles([]);
          setExampleFindings([]);
          setExampleDetailsError(null);
        }
      }

      if (minePage && Array.isArray(minePage.items)) {
        setRecentReviews(
          selectedExampleId
            ? minePage.items.filter((item) => item.id !== selectedExampleId)
            : minePage.items
        );
      } else {
        setRecentReviews([]);
      }
    } catch (err) {
      if (generation !== loadGenerationRef.current) return;
      setExampleReview(null);
      setExampleFiles([]);
      setExampleFindings([]);
      setExampleError(
        err instanceof Error ? err.message : 'Failed to load published examples.'
      );
    } finally {
      if (generation === loadGenerationRef.current) {
        setIsLoadingExample(false);
      }
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => loadWorkspaceData(true));
  }, [loadWorkspaceData]);

  useEffect(() => {
    const handleAuthBoundaryChange = () => {
      setSelectedFinding(null);
      setRecentReviews([]);
      loadWorkspaceData();
    };
    window.addEventListener('pr-sentinel:admin-logout', handleAuthBoundaryChange);
    window.addEventListener('pr-sentinel:token-updated', handleAuthBoundaryChange);
    return () => {
      window.removeEventListener('pr-sentinel:admin-logout', handleAuthBoundaryChange);
      window.removeEventListener('pr-sentinel:token-updated', handleAuthBoundaryChange);
    };
  }, [loadWorkspaceData]);

  const modeInfo = capabilities ? describeModeStatus(capabilities) : null;
  const visitorRem = capabilities?.limits?.visitor_daily_reviews_remaining;
  const globalRem = capabilities?.limits?.global_daily_reviews_remaining;
  const remainingReviews =
    visitorRem != null && globalRem != null
      ? Math.min(visitorRem, globalRem)
      : (visitorRem ?? globalRem ?? null);

  const submissionBlockedForVisitor = Boolean(modeInfo?.disabled && !isAdmin);

  return (
    <div className="ps-workspace-page">
      <section className="ps-hero">
        <div className="ps-hero-main">
          <h1 className="ps-hero-title">
            Review a pull request<span className="ps-hero-dot">.</span>
          </h1>
          <p className="ps-hero-subtitle">
            Check a public GitHub pull request for issues in the changed code.
          </p>

          <ReviewSubmitForm
            variant="hero"
            disabled={submissionBlockedForVisitor}
            disabledReason={modeInfo?.disabledReason ?? null}
          />

          {capabilities && modeInfo && (
            <div className="ps-capabilities-block" data-testid="public-mode-banner">
              <div className="ps-capabilities-line">
                <span
                  className={`ps-mode-status ${modeInfo.isWarning ? 'is-warning' : ''}`}
                >
                  {modeInfo.isAiAssisted ? (
                    <Cpu size={14} aria-hidden="true" />
                  ) : (
                    <ScanSearch size={14} aria-hidden="true" />
                  )}
                  <span>{modeInfo.label}</span>
                </span>

                {remainingReviews !== null && (
                  <>
                    <span className="ps-dot-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="ps-remaining-text">
                      {remainingReviews} {remainingReviews === 1 ? 'review' : 'reviews'} left
                    </span>
                  </>
                )}

                <span className="ps-dot-sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="ps-limits-toggle"
                  aria-expanded={limitsOpen}
                  aria-controls="ps-limits-panel"
                  onClick={() => setLimitsOpen((prev) => !prev)}
                  data-testid="limits-disclosure-btn"
                >
                  <span>Limits</span>
                  <ChevronDown
                    size={14}
                    className={`ps-chevron ${limitsOpen ? 'is-open' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </div>

              {modeInfo.disabledReason && (
                <p className="ps-mode-helper">{modeInfo.disabledReason}</p>
              )}

              <div
                id="ps-limits-panel"
                className={`ps-limits-disclosure ${limitsOpen ? 'is-open' : ''}`}
                role="region"
                aria-label="Public Review Limits"
                hidden={!limitsOpen}
              >
                <div className="ps-limits-panel">
                  <dl className="ps-limits-grid">
                    {capabilities.limits.max_files != null && (
                      <div className="ps-limit-item">
                        <dt>Max files per PR</dt>
                        <dd>{capabilities.limits.max_files} files</dd>
                      </div>
                    )}
                    {capabilities.limits.max_diff_bytes != null && (
                      <div className="ps-limit-item">
                        <dt>Max diff size</dt>
                        <dd>{formatBytesCompact(capabilities.limits.max_diff_bytes)}</dd>
                      </div>
                    )}
                    {capabilities.limits.visitor_daily_reviews_limit != null && (
                      <div className="ps-limit-item">
                        <dt>Session allowance (rolling 24h)</dt>
                        <dd>
                          {capabilities.limits.visitor_daily_reviews_remaining != null
                            ? `${capabilities.limits.visitor_daily_reviews_remaining} of ${capabilities.limits.visitor_daily_reviews_limit} remaining`
                            : `${capabilities.limits.visitor_daily_reviews_limit} per 24h`}
                        </dd>
                      </div>
                    )}
                    {capabilities.limits.global_daily_reviews_limit != null && (
                      <div className="ps-limit-item">
                        <dt>Shared allowance (rolling 24h)</dt>
                        <dd>
                          {capabilities.limits.global_daily_reviews_remaining != null
                            ? `${capabilities.limits.global_daily_reviews_remaining} of ${capabilities.limits.global_daily_reviews_limit} remaining`
                            : `${capabilities.limits.global_daily_reviews_limit} per 24h`}
                        </dd>
                      </div>
                    )}
                    {capabilities.limits.max_concurrent_reviews != null && (
                      <div className="ps-limit-item">
                        <dt>Active queue capacity</dt>
                        <dd>
                          {capabilities.limits.active_reviews_count} of{' '}
                          {capabilities.limits.max_concurrent_reviews} running
                        </dd>
                      </div>
                    )}
                    {capabilities.limits.ai_daily_requests_limit != null && (
                      <div className="ps-limit-item">
                        <dt>Daily AI request budget</dt>
                        <dd>
                          {capabilities.ai_review_available
                            ? capabilities.limits.ai_daily_requests_remaining != null
                              ? `${capabilities.limits.ai_daily_requests_remaining} of ${capabilities.limits.ai_daily_requests_limit} remaining`
                              : `${capabilities.limits.ai_daily_requests_limit} per rolling 24h`
                            : 'AI disabled (static only)'}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="ps-hero-art" aria-hidden="true">
          <img
            src={theme === 'light' ? layersLightSvg : layersDarkSvg}
            alt=""
            width={435}
            height={325}
            className="ps-hero-illustration"
          />
        </div>
      </section>

      <hr className="ps-divider" />

      {isLoadingExample ? (
        <section className="ps-example-section" aria-label="Loading example review">
          <div className="ps-example-header-row">
            <h2 className="ps-section-title">Example review</h2>
          </div>
          <div className="ps-example-card ps-example-skeleton">
            <div className="skeleton" style={{ height: '18px', width: '28%' }} />
            <div className="skeleton" style={{ height: '24px', width: '54%' }} />
            <div className="skeleton" style={{ height: '164px', width: '100%' }} />
          </div>
        </section>
      ) : exampleError ? (
        <section className="ps-example-section" aria-label="Example review unavailable">
          <div className="ps-example-header-row">
            <h2 className="ps-section-title">Example review</h2>
          </div>
          <div className="ps-empty-example-card" role="alert">
            <AlertCircle size={18} className="text-danger" aria-hidden="true" />
            <div className="ps-empty-example-copy">
              <p className="ps-empty-example-title">Unable to load published examples</p>
              <p className="ps-empty-example-desc">{exampleError}</p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadWorkspaceData(false)}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        </section>
      ) : contractGapMessage ? (
        <section className="ps-example-section" aria-label="Example metadata unavailable">
          <div className="ps-example-header-row">
            <h2 className="ps-section-title">Example review</h2>
            <Link to="/history" className="ps-open-review-link">
              <span>Browse history</span>
              <ArrowRight size={15} className="ps-arrow-accent" aria-hidden="true" />
            </Link>
          </div>
          <div className="ps-empty-example-card" role="status">
            <AlertCircle size={18} aria-hidden="true" />
            <div className="ps-empty-example-copy">
              <p className="ps-empty-example-title">Published example verification missing</p>
              <p className="ps-empty-example-desc">{contractGapMessage}</p>
            </div>
          </div>
        </section>
      ) : exampleReview ? (
        <ExampleReviewCard
          review={exampleReview}
          files={exampleFiles}
          findings={exampleFindings}
          isLoadingDetails={isLoadingExampleDetails}
          detailsError={exampleDetailsError}
          onRetryDetails={() => void loadWorkspaceData(false)}
          onInspectFinding={setSelectedFinding}
        />
      ) : (
        <section
          className="ps-example-section"
          aria-label="No published example review"
          data-testid="empty-examples-state"
        >
          <div className="ps-example-header-row">
            <h2 className="ps-section-title">Example review</h2>
          </div>
          <div className="ps-empty-example-card">
            <div className="ps-empty-example-copy">
              <p className="ps-empty-example-title">No published reviews yet</p>
              <p className="ps-empty-example-desc">
                {submissionBlockedForVisitor
                  ? 'New pull request submissions are temporarily unavailable. You can still browse existing review records in History.'
                  : 'Submit a public GitHub pull request above to start an analysis, or view existing review records in History.'}
              </p>
            </div>
            <Link to="/history" className="btn btn-secondary btn-sm">
              <HistoryIcon size={14} aria-hidden="true" />
              <span>View History</span>
            </Link>
          </div>
        </section>
      )}

      {recentReviews.length > 0 && (
        <section
          className="ps-recent-section"
          aria-labelledby="ps-recent-heading"
          data-testid="visitor-recent-reviews"
        >
          <div className="ps-example-header-row">
            <h2 id="ps-recent-heading" className="ps-section-title">
              Your recent activity
            </h2>
            <Link to="/history" className="ps-open-review-link">
              <span>All history</span>
              <ArrowRight size={15} className="ps-arrow-accent" aria-hidden="true" />
            </Link>
          </div>

          <div className="ps-recent-list">
            {recentReviews.map((rev) => (
              <Link key={rev.id} to={`/reviews/${rev.id}`} className="ps-recent-row">
                <div className="ps-recent-main">
                  <span className="ps-recent-repo">
                    {rev.owner}/{rev.repo} #{rev.pr_number}
                  </span>
                  <span className="ps-recent-title">{rev.pr_title}</span>
                </div>
                <div className="ps-recent-meta">
                  <StatusPill status={rev.status} size="sm" />
                  <span className="ps-recent-count">
                    {rev.status === 'queued' || rev.status === 'running'
                      ? 'Processing'
                      : rev.status === 'failed' &&
                          (rev.findings_summary?.total ?? 0) === 0
                        ? 'Analysis unavailable'
                        : `${rev.findings_summary?.total ?? 0} ${(rev.findings_summary?.total ?? 0) === 1 ? 'finding' : 'findings'}`}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <FindingDetailDrawer
        finding={selectedFinding}
        isOpen={Boolean(selectedFinding)}
        onClose={() => setSelectedFinding(null)}
      />
    </div>
  );
};
