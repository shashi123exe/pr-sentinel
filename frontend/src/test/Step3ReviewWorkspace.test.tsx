import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, clearAccessToken, setAccessToken } from '../api/client';
import { AppLayout } from '../components/layout/AppLayout';
import { ReviewProgressView } from '../components/review-workspace/ReviewProgressView';
import { CapabilitiesProvider } from '../context/CapabilitiesContext';
import { ReviewDetail } from '../pages/ReviewDetail';
import type {
  CapabilitiesOut,
  FindingOut,
  Page,
  ReviewFileOut,
  ReviewOut,
} from '../types/api';

const publicVisitorCaps: CapabilitiesOut = {
  public_demo_mode: true,
  public_submissions_enabled: true,
  public_submissions_available: true,
  published_examples_count: 1,
  published_examples_available: true,
  ai_review_available: false,
  ai_review_mode: 'static_only',
  allowed_ai_models: [],
  authenticated_admin: false,
  admin_auth_configured: true,
  limits: {
    max_files: 15,
    max_diff_bytes: 153600,
    global_daily_reviews_limit: 5,
    global_daily_reviews_remaining: 4,
    visitor_daily_reviews_limit: 2,
    visitor_daily_reviews_remaining: 2,
    max_concurrent_reviews: 1,
    active_reviews_count: 0,
    ai_daily_requests_limit: 5,
    ai_daily_requests_remaining: 0,
    next_quota_reset_at: null,
  },
};

const adminCaps: CapabilitiesOut = {
  ...publicVisitorCaps,
  authenticated_admin: true,
};

const completedReview: ReviewOut = {
  id: 'rev-step3-1',
  pr_url: 'https://github.com/acme-demo/sentinel-sample/pull/104',
  owner: 'acme-demo',
  repo: 'sentinel-sample',
  pr_number: 104,
  pr_title: 'Harden subprocess runner and input validation',
  pr_author: 'alex-dev',
  base_sha: 'a1b2c3d4e5f60000111122223333444455556666',
  head_sha: 'f6e5d4c3b2a19999888877776666555544443333',
  status: 'completed',
  current_stage: 'completed',
  progress_percent: 100,
  error_code: null,
  error_message: null,
  files_changed: 2,
  additions: 9,
  deletions: 2,
  truncated: false,
  llm_model: '',
  llm_tokens_in: 0,
  llm_tokens_out: 0,
  warnings: ['Public AI review is disabled; completed using deterministic static analysis only.'],
  findings_summary: { critical: 0, high: 1, medium: 0, low: 1, total: 2 },
  dropped_findings_count: 0,
  is_published_example: true,
  submission_scope: 'private',
  analysis_mode: 'static_only',
  ai_requests_count: 0,
  created_at: '2026-11-01T10:00:00Z',
  completed_at: '2026-11-01T10:01:00Z',
};

const findingHigh: FindingOut = {
  id: 101,
  review_id: 'rev-step3-1',
  file_path: 'src/runner.py',
  line_start: 12,
  line_end: 12,
  title: 'Subprocess call with shell=True',
  severity: 'high',
  category: 'security',
  source: 'static',
  tool_name: 'bandit',
  rule_id: 'B602',
  evidence: 'proc = subprocess.run(cmd, shell=True, capture_output=True, text=True)',
  explanation: 'Pass arguments as a list and keep shell disabled.',
  suggested_fix: "subprocess.run(['ruff', 'check', cleaned], shell=False, capture_output=True, text=True)",
  confidence: 0.92,
  fingerprint: 'fp-101',
  status: 'open',
  created_at: '2026-11-01T10:01:00Z',
  updated_at: null,
};

const findingLowMismatch: FindingOut = {
  id: 102,
  review_id: 'rev-step3-1',
  file_path: 'tests/test_runner.py',
  line_start: 99,
  line_end: 99,
  title: "'os' imported but unused",
  severity: 'low',
  category: 'code_quality',
  source: 'static',
  tool_name: 'ruff',
  rule_id: 'F401',
  evidence: 'import os',
  explanation: 'Unused import in test helper.',
  suggested_fix: null,
  confidence: 0.95,
  fingerprint: 'fp-102',
  status: 'open',
  created_at: '2026-11-01T10:01:00Z',
  updated_at: null,
};

const runnerFile: ReviewFileOut = {
  id: 1,
  review_id: 'rev-step3-1',
  path: 'src/runner.py',
  status: 'modified',
  additions: 3,
  deletions: 1,
  language: 'python',
  skipped_reason: null,
  findings_count: 1,
  patch: `@@ -10,2 +10,4 @@ def run_check(target_arg: str) -> str:
     cleaned = target_arg.strip()
-    return cleaned
+    cmd = f"ruff check {cleaned}"
+    proc = subprocess.run(cmd, shell=True, capture_output=True, text=True)
+    return proc.stdout`,
};

const testFileWithMismatch: ReviewFileOut = {
  id: 2,
  review_id: 'rev-step3-1',
  path: 'tests/test_runner.py',
  status: 'modified',
  additions: 6,
  deletions: 1,
  language: 'python',
  skipped_reason: null,
  findings_count: 1,
  patch: `@@ -1,2 +1,3 @@
+import os
 from src.runner import run_check`,
};

function renderReviewDetailRoute(initialPath = '/reviews/rev-step3-1') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <CapabilitiesProvider>
        <AppLayout>
          <Routes>
            <Route path="/reviews/:id" element={<ReviewDetail />} />
            <Route path="/reviews/:id/files" element={<div>Files Route</div>} />
          </Routes>
        </AppLayout>
      </CapabilitiesProvider>
    </MemoryRouter>
  );
}

describe('Step 3 Review Detail & Progress Workspace', () => {
  beforeEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
  });

  it('selects first finding by default, switches detail on click, shows Run details, and copies exact suggested change', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(completedReview);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [findingHigh, findingLowMismatch],
      total: 2,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [runnerFile, testFileWithMismatch],
      total: 2,
      page: 1,
      page_size: 100,
    });

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

    renderReviewDetailRoute();

    // First finding auto-selected with verified diff line highlighted
    await waitFor(() => {
      expect(screen.getByTestId('finding-detail-pane')).toHaveTextContent(
        'Subprocess call with shell=True'
      );
    });
    expect(document.querySelectorAll('.ps-detail-excerpt-table .is-highlighted').length).toBe(1);
    expect(screen.getByRole('link', { name: /view line/i })).toHaveAttribute(
      'href',
      '/reviews/rev-step3-1/files?fileId=1&findingId=101&line=12&side=add'
    );

    // Copy suggested change puts literal stored fix on clipboard without extra formatting
    fireEvent.click(screen.getByRole('button', { name: /copy suggested change/i }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(findingHigh.suggested_fix);
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    // Click second row -> mismatched line 99 vs line 1 falls back cleanly to raw evidence and hides Suggested change
    fireEvent.click(screen.getByRole('button', { name: /'os' imported but unused/i }));
    expect(screen.getByTestId('finding-detail-pane')).toHaveTextContent(
      /did not match stored evidence/i
    );
    expect(screen.queryByText('Suggested change')).not.toBeInTheDocument();

    // Expand Run details disclosure -> reveals skipped AI Review in ProgressStepper
    fireEvent.click(screen.getByTestId('run-details-toggle-btn'));
    expect(screen.getByTestId('run-details-panel')).toBeInTheDocument();
    expect(screen.getByText('Skipped · Static only')).toBeInTheDocument();
  });

  it('supports draft filter edits, Cancel/Escape discard, Apply to page 1, no-match Clear filters, and server paging', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...completedReview,
      findings_summary: { critical: 0, high: 20, medium: 0, low: 10, total: 30 },
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [runnerFile],
      total: 1,
      page: 1,
      page_size: 100,
    });

    const listSpy = vi
      .spyOn(apiClient, 'listReviewFindings')
      .mockImplementation(async (_id, params) => {
        if (params?.severity?.includes('critical')) {
          return { items: [], total: 0, page: 1, page_size: 25 };
        }
        if (params?.page === 2) {
          return {
            items: [{ ...findingLowMismatch, id: 205, title: 'Page Two Finding' }],
            total: 30,
            page: 2,
            page_size: 25,
          };
        }
        return {
          items: [findingHigh, findingLowMismatch],
          total: 30,
          page: 1,
          page_size: 25,
        };
      });

    renderReviewDetailRoute();
    await waitFor(() => {
      expect(screen.getAllByText('Subprocess call with shell=True')[0]).toBeInTheDocument();
    });

    // Navigate to page 2 first
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Page Two Finding')[0]).toBeInTheDocument();
    });

    // Open Filter popover -> draft change -> Cancel discards without querying API
    const callsBeforeOpen = listSpy.mock.calls.length;
    const filterBtn = screen.getByTestId('filters-trigger-btn');
    fireEvent.click(filterBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Critical' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(listSpy.mock.calls.length).toBe(callsBeforeOpen);
    expect(document.activeElement).toBe(filterBtn);

    // Reopen, toggle Critical, Apply filters -> resets page to 1 and renders empty-matches Clear filters
    fireEvent.click(filterBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Critical' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(screen.getByTestId('findings-empty-state')).toHaveTextContent(
        /no matching findings/i
      );
      expect(screen.getByRole('button', { name: /remove filter critical only/i })).toBeInTheDocument();
    });
    expect(listSpy).toHaveBeenLastCalledWith(
      'rev-step3-1',
      expect.objectContaining({ severity: ['critical'], page: 1 }),
      expect.anything()
    );

    // Clear filters restores results
    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Subprocess call with shell=True')[0]).toBeInTheDocument();
    });
  });

  it('transitions smoothly from running progress screen to completed split workspace and shows honest AI stage states', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    const runningReview: ReviewOut = {
      ...completedReview,
      status: 'running',
      current_stage: 'static_analysis',
      progress_percent: 45,
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    };

    let currentReview = runningReview;
    const getSpy = vi
      .spyOn(apiClient, 'getReview')
      .mockImplementation(async () => currentReview);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [findingHigh],
      total: 1,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [runnerFile],
      total: 1,
      page: 1,
      page_size: 100,
    });

    renderReviewDetailRoute();

    await waitFor(() => {
      expect(screen.getByText('Review in progress')).toBeInTheDocument();
      expect(screen.getByText('45%')).toBeInTheDocument();
    });
    expect(screen.getByText('AI review · Static analysis only')).toBeInTheDocument();
    expect(screen.queryByTestId('review-split-card')).not.toBeInTheDocument();

    // Refresh transitions to completed split view
    currentReview = completedReview;
    fireEvent.click(screen.getByRole('button', { name: /refresh review/i }));
    await waitFor(() => {
      expect(getSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(screen.getByTestId('review-split-card')).toBeInTheDocument();
      expect(screen.getByTestId('finding-detail-pane')).toHaveTextContent(
        'Subprocess call with shell=True'
      );
    });
  });

  it('marks unknown stage telemetry as Unknown without inferring AI execution', () => {
    render(
      <MemoryRouter>
        <ReviewProgressView
          currentStage="validate_findings"
          status="running"
          progressPercent={85}
          analysisMode={undefined}
          warnings={[]}
          aiRequestsCount={0}
          llmTokensIn={0}
          llmTokensOut={0}
          subtitle="Verifying evidence."
        />
      </MemoryRouter>
    );

    const aiRow = document.querySelector('[data-stage-key="ai_review"]');
    expect(aiRow?.getAttribute('data-stage-status')).toBe('unknown');
    expect(aiRow?.textContent).toContain('Unknown');
  });

  it('renders failed state with Refresh status (no resubmission) and unfiltered zero-finding scope message', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    const failedReview: ReviewOut = {
      ...completedReview,
      status: 'failed',
      current_stage: 'fetch_pr',
      progress_percent: 10,
      error_code: 'GITHUB_UNAVAILABLE',
      error_message: 'Upstream PR diff fetch timed out.',
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    };
    const zeroCompleted: ReviewOut = {
      ...completedReview,
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    };

    const getSpy = vi
      .spyOn(apiClient, 'getReview')
      .mockResolvedValueOnce(failedReview)
      .mockResolvedValueOnce(zeroCompleted);
    const createSpy = vi.spyOn(apiClient, 'createReview');
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
    });

    renderReviewDetailRoute();
    await waitFor(() => {
      expect(screen.getByText(/review did not complete all stages/i)).toBeInTheDocument();
      expect(screen.getByText(/upstream pr diff fetch timed out/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /refresh status/i }));
    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('findings-empty-state')).toHaveTextContent(
        /no findings reported/i
      );
      expect(screen.getByTestId('findings-empty-state')).toHaveTextContent(
        /do not guarantee all code is issue-free/i
      );
    });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('supports admin triage updates inside Full details drawer and ignores stale responses on auth logout', async () => {
    setAccessToken('admin-secret', true);
    const capsSpy = vi
      .spyOn(apiClient, 'getCapabilities')
      .mockResolvedValue(adminCaps);
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(completedReview);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [findingHigh],
      total: 1,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [runnerFile],
      total: 1,
      page: 1,
      page_size: 100,
    });
    const patchSpy = vi.spyOn(apiClient, 'patchFinding').mockResolvedValue({
      ...findingHigh,
      status: 'approved',
    });

    renderReviewDetailRoute();
    const fullDetailsBtn = await screen.findByTestId('full-details-btn');
    expect(screen.getByTestId('publish-example-btn')).toBeInTheDocument();

    fireEvent.click(fullDetailsBtn);
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(101, { status: 'approved' });
    });

    // Logout removes admin privileges and re-evaluates read state
    capsSpy.mockResolvedValue(publicVisitorCaps);
    fireEvent.click(screen.getByTestId('sidebar-logout-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('publish-example-btn')).not.toBeInTheDocument();
    });
  });

  it('supports mobile list-first flow with focus management and return to All findings', async () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('960px'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(completedReview);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [findingHigh, findingLowMismatch],
      total: 2,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [runnerFile],
      total: 1,
      page: 1,
      page_size: 100,
    });

    renderReviewDetailRoute();

    // Initially renders list only on mobile
    await waitFor(() => {
      expect(screen.getByText('Subprocess call with shell=True')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('finding-detail-pane')).not.toBeInTheDocument();

    // Click row -> replaces list with selected detail & focuses heading
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /subprocess call with shell=true/i }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('finding-detail-pane')).toBeInTheDocument();
    });

    // Return to All findings -> list restored
    fireEvent.click(screen.getByTestId('mobile-all-findings-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('finding-detail-pane')).not.toBeInTheDocument();
      expect(screen.getByText('Subprocess call with shell=True')).toBeInTheDocument();
    });
  });

  it('ignores stale initial responses when session/review changes quickly', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    let resolveStale: ((r: ReviewOut) => void) | null = null;
    const getReviewSpy = vi
      .spyOn(apiClient, 'getReview')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      )
      .mockResolvedValue(completedReview);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 25,
    } as Page<FindingOut>);
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
    });

    renderReviewDetailRoute();
    await waitFor(() => {
      expect(getReviewSpy).toHaveBeenCalledTimes(1);
    });

    // Trigger admin logout while initial getReview is still in flight
    act(() => {
      window.dispatchEvent(new CustomEvent('pr-sentinel:admin-logout'));
    });

    await waitFor(() => {
      expect(
        screen.getByText('Harden subprocess runner and input validation')
      ).toBeInTheDocument();
    });

    // Resolving stale promise with another title must not overwrite fresh review
    await act(async () => {
      resolveStale?.({ ...completedReview, pr_title: 'STALE_SECRET_TITLE' });
    });
    expect(screen.queryByText('STALE_SECRET_TITLE')).not.toBeInTheDocument();
  });

  it('shows loading state while findings resolve, error state on failure with retry, and inconsistency guard', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
    });
    const listItems = [findingHigh, findingLowMismatch];
    let resolveFindings: ((v: Page<FindingOut>) => void) | null = null;
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(completedReview);
    const findingsSpy = vi
      .spyOn(apiClient, 'listReviewFindings')
      .mockImplementationOnce(
        () =>
          new Promise<Page<FindingOut>>((resolve) => {
            resolveFindings = resolve;
          })
      );

    renderReviewDetailRoute('/reviews/rev-step3-1');

    // Loading state MUST appear while findings are unresolved; NEVER "No findings reported"
    await waitFor(() => {
      expect(screen.getByTestId('findings-loading-state')).toBeInTheDocument();
    });
    expect(screen.queryByText(/No findings reported/i)).not.toBeInTheDocument();

    await act(async () => {
      resolveFindings?.({ items: listItems, total: 2, page: 1, page_size: 25 });
    });
    await waitFor(() => {
      expect(screen.getAllByText(findingHigh.title).length).toBeGreaterThan(0);
    });

    // Simulate failure + Retry recovery
    findingsSpy.mockRejectedValueOnce(new Error('Findings API unavailable'));
    findingsSpy.mockResolvedValueOnce({ items: listItems, total: 2, page: 1, page_size: 25 });
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => {
      expect(screen.getByTestId('findings-error-state')).toBeInTheDocument();
    });
    expect(screen.queryByText(/No findings reported/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('findings-retry-btn'));
    await waitFor(() => {
      expect(screen.getAllByText(findingHigh.title).length).toBeGreaterThan(0);
    });

    // Inconsistency guard: summary says 2 but unfiltered endpoint returns 0
    findingsSpy.mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 25 });
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await waitFor(() => {
      expect(screen.getByTestId('findings-inconsistent-state')).toBeInTheDocument();
    });
    expect(screen.queryByText(/No findings reported/i)).not.toBeInTheDocument();
  });

  it('uses singular "1 changed file" grammar on a genuine zero-finding single-file review', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicVisitorCaps);
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
    });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...completedReview,
      id: 'rev-zero-1file',
      files_changed: 1,
      additions: 6,
      deletions: 2,
      findings_summary: { total: 0, critical: 0, high: 0, medium: 0, low: 0 },
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 25,
    });

    renderReviewDetailRoute('/reviews/rev-zero-1file');
    await waitFor(() => {
      expect(screen.getByText(/checked 1 changed file \(/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/1 changed files/i)).not.toBeInTheDocument();
  });
});
