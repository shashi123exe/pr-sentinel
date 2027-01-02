import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileCode2,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useCapabilities } from '../context/capabilitiesStore';
import type {
  FindingOut,
  ReviewFileOut,
  ReviewOut,
} from '../types/api';
import { usePolling } from '../hooks/usePolling';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner } from '../components/common/ErrorBanner';
import { Pagination } from '../components/common/Pagination';
import { Skeleton, TableSkeleton } from '../components/common/Skeleton';
import { FindingDetailDrawer } from '../components/findings/FindingDetailDrawer';
import {
  type FindingFilterDraft,
  FindingsFilterPopover,
} from '../components/review-workspace/FindingsFilterPopover';
import { FindingDetailPane } from '../components/review-workspace/FindingDetailPane';
import { ReviewProgressView } from '../components/review-workspace/ReviewProgressView';
import { ReviewWorkspaceHeader } from '../components/review-workspace/ReviewWorkspaceHeader';
import {
  describeActiveStage,
  formatAnalysisModeLabel,
  formatCategoryDisplay,
  formatSeverityDisplay,
  formatStatusDisplay,
  formatToolDisplay,
  isNonRoutineReviewWarning,
} from '../utils/reviewWorkspace';
import {
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../utils/findingPresentation';

function formatVisitorErrorMessage(
  errorCode: string | null | undefined,
  rawMessage: string | null | undefined,
  isAdmin: boolean
): string {
  const fallback = 'An unexpected error occurred during review processing.';
  if (!rawMessage || !rawMessage.trim()) return fallback;
  if (isAdmin) return rawMessage;

  const msg = rawMessage.trim();
  const mentionsTokenOrEnv =
    /GITHUB_TOKEN|PUBLIC_GITHUB_READ_TOKEN|environment|Configure a valid/i.test(msg);

  if (errorCode === 'github_rate_limited') {
    const match = msg.match(/(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?\s*UTC)/i);
    if (match) {
      const normalizedIso = match[1].replace(/\s*UTC$/i, 'Z').replace(' ', 'T');
      const parsedMs = Date.parse(normalizedIso);
      // Never advise retrying after a timestamp that has already passed
      if (Number.isFinite(parsedMs) && parsedMs > Date.now()) {
        const rounded = new Date(parsedMs);
        if (rounded.getSeconds() > 0 || rounded.getMilliseconds() > 0) {
          rounded.setSeconds(0, 0);
          rounded.setMinutes(rounded.getMinutes() + 1);
        }
        const localTime = rounded.toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        });
        return `GitHub is temporarily limiting requests. Please try again after ${localTime}.`;
      }
    }
    return 'GitHub is temporarily limiting requests. Please try again later.';
  }

  if (mentionsTokenOrEnv || errorCode === 'github_auth_failed') {
    return 'GitHub is temporarily unavailable. Please try again later.';
  }

  return msg;
}

const DEFAULT_FILTERS: FindingFilterDraft = {
  severities: [],
  category: '',
  source: '',
  status: '',
  filePath: '',
  minConfidence: 0,
};

function useNarrowSplitBreakpoint(): boolean {
  const [isNarrow, setIsNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 960px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(max-width: 960px)');
    const onChange = (evt: MediaQueryListEvent) => setIsNarrow(evt.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isNarrow;
}

export const ReviewDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <ReviewDetailInner key={id || 'none'} id={id} />;
};

const ReviewDetailInner: React.FC<{ id?: string }> = ({ id }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const isNarrow = useNarrowSplitBreakpoint();

  const {
    hasProvider,
    capabilities,
    isLoadingCapabilities,
    isPublicDemoMode,
    isAdmin,
  } = useCapabilities();

  const [review, setReview] = useState<ReviewOut | null>(null);
  const [findings, setFindings] = useState<FindingOut[]>([]);
  const [totalFindings, setTotalFindings] = useState<number>(0);
  const [reviewFiles, setReviewFiles] = useState<ReviewFileOut[]>([]);
  const [loadedFilesKey, setLoadedFilesKey] = useState<string | null>(null);

  const [selectedFindingId, setSelectedFindingId] = useState<number | null>(() => {
    const param = searchParams.get('finding');
    if (param && /^\d+$/.test(param)) return parseInt(param, 10);
    return null;
  });
  const [deepLinkedFinding, setDeepLinkedFinding] = useState<FindingOut | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [drawerFinding, setDrawerFinding] = useState<FindingOut | null>(null);

  const [isLoadingReview, setIsLoadingReview] = useState(true);
  const [isLoadingFindings, setIsLoadingFindings] = useState(false);
  const [findingsLoadedKey, setFindingsLoadedKey] = useState<string | null>(null);
  const [findingsError, setFindingsError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isNotFound, setIsNotFound] = useState(false);
  const [isForbidden, setIsForbidden] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [isUpdatingPublication, setIsUpdatingPublication] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [runDetailsOpen, setRunDetailsOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [filters, setFilters] = useState<FindingFilterDraft>(DEFAULT_FILTERS);
  const [sortBy, setSortBy] = useState<'severity' | 'confidence' | 'file'>('severity');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const rowButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const savedScrollYRef = useRef<number | null>(null);
  const lastMobileSelectedIdRef = useRef<number | null>(null);
  const shouldFocusMobileDetailRef = useRef(false);
  const reviewGenRef = useRef(0);
  const findingsGenRef = useRef(0);
  const filesGenRef = useRef(0);

  const includeAuth =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canDelete =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canPublish =
    hasProvider && !isLoadingCapabilities && isPublicDemoMode && isAdmin;

  const urlFindingParam = searchParams.get('finding');
  const urlFindingId =
    urlFindingParam && /^\d+$/.test(urlFindingParam) ? parseInt(urlFindingParam, 10) : null;

  // Clear private state immediately when auth role/session changes
  useEffect(() => {
    const handleAuthChange = () => {
      reviewGenRef.current += 1;
      findingsGenRef.current += 1;
      filesGenRef.current += 1;
      setReview(null);
      setFindings([]);
      setTotalFindings(0);
      setFindingsLoadedKey(null);
      setFindingsError(null);
      setReviewFiles([]);
      setDeepLinkedFinding(null);
      setSelectedFindingId(null);
      setIsDrawerOpen(false);
      setDrawerFinding(null);
      setIsForbidden(false);
      setIsNotFound(false);
      setIsLoadingReview(true);
      setRefreshTrigger((prev) => prev + 1);
    };

    window.addEventListener('pr-sentinel:token-updated', handleAuthChange);
    window.addEventListener('pr-sentinel:admin-logout', handleAuthChange);
    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleAuthChange);
      window.removeEventListener('pr-sentinel:admin-logout', handleAuthChange);
    };
  }, []);

  const pollReview = useCallback(
    async (signal: AbortSignal): Promise<boolean> => {
      if (!id) return false;
      try {
        const data = await apiClient.getReview(id, { signal, includeAuth });
        if (signal.aborted) return false;
        setReview(data);
        if (data.status === 'completed' || data.status === 'failed') {
          return false;
        }
        return true;
      } catch (err) {
        if (signal.aborted) return false;
        if (err instanceof ApiClientError && err.status === 404) {
          setIsNotFound(true);
          return false;
        }
        if (err instanceof ApiClientError && err.status === 403) {
          setReview(null);
          setFindings([]);
          setIsForbidden(true);
          return false;
        }
        return true;
      }
    },
    [id, includeAuth]
  );

  // Load main review record
  useEffect(() => {
    if (!id || (hasProvider && isLoadingCapabilities)) return;
    const gen = ++reviewGenRef.current;
    const controller = new AbortController();

    apiClient
      .getReview(id, { signal: controller.signal, includeAuth })
      .then((data) => {
        if (!controller.signal.aborted && gen === reviewGenRef.current) {
          setReview(data);
          setErrorMessage(null);
          setIsNotFound(false);
          setIsForbidden(false);
          setIsLoadingReview(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && gen === reviewGenRef.current) {
          if (err instanceof ApiClientError && err.status === 404) {
            setIsNotFound(true);
          } else if (err instanceof ApiClientError && err.status === 403) {
            setReview(null);
            setFindings([]);
            setIsForbidden(true);
          } else {
            setErrorMessage(
              err instanceof Error ? err.message : 'Failed to retrieve review details.'
            );
          }
          setIsLoadingReview(false);
        }
      });

    return () => controller.abort();
  }, [id, refreshTrigger, includeAuth, hasProvider, isLoadingCapabilities]);

  // Load findings page when review is readable and out of queued state
  const reviewStatus = review?.status;
  const currentFindingsKey = useMemo(
    () =>
      JSON.stringify({
        id: id || '',
        reviewStatus: reviewStatus || '',
        severities: filters.severities,
        category: filters.category,
        source: filters.source,
        status: filters.status,
        filePath: filters.filePath.trim(),
        minConfidence: filters.minConfidence,
        sortBy,
        sortOrder,
        page,
        refreshTrigger,
        includeAuth,
      }),
    [
      id,
      reviewStatus,
      filters,
      sortBy,
      sortOrder,
      page,
      refreshTrigger,
      includeAuth,
    ]
  );

  useEffect(() => {
    if (
      !id ||
      (hasProvider && isLoadingCapabilities) ||
      !reviewStatus ||
      reviewStatus === 'queued' ||
      reviewStatus === 'running' ||
      isNotFound ||
      isForbidden
    ) {
      return;
    }

    const gen = ++findingsGenRef.current;
    const controller = new AbortController();

    apiClient
      .listReviewFindings(
        id,
        {
          severity: filters.severities.length > 0 ? filters.severities : undefined,
          category: filters.category || undefined,
          source: filters.source || undefined,
          status: filters.status || undefined,
          file_path: filters.filePath.trim() || undefined,
          min_confidence: filters.minConfidence > 0 ? filters.minConfidence : undefined,
          sort_by: sortBy,
          sort_order: sortOrder,
          page,
          page_size: pageSize,
        },
        { signal: controller.signal, includeAuth }
      )
      .then((data) => {
        if (!controller.signal.aborted && gen === findingsGenRef.current) {
          setFindings(data.items);
          setTotalFindings(data.total);
          setFindingsError(null);
          setFindingsLoadedKey(currentFindingsKey);
          setIsLoadingFindings(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && gen === findingsGenRef.current) {
          setFindings([]);
          setTotalFindings(0);
          setFindingsError(
            err instanceof Error ? err.message : 'Failed to load review findings.'
          );
          setFindingsLoadedKey(currentFindingsKey);
          setIsLoadingFindings(false);
        }
      });

    return () => controller.abort();
  }, [
    id,
    reviewStatus,
    isNotFound,
    isForbidden,
    includeAuth,
    hasProvider,
    isLoadingCapabilities,
    filters,
    sortBy,
    sortOrder,
    page,
    refreshTrigger,
    currentFindingsKey,
  ]);

  const isFindingsPending =
    Boolean(id) &&
    (reviewStatus === 'completed' || reviewStatus === 'failed') &&
    !isNotFound &&
    !isForbidden &&
    (isLoadingFindings || findingsLoadedKey !== currentFindingsKey);

  // Bounded fetch of review files once for verified inline diff context
  useEffect(() => {
    if (
      !id ||
      (hasProvider && isLoadingCapabilities) ||
      (reviewStatus !== 'completed' && reviewStatus !== 'failed') ||
      isNotFound ||
      isForbidden
    ) {
      return;
    }

    const gen = ++filesGenRef.current;
    const controller = new AbortController();
    const currentKey = `${id}:${refreshTrigger}`;

    apiClient
      .listReviewFiles(
        id,
        { include_skipped: true, page: 1, page_size: 100 },
        { signal: controller.signal, includeAuth }
      )
      .then((filesPage) => {
        if (!controller.signal.aborted && gen === filesGenRef.current) {
          setReviewFiles(filesPage.items || []);
          setLoadedFilesKey(currentKey);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && gen === filesGenRef.current) {
          setReviewFiles([]);
          setLoadedFilesKey(currentKey);
        }
      });

    return () => controller.abort();
  }, [id, reviewStatus, isNotFound, isForbidden, includeAuth, hasProvider, isLoadingCapabilities, refreshTrigger]);

  const isLoadingFiles =
    Boolean(id) &&
    (reviewStatus === 'completed' || reviewStatus === 'failed') &&
    !isNotFound &&
    !isForbidden &&
    loadedFilesKey !== `${id}:${refreshTrigger}`;

  // Fetch deep-linked finding directly only if not on the current page
  useEffect(() => {
    if (
      !id ||
      urlFindingId === null ||
      (hasProvider && isLoadingCapabilities) ||
      isNotFound ||
      isForbidden ||
      findings.some((f) => f.id === urlFindingId)
    ) {
      return;
    }

    const controller = new AbortController();
    apiClient
      .getFinding(urlFindingId, { signal: controller.signal, includeAuth })
      .then((found) => {
        if (!controller.signal.aborted && found.review_id === id) {
          setDeepLinkedFinding(found);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDeepLinkedFinding(null);
        }
      });

    return () => controller.abort();
  }, [id, urlFindingId, findings, includeAuth, hasProvider, isLoadingCapabilities, isNotFound, isForbidden]);

  const activeFinding = useMemo(() => {
    if (urlFindingId !== null) {
      const inList = findings.find((f) => f.id === urlFindingId);
      if (inList) return inList;
      if (deepLinkedFinding && deepLinkedFinding.id === urlFindingId) {
        return deepLinkedFinding;
      }
    }
    if (selectedFindingId !== null) {
      const inList = findings.find((f) => f.id === selectedFindingId);
      if (inList) return inList;
    }
    return findings[0] || null;
  }, [findings, selectedFindingId, urlFindingId, deepLinkedFinding]);

  // Focus detail heading when drilling down on mobile
  useEffect(() => {
    if (isNarrow && urlFindingId !== null && shouldFocusMobileDetailRef.current) {
      shouldFocusMobileDetailRef.current = false;
      requestAnimationFrame(() => {
        detailHeadingRef.current?.focus();
      });
    }
  }, [isNarrow, urlFindingId, activeFinding?.id]);

  // Restore scroll and row focus on mobile return to list
  useEffect(() => {
    if (isNarrow && urlFindingId === null && savedScrollYRef.current !== null) {
      const targetY = savedScrollYRef.current;
      const focusId = lastMobileSelectedIdRef.current;
      savedScrollYRef.current = null;
      requestAnimationFrame(() => {
        window.scrollTo(0, targetY);
        if (focusId !== null) {
          rowButtonRefs.current.get(focusId)?.focus();
        }
      });
    }
  }, [isNarrow, urlFindingId]);

  const isPollingActive =
    !isNotFound &&
    !isForbidden &&
    review !== null &&
    (review.status === 'queued' || review.status === 'running');
  usePolling(pollReview, 2000, isPollingActive);

  const handleSelectFinding = (finding: FindingOut) => {
    setSelectedFindingId(finding.id);
    if (isNarrow) {
      savedScrollYRef.current = window.scrollY;
      lastMobileSelectedIdRef.current = finding.id;
      shouldFocusMobileDetailRef.current = true;
      const next = new URLSearchParams(searchParams);
      next.set('finding', String(finding.id));
      setSearchParams(next, { replace: false });
    } else if (urlFindingId !== null) {
      const next = new URLSearchParams(searchParams);
      next.set('finding', String(finding.id));
      setSearchParams(next, { replace: true });
    }
  };

  const handleMobileBackToList = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('finding');
    setSearchParams(next, { replace: false });
  };

  const handleApplyFilters = (nextFilters: FindingFilterDraft) => {
    setFilters(nextFilters);
    setPage(1);
    setIsLoadingFindings(true);
    setIsFilterOpen(false);
    if (urlFindingId !== null) {
      const next = new URLSearchParams(searchParams);
      next.delete('finding');
      setSearchParams(next, { replace: true });
    }
  };

  const handleResetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setSortBy('severity');
    setSortOrder('desc');
    setPage(1);
    setIsLoadingFindings(true);
  };

  const handleManualRefresh = () => {
    setIsLoadingReview(true);
    if (reviewStatus === 'completed' || reviewStatus === 'failed') {
      setIsLoadingFindings(true);
    }
    setRefreshTrigger((prev) => prev + 1);
  };

  const handleDeleteReview = async () => {
    if (!id) return;
    setIsDeleting(true);
    try {
      await apiClient.deleteReview(id);
      navigate('/history');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete review.');
      setIsDeleting(false);
      setIsDeleteDialogOpen(false);
    }
  };

  const handleTogglePublication = async () => {
    if (!review) return;
    const nextPublished = !review.is_published_example;
    setIsUpdatingPublication(true);
    try {
      const updated = await apiClient.updateReviewPublication(review.id, {
        is_published_example: nextPublished,
        verified_safe_for_public: nextPublished,
      });
      setReview(updated);
      setIsPublishDialogOpen(false);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update example publication status.'
      );
      setIsPublishDialogOpen(false);
    } finally {
      setIsUpdatingPublication(false);
    }
  };

  const handleOpenFullDetails = (finding: FindingOut, triggerEl?: HTMLElement | null) => {
    drawerTriggerRef.current = triggerEl || null;
    setDrawerFinding(finding);
    setIsDrawerOpen(true);
  };

  const handleCloseDrawer = () => {
    setIsDrawerOpen(false);
    setDrawerFinding(null);
    requestAnimationFrame(() => {
      drawerTriggerRef.current?.focus();
    });
  };

  const handleFindingUpdated = (updated: FindingOut) => {
    setFindings((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    setDrawerFinding(updated);
    if (deepLinkedFinding && deepLinkedFinding.id === updated.id) {
      setDeepLinkedFinding(updated);
    }
    const controller = new AbortController();
    void pollReview(controller.signal);
  };

  if (isLoadingReview && !review && !isNotFound && !isForbidden) {
    return (
      <div className="ps-review-page" aria-label="Loading review">
        <div className="ps-review-loading">
          <Skeleton width="220px" height="20px" className="mb-3" />
          <Skeleton width="68%" height="36px" className="mb-3" />
          <Skeleton width="44%" height="20px" className="mb-6" />
          <TableSkeleton rows={5} cols={4} />
        </div>
      </div>
    );
  }

  if (isForbidden) {
    return (
      <div className="ps-review-page" data-testid="review-forbidden-state">
        <EmptyState
          title="403 — Private Review Access Restricted"
          description="This review is private and belongs to another session or requires administrator authentication."
          action={
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Link to="/" className="btn btn-primary">
                <ArrowLeft size={16} />
                <span>Return to Workspace</span>
              </Link>
              {isPublicDemoMode && !isAdmin && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    window.dispatchEvent(new CustomEvent('pr-sentinel:open-admin-signin'))
                  }
                >
                  Administrator Sign-In
                </button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  if (isNotFound || !review) {
    return (
      <div className="ps-review-page">
        <EmptyState
          title="Review Not Found"
          description={
            isNotFound
              ? `Review "${id}" does not exist or has been removed.`
              : 'The requested review could not be loaded.'
          }
          action={
            <Link to="/" className="btn btn-primary">
              <ArrowLeft size={16} />
              <span>Return to Workspace</span>
            </Link>
          }
        />
      </div>
    );
  }

  const fromHistory = (location.state as { from?: string } | null)?.from === 'history';
  const returnTo = fromHistory ? '/history' : '/';
  const returnLabel = fromHistory ? 'History' : 'Workspace';

  const isCompleted = review.status === 'completed';
  const isFailed = review.status === 'failed';
  const isProcessing = review.status === 'queued' || review.status === 'running';

  const reviewWideFindingsCount = review.findings_summary
    ? review.findings_summary.total
    : findingsError
      ? null
      : totalFindings;

  const activeFilterCount =
    filters.severities.length +
    (filters.category ? 1 : 0) +
    (filters.source ? 1 : 0) +
    (filters.status ? 1 : 0) +
    (filters.filePath.trim() ? 1 : 0) +
    (filters.minConfidence > 0 ? 1 : 0);
  const hasActiveFilters = activeFilterCount > 0;

  const isFindingsCountInconsistent =
    !isFindingsPending &&
    !findingsError &&
    !hasActiveFilters &&
    (review.findings_summary?.total ?? 0) > 0 &&
    findings.length === 0;

  const showMobileDetailOnly = isNarrow && urlFindingId !== null;
  const showMobileListOnly = isNarrow && urlFindingId === null;
  const showNonRoutineNotice = isNonRoutineReviewWarning(review);
  const isPreAnalysisFailure =
    isFailed &&
    reviewWideFindingsCount === 0 &&
    review.files_changed === 0 &&
    review.additions === 0 &&
    review.deletions === 0;

  const modeLabel = formatAnalysisModeLabel(review.analysis_mode);

  const activeFilterChips: Array<{ key: string; label: string; onRemove: () => void }> = [];
  filters.severities.forEach((sev) => {
    activeFilterChips.push({
      key: `sev-${sev}`,
      label:
        filters.severities.length === 1
          ? `${formatSeverityDisplay(sev)} only`
          : formatSeverityDisplay(sev),
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({
          ...prev,
          severities: prev.severities.filter((s) => s !== sev),
        }));
      },
    });
  });
  if (filters.category) {
    activeFilterChips.push({
      key: 'category',
      label: formatCategoryDisplay(filters.category),
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({ ...prev, category: '' }));
      },
    });
  }
  if (filters.source) {
    activeFilterChips.push({
      key: 'source',
      label: filters.source === 'ai' ? 'AI Review' : 'Static Analysis',
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({ ...prev, source: '' }));
      },
    });
  }
  if (filters.status) {
    activeFilterChips.push({
      key: 'status',
      label: formatStatusDisplay(filters.status),
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({ ...prev, status: '' }));
      },
    });
  }
  if (filters.filePath.trim()) {
    activeFilterChips.push({
      key: 'filePath',
      label: `File: ${filters.filePath.trim()}`,
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({ ...prev, filePath: '' }));
      },
    });
  }
  if (filters.minConfidence > 0) {
    activeFilterChips.push({
      key: 'confidence',
      label: `≥ ${Math.round(filters.minConfidence * 100)}% conf`,
      onRemove: () => {
        setPage(1);
        setIsLoadingFindings(true);
        setFilters((prev) => ({ ...prev, minConfidence: 0 }));
      },
    });
  }

  return (
    <div className="ps-review-page" data-testid="review-detail-workspace">
      <ReviewWorkspaceHeader
        review={review}
        activeTab="findings"
        findingsCount={reviewWideFindingsCount}
        filesCount={review.files_changed}
        returnTo={returnTo}
        returnLabel={returnLabel}
        isRefreshing={isLoadingReview || isFindingsPending}
        canPublish={canPublish && isCompleted}
        canDelete={canDelete}
        runDetailsOpen={runDetailsOpen}
        showTabs={!isProcessing}
        hideOnMobile={showMobileDetailOnly}
        hideRefresh={isFailed}
        onToggleRunDetails={() => setRunDetailsOpen((prev) => !prev)}
        onRefresh={handleManualRefresh}
        onOpenPublish={() => setIsPublishDialogOpen(true)}
        onOpenDelete={() => setIsDeleteDialogOpen(true)}
      />

      {errorMessage && (
        <div className="mb-3">
          <ErrorBanner
            message={errorMessage}
            onRetry={handleManualRefresh}
            onDismiss={() => setErrorMessage(null)}
          />
        </div>
      )}

      {isProcessing ? (
        <>
          <hr className="ps-review-divider" />
          <ReviewProgressView
            currentStage={review.current_stage}
            status={review.status}
            progressPercent={review.progress_percent}
            analysisMode={review.analysis_mode}
            warnings={review.warnings}
            aiRequestsCount={review.ai_requests_count}
            llmTokensIn={review.llm_tokens_in}
            llmTokensOut={review.llm_tokens_out}
            subtitle={describeActiveStage(review.current_stage, review)}
          />
        </>
      ) : (
        <>
          {isFailed && (
            <div
              className="ps-review-notice is-failed"
              role="alert"
              data-testid={
                isPreAnalysisFailure
                  ? 'failed-preanalysis-notice'
                  : 'failed-review-notice'
              }
            >
              <div className="ps-review-notice-body">
                <AlertTriangle
                  size={17}
                  className="ps-review-notice-icon"
                  aria-hidden="true"
                />
                <div className="ps-review-notice-copy">
                  <strong>
                    {isPreAnalysisFailure
                      ? 'Review failed before analysis'
                      : 'Review did not complete all stages.'}
                  </strong>
                  <span>
                    {formatVisitorErrorMessage(
                      review.error_code,
                      review.error_message,
                      isAdmin
                    )}
                    {isAdmin && review.error_code ? ` (${review.error_code})` : ''}
                  </span>
                  <span className="ps-review-notice-hint">
                    Refreshing reloads the saved status and does not rerun this review.
                  </span>
                </div>
              </div>
              <div className="ps-review-notice-actions">
                {!isAdmin &&
                  (!hasProvider ||
                    capabilities?.public_submissions_available !== false) && (
                    <Link
                      to="/"
                      className="btn btn-primary btn-sm ps-review-notice-action"
                      data-testid="submit-another-review-link"
                    >
                      New review
                    </Link>
                  )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm ps-review-notice-action"
                  onClick={handleManualRefresh}
                  data-testid="refresh-status-btn"
                >
                  Refresh status
                </button>
              </div>
            </div>
          )}

          {!isFailed && showNonRoutineNotice && (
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

          {!isPreAnalysisFailure && (
            <div className="ps-split-card" data-testid="review-split-card">
              {isFindingsPending && findings.length === 0 ? (
                <div className="ps-split-single-empty" data-testid="findings-loading-state">
                  <div className="ps-master-loading" style={{ padding: '24px' }}>
                    <Skeleton width="100%" height="76px" className="mb-2" />
                    <Skeleton width="100%" height="76px" className="mb-2" />
                    <Skeleton width="100%" height="76px" />
                  </div>
                </div>
              ) : findingsError ? (
                <div className="ps-split-single-empty">
                  <div className="ps-split-empty-state" data-testid="findings-error-state">
                    <div className="ps-split-empty-icon" aria-hidden="true">
                      <AlertTriangle size={22} />
                    </div>
                    <h2 className="ps-split-empty-title">Unable to load findings</h2>
                    <p className="ps-split-empty-desc">{findingsError}</p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleManualRefresh}
                      data-testid="findings-retry-btn"
                    >
                      Retry
                    </button>
                  </div>
                </div>
              ) : isFindingsCountInconsistent ? (
                <div className="ps-split-single-empty">
                  <div className="ps-split-empty-state" data-testid="findings-inconsistent-state">
                    <div className="ps-split-empty-icon" aria-hidden="true">
                      <AlertTriangle size={22} />
                    </div>
                    <h2 className="ps-split-empty-title">Findings could not be displayed</h2>
                    <p className="ps-split-empty-desc">
                      This review reports {review.findings_summary?.total ?? 0}{' '}
                      {(review.findings_summary?.total ?? 0) === 1 ? 'finding' : 'findings'}, but none could be loaded. Please retry.
                    </p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleManualRefresh}
                    >
                      Retry
                    </button>
                  </div>
                </div>
              ) : findings.length === 0 ? (
                <div className="ps-split-single-empty">
                  {(hasActiveFilters || isFailed) && (
                    <div className="ps-master-toolbar is-single-empty">
                      <div className="ps-filter-toolbar-left">
                        <div className="ps-filter-trigger-wrap">
                          <button
                            ref={filterTriggerRef}
                            type="button"
                            className={`ps-filter-btn ${isFilterOpen || hasActiveFilters ? 'is-active' : ''}`}
                            aria-expanded={isFilterOpen}
                            aria-controls="ps-filter-popover"
                            onClick={() => setIsFilterOpen((prev) => !prev)}
                            data-testid="filters-trigger-btn"
                          >
                            <SlidersHorizontal size={14} aria-hidden="true" />
                            <span>Filters</span>
                            {activeFilterCount > 0 && (
                              <span className="ps-filter-badge">{activeFilterCount}</span>
                            )}
                          </button>

                          <FindingsFilterPopover
                            isOpen={isFilterOpen}
                            applied={filters}
                            onApply={handleApplyFilters}
                            onResetDefaults={() => {
                              handleResetFilters();
                              setIsFilterOpen(false);
                            }}
                            onClose={() => setIsFilterOpen(false)}
                            triggerRef={filterTriggerRef}
                          />
                        </div>

                        {activeFilterChips.map((chip) => (
                          <button
                            key={chip.key}
                            type="button"
                            className="ps-active-filter-chip"
                            onClick={chip.onRemove}
                            aria-label={`Remove filter ${chip.label}`}
                          >
                            <span>{chip.label}</span>
                            <X size={12} aria-hidden="true" />
                          </button>
                        ))}
                      </div>

                      {hasActiveFilters && (
                        <span className="ps-single-empty-count">No results</span>
                      )}
                    </div>
                  )}

                  <div className="ps-split-empty-state" data-testid="findings-empty-state">
                    <div className="ps-split-empty-icon" aria-hidden="true">
                      {hasActiveFilters ? (
                        <Search size={22} />
                      ) : (
                        <CheckCircle2 size={22} />
                      )}
                    </div>
                    {hasActiveFilters ? (
                      <>
                        <h2 className="ps-split-empty-title">No matching findings</h2>
                        <p className="ps-split-empty-desc">
                          Adjust or clear your active filters to view all findings in this review.
                        </p>
                        <button
                          type="button"
                          className="ps-clear-filters-btn"
                          onClick={handleResetFilters}
                        >
                          Clear filters
                        </button>
                      </>
                    ) : (
                      <>
                        <h2 className="ps-split-empty-title">
                          {isFailed
                            ? 'No verified findings recorded'
                            : 'No findings reported'}
                        </h2>
                        <p className="ps-split-empty-desc">
                          {isFailed
                            ? 'Review execution halted before full analysis completed.'
                            : `${modeLabel} checked ${review.files_changed} changed ${review.files_changed === 1 ? 'file' : 'files'} (${review.additions > 0 || review.deletions > 0 ? `+${review.additions} / -${review.deletions}` : '0 diff lines'}) and found no matching rules. Automated checks do not verify all behaviors and do not guarantee all code is issue-free.`}
                        </p>
                        {review.files_changed > 0 && (
                          <Link
                            to={`/reviews/${review.id}/files`}
                            className="btn btn-secondary btn-sm"
                          >
                            View files
                          </Link>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {!showMobileDetailOnly && (
                    <div className={`ps-master-pane ${showMobileListOnly ? 'is-full' : ''}`}>
                      <div className="ps-master-toolbar">
                        <div className="ps-filter-toolbar-left">
                          <div className="ps-filter-trigger-wrap">
                            <button
                              ref={filterTriggerRef}
                              type="button"
                              className={`ps-filter-btn ${isFilterOpen || hasActiveFilters ? 'is-active' : ''}`}
                              aria-expanded={isFilterOpen}
                              aria-controls="ps-filter-popover"
                              onClick={() => setIsFilterOpen((prev) => !prev)}
                              data-testid="filters-trigger-btn"
                            >
                              <SlidersHorizontal size={14} aria-hidden="true" />
                              <span>Filters</span>
                              {activeFilterCount > 0 && (
                                <span className="ps-filter-badge">{activeFilterCount}</span>
                              )}
                            </button>

                            <FindingsFilterPopover
                              isOpen={isFilterOpen}
                              applied={filters}
                              onApply={handleApplyFilters}
                              onResetDefaults={() => {
                                handleResetFilters();
                                setIsFilterOpen(false);
                              }}
                              onClose={() => setIsFilterOpen(false)}
                              triggerRef={filterTriggerRef}
                            />
                          </div>

                          {activeFilterChips.map((chip) => (
                            <button
                              key={chip.key}
                              type="button"
                              className="ps-active-filter-chip"
                              onClick={chip.onRemove}
                              aria-label={`Remove filter ${chip.label}`}
                            >
                              <span>{chip.label}</span>
                              <X size={12} aria-hidden="true" />
                            </button>
                          ))}
                        </div>

                        <div className="ps-sort-wrap">
                          <ArrowUpDown size={13} className="text-muted" aria-hidden="true" />
                          <select
                            className="ps-sort-select"
                            value={sortBy}
                            onChange={(e) => {
                              setPage(1);
                              setIsLoadingFindings(true);
                              setSortBy(e.target.value as 'severity' | 'confidence' | 'file');
                            }}
                            aria-label="Sort findings by"
                          >
                            <option value="severity">Severity</option>
                            <option value="confidence">Confidence</option>
                            <option value="file">File path</option>
                          </select>
                          <button
                            type="button"
                            className="ps-sort-dir-btn"
                            onClick={() => {
                              setPage(1);
                              setIsLoadingFindings(true);
                              setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                            }}
                            aria-label={
                              sortOrder === 'desc'
                                ? 'Sort descending, switch to ascending'
                                : 'Sort ascending, switch to descending'
                            }
                            title={sortOrder === 'desc' ? 'Descending' : 'Ascending'}
                          >
                            {sortOrder === 'desc' ? (
                              <ArrowDown size={14} aria-hidden="true" />
                            ) : (
                              <ArrowUp size={14} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="ps-master-list-wrap">
                        {isLoadingFindings ? (
                          <div className="ps-master-loading">
                            <Skeleton width="100%" height="76px" className="mb-2" />
                            <Skeleton width="100%" height="76px" className="mb-2" />
                          </div>
                        ) : (
                          <ul className="ps-finding-list" aria-label="Findings list">
                            {findings.map((f) => {
                              const isSelected = activeFinding?.id === f.id;
                              return (
                                <li key={f.id}>
                                  <button
                                    ref={(el) => {
                                      if (el) rowButtonRefs.current.set(f.id, el);
                                      else rowButtonRefs.current.delete(f.id);
                                    }}
                                    type="button"
                                    className={`ps-finding-row ${isSelected ? 'is-selected' : ''}`}
                                    aria-current={isSelected ? 'true' : undefined}
                                    onClick={() => handleSelectFinding(f)}
                                  >
                                    <div className="ps-finding-row-top">
                                      <div className="ps-finding-row-meta">
                                        <span className={`ps-severity-chip is-${f.severity}`}>
                                          {formatSeverityDisplay(f.severity)}
                                        </span>
                                        <span className="ps-finding-row-source font-mono">
                                          {formatToolDisplay(f.tool_name)}
                                          {f.rule_id ? ` · ${f.rule_id}` : ''}
                                        </span>
                                      </div>
                                      <ChevronRight
                                        size={15}
                                        className="ps-finding-row-chevron"
                                        aria-hidden="true"
                                      />
                                    </div>
                                    <div className="ps-finding-row-title">
                                      {renderInlineCodeText(
                                        stripLeadingRulePrefix(f.title, f.rule_id)
                                      )}
                                    </div>
                                    <div className="ps-finding-row-loc font-mono">
                                      <FileCode2 size={12} aria-hidden="true" />
                                      <span>
                                        {f.file_path}:{f.line_start}
                                      </span>
                                    </div>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      {totalFindings > pageSize && (
                        <div className="ps-master-pagination">
                          <Pagination
                            page={page}
                            pageSize={pageSize}
                            total={totalFindings}
                            onPageChange={(nextPage) => {
                              setIsLoadingFindings(true);
                              setPage(nextPage);
                            }}
                          />
                        </div>
                      )}

                      {isPublicDemoMode && !isAdmin && review.is_published_example === true && (
                        <div className="ps-master-footer">
                          <Eye size={13} aria-hidden="true" />
                          <span>Read-only example</span>
                        </div>
                      )}
                    </div>
                  )}

                  {!showMobileListOnly && (
                    <div className="ps-detail-column">
                      <FindingDetailPane
                        finding={activeFinding}
                        reviewId={review.id}
                        prNumber={review.pr_number}
                        files={reviewFiles}
                        isLoadingFiles={isLoadingFiles}
                        isMobileDetailMode={showMobileDetailOnly}
                        detailHeadingRef={detailHeadingRef}
                        onMobileBack={handleMobileBackToList}
                        onOpenFullDetails={handleOpenFullDetails}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {showMobileListOnly && (
            <div className="ps-mobile-bottom-return">
              <Link to={returnTo} className="ps-review-back-link">
                <ArrowLeft size={15} aria-hidden="true" />
                <span>{returnLabel}</span>
              </Link>
            </div>
          )}
        </>
      )}

      <FindingDetailDrawer
        finding={drawerFinding}
        isOpen={isDrawerOpen}
        isPublishedExample={review.is_published_example === true}
        onClose={handleCloseDrawer}
        onFindingUpdated={handleFindingUpdated}
      />

      <ConfirmDialog
        isOpen={isDeleteDialogOpen}
        title="Delete Review"
        message={`Are you sure you want to delete this review for ${review.owner}/${review.repo}#${review.pr_number}? All findings and file records will be permanently removed.`}
        confirmLabel="Delete Review"
        tone="danger"
        isLoading={isDeleting}
        onConfirm={handleDeleteReview}
        onCancel={() => setIsDeleteDialogOpen(false)}
      />

      <ConfirmDialog
        isOpen={isPublishDialogOpen}
        title={
          review.is_published_example ? 'Unpublish Public Example' : 'Publish Public Example'
        }
        message={
          review.is_published_example
            ? `Remove ${review.owner}/${review.repo}#${review.pr_number} from public visitor view?`
            : `Verify that ${review.owner}/${review.repo}#${review.pr_number} contains only safe public repository content and no credentials before publishing it for all visitors.`
        }
        confirmLabel={review.is_published_example ? 'Unpublish' : 'Verify & Publish'}
        tone="primary"
        isLoading={isUpdatingPublication}
        onConfirm={handleTogglePublication}
        onCancel={() => setIsPublishDialogOpen(false)}
      />
    </div>
  );
};
