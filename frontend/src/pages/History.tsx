import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  GitPullRequest,
  History as HistoryIcon,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useCapabilities } from '../context/capabilitiesStore';
import type { ReviewListItem, ReviewStatus } from '../types/api';
import { isSafeHttpUrl } from '../utils/reviewWorkspace';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner } from '../components/common/ErrorBanner';
import { Pagination } from '../components/common/Pagination';
import { Skeleton } from '../components/common/Skeleton';

const PAGE_SIZE = 20;

function useNarrowHistoryBreakpoint(): boolean {
  const [isNarrow, setIsNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(max-width: 768px)');
    const onChange = (evt: MediaQueryListEvent) => setIsNarrow(evt.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isNarrow;
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) return 'Yesterday';

  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

function isPreAnalysisFailure(rev: ReviewListItem): boolean {
  return (
    rev.status === 'failed' &&
    rev.current_stage !== 'completed' &&
    rev.files_changed === 0 &&
    rev.additions === 0 &&
    rev.deletions === 0
  );
}

export const History: React.FC = () => {
  const isNarrow = useNarrowHistoryBreakpoint();
  const {
    hasProvider,
    capabilities,
    isLoadingCapabilities,
    isPublicDemoMode,
    isAdmin,
  } = useCapabilities();

  const [reviews, setReviews] = useState<ReviewListItem[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [hasLoadedHistory, setHasLoadedHistory] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);

  const includeAuth =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canManageAdmin =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canPublishExamples =
    hasProvider && !isLoadingCapabilities && isPublicDemoMode && isAdmin;
  const newReviewHref =
    hasProvider && isPublicDemoMode && !isAdmin ? '/' : '/new';
  const showNewReviewButton =
    !hasProvider ||
    isAdmin ||
    Boolean(
      capabilities?.public_submissions_enabled &&
        capabilities?.public_submissions_available
    );

  // Filters (never stored persistently)
  const [statusFilter, setStatusFilter] = useState<ReviewStatus | ''>('');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [repoFilter, setRepoFilter] = useState('');
  const [page, setPage] = useState(1);

  const debouncedOwner = useDebouncedValue(ownerFilter, 260);
  const debouncedRepo = useDebouncedValue(repoFilter, 260);

  // Mobile filter sheet drafts
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState(false);
  const [draftStatus, setDraftStatus] = useState<ReviewStatus | ''>('');
  const [draftOwner, setDraftOwner] = useState('');
  const [draftRepo, setDraftRepo] = useState('');
  const mobileFilterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileFilterCloseRef = useRef<HTMLButtonElement | null>(null);
  const wasFilterSheetOpenRef = useRef(false);

  // Row action menu & dialogs
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReviewListItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [publishTarget, setPublishTarget] = useState<ReviewListItem | null>(null);
  const [isUpdatingPublication, setIsUpdatingPublication] = useState(false);

  const requestGenRef = useRef(0);

  // Clear private state immediately when auth role or token changes
  useEffect(() => {
    const handleAuthChange = () => {
      requestGenRef.current += 1;
      setReviews([]);
      setTotalCount(0);
      setHasLoadedHistory(false);
      setOpenMenuId(null);
      setDeleteTarget(null);
      setPublishTarget(null);
      setIsFilterSheetOpen(false);
      setErrorMessage(null);
      setPage(1);
      setIsLoading(true);
      setRefreshTrigger((prev) => prev + 1);
    };

    window.addEventListener('pr-sentinel:token-updated', handleAuthChange);
    window.addEventListener('pr-sentinel:admin-logout', handleAuthChange);
    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleAuthChange);
      window.removeEventListener('pr-sentinel:admin-logout', handleAuthChange);
    };
  }, []);

  // Close row action menu on outside click or Escape
  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  // Mobile filter sheet scroll lock, focus, and Escape close
  useEffect(() => {
    if (!isFilterSheetOpen) {
      if (wasFilterSheetOpenRef.current) {
        wasFilterSheetOpenRef.current = false;
        requestAnimationFrame(() => mobileFilterTriggerRef.current?.focus());
      }
      return;
    }

    wasFilterSheetOpenRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const rafId = window.requestAnimationFrame(() => {
      mobileFilterCloseRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsFilterSheetOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFilterSheetOpen]);

  useEffect(() => {
    if (hasProvider && isLoadingCapabilities) {
      return;
    }

    const gen = ++requestGenRef.current;
    const listParams = {
      status: statusFilter || undefined,
      owner: debouncedOwner.trim() || undefined,
      repo: debouncedRepo.trim() || undefined,
      page,
      page_size: PAGE_SIZE,
    };

    const listPromise = includeAuth
      ? apiClient.listReviews(listParams)
      : apiClient.listReviews(listParams, { includeAuth: false });

    listPromise
      .then((data) => {
        if (gen !== requestGenRef.current) return;
        setReviews(data.items);
        setTotalCount(data.total);
        setHasLoadedHistory(true);
        setErrorMessage(null);
      })
      .catch((err) => {
        if (gen !== requestGenRef.current) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to retrieve review history.'
        );
      })
      .finally(() => {
        if (gen === requestGenRef.current) {
          setIsLoading(false);
        }
      });
  }, [
    statusFilter,
    debouncedOwner,
    debouncedRepo,
    page,
    refreshTrigger,
    includeAuth,
    hasProvider,
    isLoadingCapabilities,
  ]);

  const handleManualRefresh = () => {
    setOpenMenuId(null);
    setIsLoading(true);
    setRefreshTrigger((prev) => prev + 1);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    try {
      await apiClient.deleteReview(deleteTarget.id);
      setDeleteTarget(null);
      // If we deleted the only item on a page > 1, step back safely
      if (reviews.length === 1 && page > 1) {
        setPage((prev) => prev - 1);
      }
      setIsLoading(true);
      setRefreshTrigger((prev) => prev + 1);
    } catch (err) {
      setDeleteTarget(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to delete review record.'
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePublishConfirm = async () => {
    if (!publishTarget || isUpdatingPublication) return;
    const nextPublished = !publishTarget.is_published_example;
    setIsUpdatingPublication(true);
    try {
      const updated = await apiClient.updateReviewPublication(publishTarget.id, {
        is_published_example: nextPublished,
        verified_safe_for_public: nextPublished,
      });
      setReviews((prev) =>
        prev.map((r) =>
          r.id === updated.id
            ? {
                ...r,
                is_published_example: updated.is_published_example,
                published_at: updated.published_at,
              }
            : r
        )
      );
      setPublishTarget(null);
    } catch (err) {
      setPublishTarget(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update example publication status.'
      );
    } finally {
      setIsUpdatingPublication(false);
    }
  };

  const handleClearFilters = () => {
    setStatusFilter('');
    setOwnerFilter('');
    setRepoFilter('');
    setPage(1);
    setIsLoading(true);
  };

  const openMobileFilterSheet = () => {
    setDraftStatus(statusFilter);
    setDraftOwner(ownerFilter);
    setDraftRepo(repoFilter);
    setIsFilterSheetOpen(true);
  };

  const applyMobileFilters = () => {
    setStatusFilter(draftStatus);
    setOwnerFilter(draftOwner);
    setRepoFilter(draftRepo);
    setPage(1);
    setIsLoading(true);
    setIsFilterSheetOpen(false);
  };

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (statusFilter) count += 1;
    if (ownerFilter.trim()) count += 1;
    if (repoFilter.trim()) count += 1;
    return count;
  }, [statusFilter, ownerFilter, repoFilter]);
  const hasActiveFilters = activeFilterCount > 0;

  const renderStatusCell = (status: ReviewStatus) => {
    if (status === 'completed') {
      return (
        <span className="ps-hist-status is-completed">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>Completed</span>
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="ps-hist-status is-failed">
          <XCircle size={15} aria-hidden="true" />
          <span>Failed</span>
        </span>
      );
    }
    if (status === 'running') {
      return (
        <span className="ps-hist-status is-running">
          <ScanSearch size={15} aria-hidden="true" />
          <span>Running</span>
        </span>
      );
    }
    return (
      <span className="ps-hist-status is-queued">
        <Clock size={15} aria-hidden="true" />
        <span>Queued</span>
      </span>
    );
  };

  const renderFindingsCell = (rev: ReviewListItem) => {
    if (rev.status === 'queued' || rev.status === 'running' || rev.status === 'failed') {
      return <span className="ps-hist-muted">—</span>;
    }

    const s = rev.findings_summary;
    if (!s) return <span className="ps-hist-muted">—</span>;

    const parts: React.ReactNode[] = [];
    if (s.critical > 0) {
      parts.push(
        <span key="c" className="ps-sev-text is-critical">
          {s.critical} critical
        </span>
      );
    }
    if (s.high > 0) {
      parts.push(
        <span key="h" className="ps-sev-text is-high">
          {s.high} high
        </span>
      );
    }
    if (s.medium > 0) {
      parts.push(
        <span key="m" className="ps-sev-text is-medium">
          {s.medium} medium
        </span>
      );
    }
    if (s.low > 0) {
      parts.push(
        <span key="l" className="ps-sev-text is-low">
          {s.low} low
        </span>
      );
    }

    if (parts.length === 0) {
      return <span className="ps-hist-none">No findings</span>;
    }

    return (
      <span className="ps-hist-findings-list">
        {parts.map((part, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <span className="ps-dot-sep" aria-hidden="true"> · </span>}
            {part}
          </React.Fragment>
        ))}
      </span>
    );
  };

  const renderChangesCell = (rev: ReviewListItem) => {
    if (isPreAnalysisFailure(rev)) {
      return <span className="ps-hist-muted">—</span>;
    }
    return (
      <span className="ps-hist-changes font-mono">
        <span className="ps-diff-add">+{rev.additions}</span>
        <span className="ps-diff-del">-{rev.deletions}</span>
      </span>
    );
  };

  const subtitleText =
    hasProvider && isPublicDemoMode
      ? isAdmin
        ? 'Manage reviews and choose which examples visitors can open.'
        : 'Reviews from this browser and examples published by the admin.'
      : 'Browse pull request reviews, statuses, and saved findings.';

  const footerNoteText =
    hasProvider && isPublicDemoMode
      ? isAdmin
        ? 'Published examples are visible to everyone.'
        : 'Published examples can be opened without using your review quota. Anonymous reviews stay tied to this browser session.'
      : null;

  return (
    <div className="ps-hist-page" data-testid="history-page">
      <div className="ps-hist-header">
        <div>
          <h1 className="ps-hist-title">Review history</h1>
          <p className="ps-hist-subtitle">{subtitleText}</p>
        </div>

        <div className="ps-hist-header-actions">
          <button
            type="button"
            className="ps-hist-refresh-btn"
            onClick={handleManualRefresh}
            disabled={isLoading}
            aria-label="Refresh history"
          >
            <RefreshCw
              size={15}
              className={isLoading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            <span className="ps-hist-refresh-label">Refresh</span>
          </button>

          {showNewReviewButton && (
            <Link to={newReviewHref} className="ps-btn-action ps-hist-new-btn">
              <Plus size={16} aria-hidden="true" />
              <span>New review</span>
            </Link>
          )}
        </div>
      </div>

      {errorMessage && hasLoadedHistory && (
        <div className="mb-4">
          <ErrorBanner
            message={errorMessage}
            onDismiss={() => setErrorMessage(null)}
            onRetry={handleManualRefresh}
          />
        </div>
      )}

      {/* Filter Toolbar (Desktop vs Mobile Sheet Trigger) */}
      {!isNarrow ? (
        <div className="ps-hist-filters-desktop">
          <div className="ps-hist-filters-left">
            <select
              className="ps-hist-select"
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setIsLoading(true);
                setStatusFilter(e.target.value as ReviewStatus | '');
              }}
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="completed">Completed</option>
              <option value="running">Running</option>
              <option value="queued">Queued</option>
              <option value="failed">Failed</option>
            </select>

            <div className="ps-hist-search-wrap">
              <Search size={14} className="ps-hist-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="ps-hist-input"
                placeholder="Repository owner"
                aria-label="Filter by repository owner"
                value={ownerFilter}
                onChange={(e) => {
                  setPage(1);
                  setIsLoading(true);
                  setOwnerFilter(e.target.value);
                }}
              />
            </div>

            <div className="ps-hist-search-wrap">
              <Search size={14} className="ps-hist-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="ps-hist-input"
                placeholder="Repository name"
                aria-label="Filter by repository name"
                value={repoFilter}
                onChange={(e) => {
                  setPage(1);
                  setIsLoading(true);
                  setRepoFilter(e.target.value);
                }}
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                className="ps-hist-clear-btn"
                onClick={handleClearFilters}
              >
                <X size={13} aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>

          <div className="ps-hist-count" data-testid="history-total-count">
            {errorMessage && !hasLoadedHistory
              ? '—'
              : `${totalCount} ${totalCount === 1 ? 'review' : 'reviews'}`}
          </div>
        </div>
      ) : (
        <div className="ps-hist-filters-mobile is-visible">
          <button
            ref={mobileFilterTriggerRef}
            type="button"
            className={`ps-hist-mobile-filter-btn ${hasActiveFilters ? 'is-active' : ''}`}
            onClick={openMobileFilterSheet}
            aria-haspopup="dialog"
            aria-expanded={isFilterSheetOpen}
            data-testid="mobile-history-filters-btn"
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="ps-filter-badge">{activeFilterCount}</span>
            )}
          </button>

          <span className="ps-hist-count" data-testid="history-total-count">
            {errorMessage && !hasLoadedHistory
              ? '—'
              : `${totalCount} ${totalCount === 1 ? 'review' : 'reviews'}`}
          </span>
        </div>
      )}

      {/* Main List Container */}
      <div className="ps-hist-card">
        {isLoading ? (
          <div className="ps-hist-loading" data-testid="history-loading-state">
            <Skeleton width="100%" height="64px" className="mb-2" />
            <Skeleton width="100%" height="64px" className="mb-2" />
            <Skeleton width="100%" height="64px" className="mb-2" />
            <Skeleton width="100%" height="64px" />
          </div>
        ) : errorMessage && !hasLoadedHistory ? (
          <div className="ps-hist-empty" data-testid="history-error-state">
            <EmptyState
              title="Unable to load review history"
              description={errorMessage}
              icon={<HistoryIcon size={30} />}
              action={
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleManualRefresh}
                  data-testid="history-error-retry-btn"
                >
                  Retry
                </button>
              }
            />
          </div>
        ) : reviews.length === 0 ? (
          <div className="ps-hist-empty" data-testid="history-empty-state">
            <EmptyState
              title="No reviews found"
              description={
                hasActiveFilters
                  ? 'No reviews match your current filter criteria.'
                  : 'No reviews are available in this view yet.'
              }
              icon={<HistoryIcon size={30} />}
              action={
                hasActiveFilters ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleClearFilters}
                  >
                    Clear filters
                  </button>
                ) : showNewReviewButton ? (
                  <Link to={newReviewHref} className="ps-btn-action btn-sm">
                    <Plus size={15} aria-hidden="true" />
                    <span>New review</span>
                  </Link>
                ) : undefined
              }
            />
          </div>
        ) : (
          !isNarrow ? (
            /* Desktop Table */
            <div className="ps-hist-table-wrap">
              <table className="ps-hist-table">
                <thead>
                  <tr>
                    <th scope="col">Pull request</th>
                    <th scope="col">Status</th>
                    <th scope="col">Findings</th>
                    <th scope="col">Changes</th>
                    <th scope="col">Created</th>
                    <th scope="col" className="ps-hist-col-action">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {reviews.map((rev) => {
                    const prUrlSafe = isSafeHttpUrl(rev.pr_url);
                    const fullTimestamp = new Date(rev.created_at).toLocaleString();
                    const isMenuOpen = openMenuId === rev.id;

                    return (
                      <tr key={rev.id} className="ps-hist-row">
                        <td className="ps-hist-cell-pr">
                          <div className="ps-hist-pr-wrap">
                            <GitPullRequest
                              size={16}
                              className="ps-hist-pr-icon"
                              aria-hidden="true"
                            />
                            <div className="ps-hist-pr-content">
                              <Link
                                to={`/reviews/${rev.id}`}
                                state={{ from: 'history' }}
                                className="ps-hist-pr-title"
                              >
                                {rev.pr_title || `Pull Request #${rev.pr_number}`}
                              </Link>
                              <div className="ps-hist-pr-meta">
                                {prUrlSafe ? (
                                  <a
                                    href={rev.pr_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="ps-hist-repo font-mono"
                                  >
                                    {rev.owner}/{rev.repo}
                                  </a>
                                ) : (
                                  <span className="ps-hist-repo font-mono">
                                    {rev.owner}/{rev.repo}
                                  </span>
                                )}
                                <span className="ps-hist-pr-num font-mono">
                                  #{rev.pr_number}
                                </span>
                                <span className="ps-dot-sep" aria-hidden="true">·</span>
                                <span className="ps-hist-author">
                                  @{rev.pr_author || 'unknown'}
                                </span>
                                {rev.is_published_example === true && (
                                  <span className="ps-hist-published-tag">
                                    <Eye size={12} aria-hidden="true" />
                                    <span>Published</span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>{renderStatusCell(rev.status)}</td>
                        <td>{renderFindingsCell(rev)}</td>
                        <td>{renderChangesCell(rev)}</td>
                        <td>
                          <time
                            dateTime={rev.created_at}
                            title={fullTimestamp}
                            className="ps-hist-date"
                          >
                            {formatRelativeDate(rev.created_at)}
                          </time>
                        </td>
                        <td className="ps-hist-cell-action">
                          {canManageAdmin ? (
                            <div
                              className="ps-hist-menu-wrap"
                              ref={isMenuOpen ? menuContainerRef : undefined}
                            >
                              <button
                                type="button"
                                className={`ps-hist-menu-trigger ${isMenuOpen ? 'is-open' : ''}`}
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                aria-label={`Actions for ${rev.owner}/${rev.repo} #${rev.pr_number}`}
                                onClick={() =>
                                  setOpenMenuId((prev) => (prev === rev.id ? null : rev.id))
                                }
                              >
                                <MoreHorizontal size={17} aria-hidden="true" />
                              </button>

                              {isMenuOpen && (
                                <div
                                  className="ps-hist-menu-dropdown"
                                  role="menu"
                                  data-testid="history-row-menu"
                                >
                                  <Link
                                    to={`/reviews/${rev.id}`}
                                    state={{ from: 'history' }}
                                    role="menuitem"
                                    className="ps-hist-menu-item"
                                    onClick={() => setOpenMenuId(null)}
                                  >
                                    <span>Open review</span>
                                  </Link>

                                  {canPublishExamples && rev.status === 'completed' && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="ps-hist-menu-item"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        setPublishTarget(rev);
                                      }}
                                    >
                                      {rev.is_published_example ? (
                                        <>
                                          <EyeOff size={15} aria-hidden="true" />
                                          <span>Unpublish example...</span>
                                        </>
                                      ) : (
                                        <>
                                          <Eye size={15} aria-hidden="true" />
                                          <span>Publish example...</span>
                                        </>
                                      )}
                                    </button>
                                  )}

                                  <div className="ps-hist-menu-divider" role="separator" />

                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ps-hist-menu-item is-danger"
                                    aria-label={`Delete review for PR #${rev.pr_number}`}
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setDeleteTarget(rev);
                                    }}
                                  >
                                    <Trash2 size={15} aria-hidden="true" />
                                    <span>Delete review...</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : (
                            <Link
                              to={`/reviews/${rev.id}`}
                              state={{ from: 'history' }}
                              className="ps-hist-row-open"
                              aria-label={`Open review for PR #${rev.pr_number}`}
                            >
                              <ChevronRight size={17} aria-hidden="true" />
                            </Link>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* Mobile Card List */
            <ul className="ps-hist-mobile-list is-visible" aria-label="Review history list">
              {reviews.map((rev) => {
                const fullTimestamp = new Date(rev.created_at).toLocaleString();
                return (
                  <li key={rev.id} className="ps-hist-mobile-item">
                    <Link
                      to={`/reviews/${rev.id}`}
                      state={{ from: 'history' }}
                      className="ps-hist-mobile-link"
                    >
                      <div className="ps-hist-mobile-top">
                        <span className="ps-hist-repo font-mono">
                          {rev.owner} / {rev.repo} #{rev.pr_number}
                        </span>
                        {rev.is_published_example === true && (
                          <span className="ps-hist-mobile-pub" title="Published example">
                            <Eye size={14} aria-label="Published example" />
                          </span>
                        )}
                      </div>

                      <div className="ps-hist-mobile-mid">
                        <span className="ps-hist-pr-title">
                          {rev.pr_title || `Pull Request #${rev.pr_number}`}
                        </span>
                        <ChevronRight
                          size={16}
                          className="ps-hist-mobile-chevron"
                          aria-hidden="true"
                        />
                      </div>

                      <div className="ps-hist-mobile-bottom">
                        <div className="ps-hist-mobile-status-findings">
                          {renderStatusCell(rev.status)}
                          {rev.status === 'completed' && (
                            <span className="ps-hist-mobile-findings">
                              {renderFindingsCell(rev)}
                            </span>
                          )}
                        </div>
                        <time
                          dateTime={rev.created_at}
                          title={fullTimestamp}
                          className="ps-hist-date"
                        >
                          {formatRelativeDate(rev.created_at)}
                        </time>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )
        )}

        {totalCount > PAGE_SIZE && (
          <div className="ps-hist-pagination-bar">
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={totalCount}
              onPageChange={(nextPage) => {
                setIsLoading(true);
                setPage(nextPage);
              }}
            />
          </div>
        )}
      </div>

      {footerNoteText && (
        <p className="ps-hist-footnote">
          <Eye size={14} aria-hidden="true" />
          <span>{footerNoteText}</span>
        </p>
      )}

      {/* Mobile Filter Sheet */}
      {isFilterSheetOpen && (
        <div
          className="ps-sheet-backdrop"
          role="presentation"
          onClick={() => setIsFilterSheetOpen(false)}
        >
          <div
            className="ps-files-sheet ps-hist-filter-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Filter reviews"
            data-testid="mobile-history-filter-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ps-files-sheet-header">
              <h2 className="ps-files-sheet-title">Filter reviews</h2>
              <button
                ref={mobileFilterCloseRef}
                type="button"
                className="ps-drawer-close-icon"
                aria-label="Close filters"
                onClick={() => setIsFilterSheetOpen(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="ps-hist-sheet-body">
              <label className="ps-hist-sheet-field">
                <span className="ps-hist-sheet-label">Status</span>
                <select
                  className="ps-hist-select w-full"
                  value={draftStatus}
                  onChange={(e) => setDraftStatus(e.target.value as ReviewStatus | '')}
                >
                  <option value="">All statuses</option>
                  <option value="completed">Completed</option>
                  <option value="running">Running</option>
                  <option value="queued">Queued</option>
                  <option value="failed">Failed</option>
                </select>
              </label>

              <label className="ps-hist-sheet-field">
                <span className="ps-hist-sheet-label">Repository owner</span>
                <div className="ps-hist-search-wrap w-full">
                  <Search size={14} className="ps-hist-search-icon" aria-hidden="true" />
                  <input
                    type="text"
                    className="ps-hist-input w-full"
                    placeholder="Repository owner"
                    value={draftOwner}
                    onChange={(e) => setDraftOwner(e.target.value)}
                  />
                </div>
              </label>

              <label className="ps-hist-sheet-field">
                <span className="ps-hist-sheet-label">Repository name</span>
                <div className="ps-hist-search-wrap w-full">
                  <Search size={14} className="ps-hist-search-icon" aria-hidden="true" />
                  <input
                    type="text"
                    className="ps-hist-input w-full"
                    placeholder="Repository name"
                    value={draftRepo}
                    onChange={(e) => setDraftRepo(e.target.value)}
                  />
                </div>
              </label>
            </div>

            <div className="ps-hist-sheet-footer">
              <button
                type="button"
                className="ps-dialog-cancel-btn"
                onClick={() => {
                  setDraftStatus('');
                  setDraftOwner('');
                  setDraftRepo('');
                }}
              >
                Reset
              </button>
              <button
                type="button"
                className="ps-dialog-primary-btn"
                onClick={applyMobileFilters}
              >
                Apply filters
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Delete this review?"
        contextRefText={
          deleteTarget
            ? `${deleteTarget.owner} / ${deleteTarget.repo} #${deleteTarget.pr_number}`
            : undefined
        }
        contextTitle={deleteTarget?.pr_title || undefined}
        message={
          deleteTarget
            ? `Are you sure you want to delete the review for ${deleteTarget.owner}/${deleteTarget.repo}#${deleteTarget.pr_number}? This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        icon="delete"
        isLoading={isDeleting}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Publish / Unpublish Confirmation Dialog */}
      <ConfirmDialog
        isOpen={publishTarget !== null}
        title={
          publishTarget?.is_published_example
            ? 'Unpublish this example?'
            : 'Publish this example?'
        }
        contextRefText={
          publishTarget
            ? `${publishTarget.owner} / ${publishTarget.repo} #${publishTarget.pr_number}`
            : undefined
        }
        contextTitle={publishTarget?.pr_title || undefined}
        message={
          publishTarget?.is_published_example
            ? 'Visitors will no longer be able to open this review from the public workspace or history.'
            : 'Anyone who visits PR Sentinel will be able to read this review, including its saved code changes and findings.'
        }
        confirmLabel={
          publishTarget?.is_published_example ? 'Unpublish example' : 'Publish example'
        }
        tone="primary"
        icon={publishTarget?.is_published_example ? 'unpublish' : 'publish'}
        isLoading={isUpdatingPublication}
        onConfirm={handlePublishConfirm}
        onCancel={() => setPublishTarget(null)}
      />
    </div>
  );
};
