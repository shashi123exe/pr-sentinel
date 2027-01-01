import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  FileWarning,
  Search,
  X,
} from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useCapabilities } from '../context/capabilitiesStore';
import type {
  FindingOut,
  ReviewFileOut,
  ReviewOut,
  Severity,
} from '../types/api';
import { verifyFindingDiffTarget } from '../utils/diffExcerpt';
import { formatSeverityDisplay, isNonRoutineReviewWarning } from '../utils/reviewWorkspace';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner } from '../components/common/ErrorBanner';
import { Skeleton } from '../components/common/Skeleton';
import { DiffViewer } from '../components/diff/DiffViewer';
import { FindingDetailDrawer } from '../components/findings/FindingDetailDrawer';
import { ReviewWorkspaceHeader } from '../components/review-workspace/ReviewWorkspaceHeader';

const FILES_PAGE_SIZE = 100;
const MAX_DEEP_LINK_SCAN_PAGES = 10;

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function useNarrowFilesBreakpoint(): boolean {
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

function splitFilePathParts(path: string): { basename: string; dir: string } {
  const lastSlash = path.lastIndexOf('/');
  if (lastSlash === -1) {
    return { basename: path, dir: '' };
  }
  return {
    basename: path.slice(lastSlash + 1),
    dir: path.slice(0, lastSlash),
  };
}

export const ReviewFiles: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <ReviewFilesInner key={id || 'none'} id={id} />;
};

const ReviewFilesInner: React.FC<{ id?: string }> = ({ id }) => {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const isNarrow = useNarrowFilesBreakpoint();

  const { hasProvider, isLoadingCapabilities, isPublicDemoMode, isAdmin } =
    useCapabilities();

  const [review, setReview] = useState<ReviewOut | null>(null);
  const [files, setFiles] = useState<ReviewFileOut[]>([]);
  const [filesTotal, setFilesTotal] = useState(0);
  const [filePage, setFilePage] = useState(1);
  const [findings, setFindings] = useState<FindingOut[]>([]);
  const [findingsTotal, setFindingsTotal] = useState(0);
  const [scopedFindingsByPath, setScopedFindingsByPath] = useState<
    Record<string, FindingOut[]>
  >({});
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [includeSkipped, setIncludeSkipped] = useState(false);
  const [userWrapOverride, setUserWrapOverride] = useState<boolean | null>(null);
  const [deepLinkNotice, setDeepLinkNotice] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isForbidden, setIsForbidden] = useState(false);
  const [isNotFound, setIsNotFound] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [runDetailsOpen, setRunDetailsOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [isUpdatingPublication, setIsUpdatingPublication] = useState(false);

  const [selectedFinding, setSelectedFinding] = useState<FindingOut | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isMobileSheetOpen, setIsMobileSheetOpen] = useState(false);

  const fetchGenRef = useRef(0);
  const scopedFetchGenRef = useRef(0);
  const deepLinkHandledRef = useRef<string | null>(null);
  const initialScrollDoneRef = useRef(false);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const mobileSheetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileSheetCloseRef = useRef<HTMLButtonElement | null>(null);
  const wasMobileSheetOpenRef = useRef(false);

  const includeAuth =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canDelete =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));
  const canPublish =
    hasProvider && !isLoadingCapabilities && isPublicDemoMode && isAdmin;

  const queryFileIdParam = searchParams.get('fileId');
  const queryFindingIdParam = searchParams.get('findingId');
  const queryLineParam = searchParams.get('line');
  const querySideParam = searchParams.get('side');

  const queryFileId =
    queryFileIdParam && /^\d+$/.test(queryFileIdParam)
      ? parseInt(queryFileIdParam, 10)
      : null;
  const queryFindingId =
    queryFindingIdParam && /^\d+$/.test(queryFindingIdParam)
      ? parseInt(queryFindingIdParam, 10)
      : null;
  const queryLine =
    queryLineParam && /^\d+$/.test(queryLineParam)
      ? parseInt(queryLineParam, 10)
      : null;
  const querySide: 'add' | 'del' | 'context' | null =
    querySideParam === 'add' || querySideParam === 'del' || querySideParam === 'context'
      ? querySideParam
      : null;

  // Normal route entry without deep-link target starts at top of page
  useEffect(() => {
    if (initialScrollDoneRef.current) return;
    initialScrollDoneRef.current = true;
    if (queryFileId === null && queryFindingId === null && queryLine === null) {
      window.scrollTo(0, 0);
    }
  }, [queryFileId, queryFindingId, queryLine]);

  // Clear private state immediately when auth role or token changes
  useEffect(() => {
    const handleAuthChange = () => {
      fetchGenRef.current += 1;
      scopedFetchGenRef.current += 1;
      deepLinkHandledRef.current = null;
      setReview(null);
      setFiles([]);
      setFilesTotal(0);
      setFilePage(1);
      setFindings([]);
      setFindingsTotal(0);
      setScopedFindingsByPath({});
      setSelectedFilePath(null);
      setSelectedFinding(null);
      setIsDrawerOpen(false);
      setIsMobileSheetOpen(false);
      setDeepLinkNotice(null);
      setIsForbidden(false);
      setIsNotFound(false);
      setErrorMessage(null);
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

  useEffect(() => {
    if (!id || (hasProvider && isLoadingCapabilities)) return;
    const controller = new AbortController();
    const gen = ++fetchGenRef.current;

    Promise.all([
      apiClient.getReview(id, { signal: controller.signal, includeAuth }),
      apiClient.listReviewFiles(
        id,
        { include_skipped: includeSkipped, page: filePage, page_size: FILES_PAGE_SIZE },
        { signal: controller.signal, includeAuth }
      ),
      apiClient.listReviewFindings(
        id,
        { page: 1, page_size: FILES_PAGE_SIZE },
        { signal: controller.signal, includeAuth }
      ),
    ])
      .then(async ([reviewData, filesPage, findingsPage]) => {
        if (controller.signal.aborted || gen !== fetchGenRef.current) return;

        let resolvedFilesPage = filesPage;
        let resolvedPageNum = filePage;
        let nextNotice: string | null = null;

        // Bounded page lookup when deep-linked ?fileId= sits on a later server page
        const deepKey = `${id}:${queryFileId ?? ''}:${includeSkipped}`;
        if (
          queryFileId !== null &&
          deepLinkHandledRef.current !== deepKey &&
          !filesPage.items.some((f) => f.id === queryFileId) &&
          filesPage.total > filesPage.items.length
        ) {
          deepLinkHandledRef.current = deepKey;
          const totalPages = Math.ceil(filesPage.total / FILES_PAGE_SIZE);
          const scanLimit = Math.min(totalPages, MAX_DEEP_LINK_SCAN_PAGES);
          let found = false;

          for (let p = 1; p <= scanLimit; p++) {
            if (p === filePage) continue;
            const candidate = await apiClient.listReviewFiles(
              id,
              { include_skipped: includeSkipped, page: p, page_size: FILES_PAGE_SIZE },
              { signal: controller.signal, includeAuth }
            );
            if (controller.signal.aborted || gen !== fetchGenRef.current) return;
            if (candidate.items.some((f) => f.id === queryFileId)) {
              resolvedFilesPage = candidate;
              resolvedPageNum = p;
              found = true;
              break;
            }
          }

          if (!found) {
            nextNotice =
              totalPages > MAX_DEEP_LINK_SCAN_PAGES
                ? `Deep-linked file #${queryFileId} was not found within the first ${MAX_DEEP_LINK_SCAN_PAGES * FILES_PAGE_SIZE} files. Browse pages below.`
                : `Deep-linked file #${queryFileId} was not found in this review.`;
          }
        }

        if (controller.signal.aborted || gen !== fetchGenRef.current) return;

        setReview(reviewData);
        setFiles(resolvedFilesPage.items);
        setFilesTotal(resolvedFilesPage.total);
        if (resolvedPageNum !== filePage) {
          setFilePage(resolvedPageNum);
        }
        setFindings(findingsPage.items);
        setFindingsTotal(findingsPage.total);
        setDeepLinkNotice(nextNotice);
        setErrorMessage(null);
        setIsForbidden(false);
        setIsNotFound(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || gen !== fetchGenRef.current) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setIsNotFound(true);
          setReview(null);
        } else if (err instanceof ApiClientError && err.status === 403) {
          setReview(null);
          setFiles([]);
          setFindings([]);
          setScopedFindingsByPath({});
          setSelectedFinding(null);
          setIsDrawerOpen(false);
          setIsForbidden(true);
        } else {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to load review files.'
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && gen === fetchGenRef.current) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    id,
    hasProvider,
    isLoadingCapabilities,
    includeSkipped,
    filePage,
    queryFileId,
    includeAuth,
    refreshTrigger,
  ]);

  // Body scroll lock, Escape close, and focus restoration for Mobile File Sheet
  useEffect(() => {
    if (!isMobileSheetOpen) {
      if (wasMobileSheetOpenRef.current) {
        wasMobileSheetOpenRef.current = false;
        requestAnimationFrame(() => {
          mobileSheetTriggerRef.current?.focus();
        });
      }
      return;
    }

    wasMobileSheetOpenRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const rafId = window.requestAnimationFrame(() => {
      mobileSheetCloseRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsMobileSheetOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMobileSheetOpen]);

  const findingsByPath = useMemo(() => {
    const map = new Map<string, FindingOut[]>();
    findings.forEach((f) => {
      const list = map.get(f.file_path) || [];
      list.push(f);
      map.set(f.file_path, list);
    });
    return map;
  }, [findings]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((f) => {
      if (!includeSkipped && f.skipped_reason) {
        return false;
      }
      if (q && !f.path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [files, includeSkipped, searchQuery]);

  const queryTargetFile = useMemo(() => {
    if (queryFileId === null || files.length === 0) return null;
    return files.find((f) => f.id === queryFileId) || null;
  }, [files, queryFileId]);

  const activeFile = useMemo(() => {
    if (selectedFilePath) {
      const explicit = filteredFiles.find((f) => f.path === selectedFilePath);
      if (explicit) return explicit;
      const inAll = files.find((f) => f.path === selectedFilePath);
      if (inAll && (includeSkipped || !inAll.skipped_reason) && searchQuery.trim() === '') {
        return inAll;
      }
    }
    if (queryTargetFile && searchQuery.trim() === '') {
      if (includeSkipped || !queryTargetFile.skipped_reason) {
        return queryTargetFile;
      }
    }
    return filteredFiles[0] || null;
  }, [selectedFilePath, filteredFiles, files, includeSkipped, searchQuery, queryTargetFile]);

  // Targeted per-file finding lookup when PR findings exceed page 1 (>100)
  const activeFilePath = activeFile?.path ?? null;
  useEffect(() => {
    if (
      !id ||
      !activeFilePath ||
      findingsTotal <= findings.length ||
      scopedFindingsByPath[activeFilePath] !== undefined
    ) {
      return;
    }

    const controller = new AbortController();
    const gen = ++scopedFetchGenRef.current;

    apiClient
      .listReviewFindings(
        id,
        { file_path: activeFilePath, page: 1, page_size: FILES_PAGE_SIZE },
        { signal: controller.signal, includeAuth }
      )
      .then((res) => {
        if (!controller.signal.aborted && gen === scopedFetchGenRef.current) {
          setScopedFindingsByPath((prev) => ({
            ...prev,
            [activeFilePath]: res.items,
          }));
        }
      })
      .catch(() => {
        // Keep page-1 findings fallback on transient error
      });

    return () => controller.abort();
  }, [id, activeFilePath, findingsTotal, findings.length, scopedFindingsByPath, includeAuth]);

  const activeIndex = useMemo(() => {
    if (!activeFile) return -1;
    return filteredFiles.findIndex((f) => f.id === activeFile.id);
  }, [filteredFiles, activeFile]);

  const activeFileFindings = useMemo(() => {
    if (!activeFile) return [];
    if (scopedFindingsByPath[activeFile.path] !== undefined) {
      return scopedFindingsByPath[activeFile.path];
    }
    return findingsByPath.get(activeFile.path) || [];
  }, [activeFile, scopedFindingsByPath, findingsByPath]);

  // Verify URL highlight strictly before marking a target line in DiffViewer
  const verifiedUrlTarget = useMemo(() => {
    if (!activeFile) {
      return { line: null, side: null, findingId: null };
    }
    if (queryFileId !== null && activeFile.id !== queryFileId) {
      return { line: null, side: null, findingId: null };
    }

    if (queryFindingId !== null) {
      const targetFinding = activeFileFindings.find((f) => f.id === queryFindingId);
      if (!targetFinding) {
        return { line: null, side: null, findingId: null };
      }
      const verified = verifyFindingDiffTarget(activeFile, targetFinding, querySide);
      if (!verified.verified || !verified.lineNumber) {
        return { line: null, side: null, findingId: null };
      }
      return {
        line: verified.lineNumber,
        side: verified.side,
        findingId: targetFinding.id,
      };
    }

    if (queryLine !== null && queryFileId === activeFile.id) {
      return { line: queryLine, side: querySide, findingId: null };
    }

    return { line: null, side: null, findingId: null };
  }, [activeFile, activeFileFindings, queryFileId, queryFindingId, queryLine, querySide]);

  const effectiveWrapLines =
    userWrapOverride !== null ? userWrapOverride : isNarrow;

  const selectFileAndClearDeepTarget = (file: ReviewFileOut) => {
    setSelectedFilePath(file.path);
    setDeepLinkNotice(null);
    if (queryFileIdParam || queryFindingIdParam || queryLineParam || querySideParam) {
      setSearchParams({}, { replace: true });
    }
  };

  const handlePrevFile = () => {
    if (activeIndex > 0) {
      selectFileAndClearDeepTarget(filteredFiles[activeIndex - 1]);
    }
  };

  const handleNextFile = () => {
    if (activeIndex >= 0 && activeIndex < filteredFiles.length - 1) {
      selectFileAndClearDeepTarget(filteredFiles[activeIndex + 1]);
    }
  };

  const handleFilePageChange = (nextPage: number) => {
    setIsLoading(true);
    setSelectedFilePath(null);
    setFilePage(nextPage);
    if (queryFileIdParam || queryFindingIdParam || queryLineParam || querySideParam) {
      setSearchParams({}, { replace: true });
    }
  };

  const handleOpenFindingDrawer = (
    finding: FindingOut,
    triggerEl?: HTMLElement | null
  ) => {
    drawerTriggerRef.current = triggerEl || null;
    setSelectedFinding(finding);
    setIsDrawerOpen(true);
  };

  const handleCloseDrawer = () => {
    setIsDrawerOpen(false);
    setSelectedFinding(null);
    requestAnimationFrame(() => {
      drawerTriggerRef.current?.focus();
    });
  };

  const handleFindingUpdated = (updated: FindingOut) => {
    setFindings((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    setScopedFindingsByPath((prev) => {
      const existing = prev[updated.file_path];
      if (!existing) return prev;
      return {
        ...prev,
        [updated.file_path]: existing.map((f) => (f.id === updated.id ? updated : f)),
      };
    });
    setSelectedFinding(updated);
  };

  const handleViewVerifiedLineInFiles = ({
    file,
    finding,
    lineNumber,
    side,
  }: {
    file: ReviewFileOut;
    finding: FindingOut;
    lineNumber: number;
    side: 'add' | 'del' | 'context';
  }) => {
    setSelectedFilePath(file.path);
    if (file.skipped_reason) {
      setIncludeSkipped(true);
    }
    const next = new URLSearchParams();
    next.set('fileId', String(file.id));
    next.set('findingId', String(finding.id));
    next.set('line', String(lineNumber));
    next.set('side', side);
    setSearchParams(next, { replace: true });
  };

  const handleManualRefresh = () => {
    setIsLoading(true);
    setRefreshTrigger((prev) => prev + 1);
  };

  const handleDeleteReview = async () => {
    if (!id) return;
    setIsDeleting(true);
    try {
      await apiClient.deleteReview(id);
      window.location.assign('/history');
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

  const handleSelectFileAndCloseSheet = () => {
    setIsMobileSheetOpen(false);
  };

  if (isLoading && !review && !isForbidden && !isNotFound) {
    return (
      <div className="ps-review-page" aria-label="Loading review files">
        <div className="ps-review-loading">
          <Skeleton width="220px" height="20px" className="mb-3" />
          <Skeleton width="64%" height="36px" className="mb-3" />
          <Skeleton width="100%" height="420px" />
        </div>
      </div>
    );
  }

  if (isForbidden) {
    return (
      <div className="ps-review-page" data-testid="files-forbidden-state">
        <EmptyState
          title="403 — Private Review Access Restricted"
          description="This review's modified files and diffs belong to another session or require administrator authentication."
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
  const summary = review.findings_summary || {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    total: findingsTotal || findings.length,
  };
  const totalFindingsCount = review.findings_summary ? summary.total : findingsTotal || findings.length;
  const isCompleted = review.status === 'completed';
  const isFailed = review.status === 'failed';
  const showNonRoutineNotice = isNonRoutineReviewWarning(review);

  const totalFilePages = Math.max(1, Math.ceil(filesTotal / FILES_PAGE_SIZE));
  const isPartialPageView = filesTotal > files.length || filesTotal < review.files_changed;
  const isFilteredView = searchQuery.trim().length > 0 || !includeSkipped;
  const loadedAdded = filteredFiles.reduce((sum, f) => sum + (f.additions || 0), 0);
  const loadedDeleted = filteredFiles.reduce((sum, f) => sum + (f.deletions || 0), 0);

  const renderFileListItems = (onItemPicked?: (file: ReviewFileOut) => void) => (
    <ul className="ps-file-list" aria-label="Changed files">
      {filteredFiles.map((file) => {
        const isSelected = activeFile?.id === file.id;
        const fileFindings =
          scopedFindingsByPath[file.path] ?? findingsByPath.get(file.path) ?? [];
        const findingBadgeCount =
          findingsTotal > findings.length && scopedFindingsByPath[file.path] === undefined
            ? file.findings_count
            : fileFindings.length;
        const highestSeverity = fileFindings.reduce<Severity | null>((best, f) => {
          if (!best || SEVERITY_RANK[f.severity] > SEVERITY_RANK[best]) {
            return f.severity;
          }
          return best;
        }, null);
        const { basename, dir } = splitFilePathParts(file.path);
        const countLabel =
          findingBadgeCount > 0
            ? `${findingBadgeCount} finding${findingBadgeCount === 1 ? '' : 's'}`
            : file.skipped_reason || !file.patch
              ? 'Patch unavailable'
              : 'No findings';

        return (
          <li key={file.id}>
            <button
              type="button"
              className={`ps-file-row ${isSelected ? 'is-selected' : ''}`}
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => {
                selectFileAndClearDeepTarget(file);
                onItemPicked?.(file);
              }}
            >
              <div className="ps-file-row-top">
                <span className="ps-file-row-icon" aria-hidden="true">
                  {file.skipped_reason || !file.patch ? (
                    <FileWarning size={15} />
                  ) : (
                    <FileCode2 size={15} />
                  )}
                </span>
                <div className="ps-file-row-names" title={file.path}>
                  <span className="ps-file-row-base font-mono">{basename}</span>
                  {dir && <span className="ps-file-row-dir font-mono">{dir}/</span>}
                </div>
              </div>

              <div className="ps-file-row-meta">
                <span className="ps-file-row-status">
                  {highestSeverity && (
                    <span className={`ps-severity-chip is-${highestSeverity}`}>
                      {formatSeverityDisplay(highestSeverity)}
                    </span>
                  )}
                  <span className="ps-file-row-count">{countLabel}</span>
                </span>
                <span className="ps-file-row-deltas font-mono">
                  <span className="ps-diff-add">+{file.additions}</span>
                  <span className="ps-diff-del">-{file.deletions}</span>
                </span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );

  const renderServerPaginationFooter = () => {
    if (filesTotal <= FILES_PAGE_SIZE) return null;
    return (
      <div className="ps-files-pagination" data-testid="files-server-pagination">
        <span className="ps-files-page-label">
          Page {filePage} of {totalFilePages} ({files.length} of {filesTotal} loaded)
        </span>
        <div className="ps-files-page-actions">
          <button
            type="button"
            className="ps-files-page-btn"
            disabled={filePage <= 1 || isLoading}
            onClick={() => handleFilePageChange(filePage - 1)}
          >
            Prev page
          </button>
          <button
            type="button"
            className="ps-files-page-btn"
            disabled={filePage >= totalFilePages || isLoading}
            onClick={() => handleFilePageChange(filePage + 1)}
          >
            Next page
          </button>
        </div>
      </div>
    );
  };

  const drawerMatchedFile = selectedFinding
    ? files.find(
        (f) => f.review_id === review.id && f.path === selectedFinding.file_path
      ) || null
    : null;

  const isExactReviewSummary =
    !isPartialPageView &&
    !isFilteredView &&
    loadedAdded === review.additions &&
    loadedDeleted === review.deletions;

  return (
    <div className="ps-review-page" data-testid="review-files-workspace">
      <ReviewWorkspaceHeader
        review={review}
        activeTab="files"
        findingsCount={totalFindingsCount}
        filesCount={review.files_changed}
        returnTo={returnTo}
        returnLabel={returnLabel}
        isRefreshing={isLoading}
        canPublish={canPublish && isCompleted}
        canDelete={canDelete}
        runDetailsOpen={runDetailsOpen}
        showTabs={review.status === 'completed' || review.status === 'failed'}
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

      {deepLinkNotice && (
        <div className="ps-review-notice is-warning" role="status" data-testid="files-deeplink-notice">
          <AlertTriangle size={17} aria-hidden="true" />
          <div className="ps-review-notice-copy">
            <span>{deepLinkNotice}</span>
          </div>
        </div>
      )}

      {isFailed && (
        <div className="ps-review-notice is-failed" role="alert">
          <AlertTriangle size={17} aria-hidden="true" />
          <div className="ps-review-notice-copy">
            <strong>
              {review.files_changed === 0 && review.current_stage !== 'completed'
                ? 'Review failed before analysis'
                : 'Review did not complete all stages.'}
            </strong>{' '}
            <span>
              {review.error_message ||
                'An unexpected error occurred during review processing.'}
              {review.error_code ? ` (${review.error_code})` : ''}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleManualRefresh}
            data-testid="refresh-status-btn"
          >
            Refresh status
          </button>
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

      {files.length === 0 ? (
        <div className="ps-files-empty-card" data-testid="no-files-empty-state">
          <EmptyState
            title={
              isFailed && review.files_changed === 0
                ? 'Changed files unavailable'
                : 'No changed files recorded'
            }
            description={
              isFailed
                ? 'This review failed before changed files could be stored.'
                : 'No files were changed in this pull request or persisted in this review.'
            }
            action={
              <Link to={`/reviews/${review.id}`} className="btn btn-secondary btn-sm">
                <ArrowLeft size={15} />
                <span>Back to Findings</span>
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {isNarrow && (
            <div className="ps-mobile-file-bar" data-testid="mobile-file-selector-bar">
              <button
                ref={mobileSheetTriggerRef}
                type="button"
                className="ps-mobile-file-trigger"
                aria-haspopup="dialog"
                aria-expanded={isMobileSheetOpen}
                aria-controls="ps-mobile-files-sheet"
                onClick={() => setIsMobileSheetOpen(true)}
                data-testid="mobile-file-selector-btn"
              >
                <FileCode2 size={15} aria-hidden="true" />
                <span className="ps-mobile-file-trigger-path font-mono">
                  {activeFile ? activeFile.path : 'Select changed file'}
                </span>
                <ChevronDown size={15} aria-hidden="true" />
              </button>

              <div className="ps-diff-nav-btns" role="group" aria-label="Adjacent files">
                <button
                  type="button"
                  className="ps-diff-nav-btn"
                  disabled={activeIndex <= 0}
                  onClick={handlePrevFile}
                  aria-label="Previous file"
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ps-diff-nav-btn"
                  disabled={activeIndex < 0 || activeIndex >= filteredFiles.length - 1}
                  onClick={handleNextFile}
                  aria-label="Next file"
                >
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className="ps-files-split-card" data-testid="files-split-card">
            {!isNarrow && (
              <aside className="ps-files-sidebar" aria-label="Changed files browser">
                <div className="ps-files-search-wrap">
                  <div className="ps-files-search-box">
                    <Search size={14} className="ps-files-search-icon" aria-hidden="true" />
                    <input
                      type="text"
                      className="ps-files-search-input"
                      placeholder={
                        filesTotal > files.length
                          ? `Filter page ${filePage} files`
                          : 'Find a file'
                      }
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      aria-label="Search changed files"
                      data-testid="file-search-input"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="ps-files-search-clear"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear file search"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <label className="ps-files-checkbox-row">
                    <input
                      type="checkbox"
                      checked={includeSkipped}
                      onChange={(e) => {
                        setFilePage(1);
                        setIsLoading(true);
                        setIncludeSkipped(e.target.checked);
                      }}
                      data-testid="include-skipped-checkbox"
                    />
                    <span>Include skipped and binary files</span>
                  </label>
                </div>

                <div className="ps-files-list-scroll">
                  {filteredFiles.length === 0 ? (
                    <div className="ps-files-no-match" data-testid="files-search-empty">
                      <p className="ps-files-no-match-title">No matching files</p>
                      <p className="ps-files-no-match-desc">
                        {searchQuery.trim()
                          ? `No files on this page match "${searchQuery.trim()}".`
                          : 'Only skipped or binary files exist on this page.'}
                      </p>
                      {searchQuery.trim() ? (
                        <button
                          type="button"
                          className="ps-clear-filters-btn"
                          onClick={() => setSearchQuery('')}
                        >
                          Clear search
                        </button>
                      ) : !includeSkipped ? (
                        <button
                          type="button"
                          className="ps-clear-filters-btn"
                          onClick={() => {
                            setFilePage(1);
                            setIsLoading(true);
                            setIncludeSkipped(true);
                          }}
                        >
                          Show skipped files
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    renderFileListItems()
                  )}
                </div>

                {renderServerPaginationFooter()}

                <div className="ps-files-sidebar-note" data-testid="files-totals-note">
                  {isExactReviewSummary ? (
                    <span>
                      {filesTotal} {filesTotal === 1 ? 'file' : 'files'} ·{' '}
                      <span className="ps-diff-add">+{review.additions}</span>{' '}
                      <span className="ps-diff-del">-{review.deletions}</span>
                    </span>
                  ) : (
                    <span>
                      Showing {filteredFiles.length} of {filesTotal} ({loadedAdded >= 0 ? `+${loadedAdded}` : loadedAdded}{' '}
                      -{loadedDeleted} shown) · PR total: {review.files_changed} {review.files_changed === 1 ? 'file' : 'files'} (+
                      {review.additions} -{review.deletions})
                    </span>
                  )}
                </div>
              </aside>
            )}

            <main className="ps-diff-pane">
              {activeFile ? (
                <DiffViewer
                  file={activeFile}
                  findings={activeFileFindings}
                  onSelectFinding={handleOpenFindingDrawer}
                  targetLine={verifiedUrlTarget.line}
                  targetSide={verifiedUrlTarget.side}
                  targetFindingId={verifiedUrlTarget.findingId}
                  wrapLines={effectiveWrapLines}
                  onToggleWrap={() => setUserWrapOverride(!effectiveWrapLines)}
                  hasPrevFile={activeIndex > 0}
                  hasNextFile={
                    activeIndex >= 0 && activeIndex < filteredFiles.length - 1
                  }
                  onPrevFile={handlePrevFile}
                  onNextFile={handleNextFile}
                  hidePathOnMobile={isNarrow}
                  filePositionLabel={
                    activeIndex >= 0
                      ? filesTotal > files.length
                        ? `File ${activeIndex + 1} of ${filteredFiles.length} (page ${filePage}/${totalFilePages})`
                        : `File ${activeIndex + 1} of ${filteredFiles.length}`
                      : undefined
                  }
                />
              ) : (
                <div className="ps-files-no-match is-main">
                  <p className="ps-files-no-match-title">No file selected</p>
                  <p className="ps-files-no-match-desc">
                    Adjust or clear the file search filter
                    {isNarrow ? ' using the file selector' : ' in the sidebar'} to inspect diffs.
                  </p>
                </div>
              )}
            </main>
          </div>
        </>
      )}

      {isNarrow && isMobileSheetOpen && (
        <div
          className="ps-sheet-backdrop"
          role="presentation"
          onClick={() => setIsMobileSheetOpen(false)}
        >
          <div
            id="ps-mobile-files-sheet"
            className="ps-files-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Changed files"
            data-testid="mobile-files-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ps-files-sheet-header">
              <h2 className="ps-files-sheet-title">
                Files changed ({filteredFiles.length}
                {filesTotal > files.length ? ` on page ${filePage}` : ''})
              </h2>
              <button
                ref={mobileSheetCloseRef}
                type="button"
                className="ps-drawer-close-icon"
                aria-label="Close files selector"
                onClick={() => setIsMobileSheetOpen(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="ps-files-search-wrap">
              <div className="ps-files-search-box">
                <Search size={14} className="ps-files-search-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="ps-files-search-input"
                  placeholder="Find a file"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search changed files"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="ps-files-search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear file search"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                )}
              </div>

              <label className="ps-files-checkbox-row">
                <input
                  type="checkbox"
                  checked={includeSkipped}
                  onChange={(e) => {
                    setFilePage(1);
                    setIsLoading(true);
                    setIncludeSkipped(e.target.checked);
                  }}
                />
                <span>Include skipped and binary files</span>
              </label>
            </div>

            <div className="ps-files-sheet-scroll">
              {filteredFiles.length === 0 ? (
                <div className="ps-files-no-match">
                  <p className="ps-files-no-match-title">No matching files</p>
                  {searchQuery.trim() && (
                    <button
                      type="button"
                      className="ps-clear-filters-btn"
                      onClick={() => setSearchQuery('')}
                    >
                      Clear search
                    </button>
                  )}
                </div>
              ) : (
                renderFileListItems(handleSelectFileAndCloseSheet)
              )}
            </div>

            {renderServerPaginationFooter()}

            <footer className="ps-files-sheet-footer" data-testid="mobile-sheet-totals-footer">
              {isExactReviewSummary ? (
                <>
                  <span>{filesTotal} {filesTotal === 1 ? 'file' : 'files'}</span>
                  <span className="font-mono">
                    <span className="ps-diff-add">+{review.additions}</span>{' '}
                    <span className="ps-diff-del">-{review.deletions}</span>
                  </span>
                </>
              ) : (
                <>
                  <span>
                    {filteredFiles.length} shown · PR: {review.files_changed} {review.files_changed === 1 ? 'file' : 'files'}
                  </span>
                  <span className="font-mono">
                    Shown +{loadedAdded} -{loadedDeleted} · PR{' '}
                    <span className="ps-diff-add">+{review.additions}</span>{' '}
                    <span className="ps-diff-del">-{review.deletions}</span>
                  </span>
                </>
              )}
            </footer>
          </div>
        </div>
      )}

      <FindingDetailDrawer
        finding={selectedFinding}
        isOpen={isDrawerOpen}
        isPublishedExample={review.is_published_example === true}
        matchedFile={drawerMatchedFile}
        onClose={handleCloseDrawer}
        onFindingUpdated={handleFindingUpdated}
        onViewVerifiedLine={handleViewVerifiedLineInFiles}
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
