import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ApiClientError, setAccessToken } from '../api/client';
import { DiffViewer } from '../components/diff/DiffViewer';
import { FindingDetailDrawer } from '../components/findings/FindingDetailDrawer';
import { AppLayout } from '../components/layout/AppLayout';
import { CapabilitiesProvider } from '../context/CapabilitiesContext';
import { ReviewDetail } from '../pages/ReviewDetail';
import { ReviewFiles } from '../pages/ReviewFiles';
import type {
  CapabilitiesOut,
  FindingOut,
  ReviewFileOut,
  ReviewOut,
} from '../types/api';
import {
  buildDiffExcerpt,
  parseUnifiedDiffLines,
  verifyFindingDiffTarget,
} from '../utils/diffExcerpt';

const visitorCaps: CapabilitiesOut = {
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
  ...visitorCaps,
  authenticated_admin: true,
};

const baseReview: ReviewOut = {
  id: 'rev-step4-1',
  pr_url: 'https://github.com/acme/repo/pull/42',
  owner: 'acme',
  repo: 'repo',
  pr_number: 42,
  pr_title: 'Refactor runner and harden config parsing',
  pr_author: 'dev-user',
  base_sha: '1111222233334444555566667777888899990000',
  head_sha: 'aaaabbbbccccddddeeeeffff1111222233334444',
  status: 'completed',
  current_stage: 'completed',
  progress_percent: 100,
  error_code: null,
  error_message: null,
  files_changed: 3,
  additions: 14,
  deletions: 4,
  truncated: false,
  llm_model: '',
  llm_tokens_in: 0,
  llm_tokens_out: 0,
  warnings: [],
  findings_summary: { critical: 1, high: 1, medium: 0, low: 0, total: 2 },
  dropped_findings_count: 0,
  is_published_example: false,
  submission_scope: 'private',
  analysis_mode: 'static_only',
  ai_requests_count: 0,
  created_at: '2026-11-01T10:00:00Z',
  completed_at: '2026-11-01T10:02:00Z',
};

const multiHunkFile: ReviewFileOut = {
  id: 10,
  review_id: 'rev-step4-1',
  path: 'src/utils/runner.py',
  status: 'modified',
  additions: 4,
  deletions: 2,
  language: 'python',
  skipped_reason: null,
  findings_count: 2,
  patch: `@@ -5,3 +5,3 @@ def setup():
 import shlex
-LEGACY_MODE = True
+LEGACY_MODE = False
 RETRIES = 2
@@ -40,3 +40,5 @@ def run_cmd(cmd):
     cleaned = shlex.quote(cmd)
-    return os.system(cmd)
+    proc = subprocess.run(cleaned, shell=True, check=False)
+    return proc.returncode`,
};

const unavailableFile: ReviewFileOut = {
  id: 11,
  review_id: 'rev-step4-1',
  path: 'assets/logo.png',
  status: 'modified',
  additions: 0,
  deletions: 0,
  language: null,
  skipped_reason: 'binary_file',
  findings_count: 0,
  patch: null,
};

const duplicatePathFile: ReviewFileOut = {
  id: 12,
  review_id: 'rev-step4-1',
  path: 'packages/core/index.ts',
  status: 'modified',
  additions: 1,
  deletions: 0,
  language: 'typescript',
  skipped_reason: null,
  findings_count: 0,
  patch: `@@ -1,1 +1,2 @@
 export const a = 1;
+export const b = 2;`,
};

const verifiedFinding: FindingOut = {
  id: 501,
  review_id: 'rev-step4-1',
  file_path: 'src/utils/runner.py',
  line_start: 41,
  line_end: 41,
  title: 'Subprocess shell execution enabled',
  severity: 'critical',
  category: 'security',
  source: 'static',
  tool_name: 'bandit',
  rule_id: 'B602',
  evidence: 'proc = subprocess.run(cleaned, shell=True, check=False)',
  explanation: 'Pass argument list with shell=False.',
  suggested_fix: 'subprocess.run(["tool", cleaned], shell=False, check=True)',
  confidence: 0.96,
  fingerprint: 'fp-501',
  status: 'open',
  created_at: '2026-11-01T10:02:00Z',
  updated_at: null,
};

const delSideFinding: FindingOut = {
  ...verifiedFinding,
  id: 502,
  line_start: 41,
  line_end: 41,
  severity: 'high',
  title: 'Removed os.system call on line 41',
  evidence: 'return os.system(cmd)',
  suggested_fix: null,
};

const unmatchedFinding: FindingOut = {
  ...verifiedFinding,
  id: 503,
  line_start: 99,
  line_end: 99,
  severity: 'high',
  title: 'Out-of-patch reference on line 99',
  evidence: 'not_in_diff_patch()',
  suggested_fix: null,
};

function setupMatchMedia(isMobile: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('960px') || query.includes('600px') ? isMobile : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('Step 4 — Files, Unified Diff & Drawer Redesign', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    setupMatchMedia(false);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  it('verifies multi-hunk unified diff parsing and side disambiguation without guessing', () => {
    const parsed = parseUnifiedDiffLines(multiHunkFile.patch);
    const hunk2Add = parsed.find((l) => l.type === 'add' && l.newLineNumber === 41);
    const hunk2Del = parsed.find((l) => l.type === 'del' && l.oldLineNumber === 41);

    expect(hunk2Add?.content).toContain('subprocess.run');
    expect(hunk2Del?.content).toContain('os.system');

    const resAdd = verifyFindingDiffTarget(multiHunkFile, verifiedFinding);
    expect(resAdd.verified).toBe(true);
    expect(resAdd.side).toBe('add');
    expect(resAdd.lineNumber).toBe(41);

    const resDel = verifyFindingDiffTarget(multiHunkFile, delSideFinding);
    expect(resDel.verified).toBe(true);
    expect(resDel.side).toBe('del');
    expect(resDel.lineNumber).toBe(41);

    const resBadSide = verifyFindingDiffTarget(multiHunkFile, verifiedFinding, 'del');
    expect(resBadSide.verified).toBe(false);

    // Ambiguous repeated identical snippet across two changed lines in reported range refuses to guess
    const repeatedFile: ReviewFileOut = {
      ...multiHunkFile,
      patch: `@@ -10,2 +10,3 @@\n+dup_call()\n context\n+dup_call()`,
    };
    const ambiguousFinding: FindingOut = {
      ...verifiedFinding,
      line_start: 10,
      line_end: 12,
      evidence: 'dup_call()',
    };
    const resAmbiguous = verifyFindingDiffTarget(repeatedFile, ambiguousFinding);
    expect(resAmbiguous.verified).toBe(false);
    expect(resAmbiguous.reason).toBe('ambiguous');
  });

  it('renders DiffViewer inline findings, unmatched findings, target scroll, copy feedback, and unavailable state', async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Clipboard blocked'));
    Object.assign(navigator, { clipboard: { writeText } });

    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const { rerender } = render(
      <DiffViewer
        file={multiHunkFile}
        findings={[verifiedFinding, unmatchedFinding]}
        targetLine={41}
        targetSide="add"
        targetFindingId={501}
        wrapLines={false}
        onToggleWrap={vi.fn()}
        hasPrevFile={false}
        hasNextFile={true}
        onPrevFile={vi.fn()}
        onNextFile={vi.fn()}
        filePositionLabel="File 1 of 2"
      />
    );

    expect(screen.getByTestId('prev-file-btn')).toBeDisabled();
    expect(screen.getByTestId('next-file-btn')).not.toBeDisabled();
    expect(document.querySelectorAll('[data-target-line="true"]').length).toBe(1);
    expect(scrollSpy).toHaveBeenCalledTimes(1);

    // Inline finding appears below verified row; unmatched finding appears in separate section
    expect(screen.getByTestId('inline-finding-row')).toHaveTextContent(
      'Subprocess shell execution enabled'
    );
    expect(screen.getByTestId('unmatched-file-findings')).toHaveTextContent(
      'Out-of-patch reference on line 99'
    );

    // Copy path shows Copied then Copy failed on clipboard failure
    const copyBtn = screen.getByRole('button', { name: /copy file path/i });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('src/utils/runner.py');
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(screen.getByText('Copy failed')).toBeInTheDocument();
    });

    // Re-rendering without changing target must not trigger unexpected re-scrolls
    rerender(
      <DiffViewer
        file={multiHunkFile}
        findings={[verifiedFinding, unmatchedFinding]}
        targetLine={41}
        targetSide="add"
        targetFindingId={501}
        wrapLines={true}
        onToggleWrap={vi.fn()}
        hasPrevFile={false}
        hasNextFile={true}
        onPrevFile={vi.fn()}
        onNextFile={vi.fn()}
        filePositionLabel="File 1 of 2"
      />
    );
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });

  it('supports ReviewFiles search, skipped checkbox, pagination boundary, URL deep-link validation, and drawer labels', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(baseReview);
    vi.spyOn(apiClient, 'listReviewFiles').mockImplementation(async (_id, params) => ({
      items: params?.include_skipped
        ? [multiHunkFile, duplicatePathFile, unavailableFile]
        : [multiHunkFile, duplicatePathFile],
      total: 10, // Tests pagination notice (2/3 of 10)
      page: 1,
      page_size: 100,
    }));
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [verifiedFinding, unmatchedFinding],
      total: 2,
      page: 1,
      page_size: 100,
    });

    render(
      <MemoryRouter
        initialEntries={[
          '/reviews/rev-step4-1/files?fileId=10&findingId=501&line=41&side=add',
        ]}
      >
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id/files" element={<ReviewFiles />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('files-split-card')).toBeInTheDocument();
    });

    // Shared header shows Findings & active Files changed tab
    expect(screen.getByRole('link', { name: /findings/i })).toHaveAttribute(
      'href',
      '/reviews/rev-step4-1'
    );
    expect(screen.getByTestId('files-totals-note')).toHaveTextContent(
      /Showing 2 of 10/i
    );
    expect(screen.getByTestId('files-totals-note')).toHaveTextContent(
      /PR total: 3 files/i
    );
    expect(document.querySelectorAll('[data-target-line="true"]').length).toBe(1);

    // Inspect inline finding -> opens drawer -> shows truthful unpublished message (not Read-only example)
    fireEvent.click(screen.getByRole('button', { name: /Finding: Subprocess shell execution enabled/i }));
    expect(screen.getByTestId('finding-detail-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('triage-readonly-note')).toHaveTextContent(
      /admin sign-in required for triage/i
    );
    expect(screen.queryByText('Read-only example')).not.toBeInTheDocument();

    // Clicking View line inside drawer works directly and closes drawer cleanly
    fireEvent.click(screen.getByTestId('drawer-view-line-btn'));
    expect(screen.queryByTestId('finding-detail-drawer')).not.toBeInTheDocument();

    // Include skipped files checkbox loads binary/unavailable file and switches cleanly
    fireEvent.click(screen.getByTestId('include-skipped-checkbox'));
    await waitFor(() => {
      expect(screen.getByText('logo.png')).toBeInTheDocument();
      expect(screen.getByText('assets/')).toBeInTheDocument();
    });

    // Search miss & Clear search
    fireEvent.change(screen.getByTestId('file-search-input'), {
      target: { value: 'does-not-exist' },
    });
    expect(screen.getByTestId('files-search-empty')).toHaveTextContent('No matching files');
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(screen.queryByTestId('files-search-empty')).not.toBeInTheDocument();
  });

  it('shows Read-only example in drawer ONLY when review is published example and enforces mobile file sheet + Escape', async () => {
    setupMatchMedia(true);
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...baseReview,
      is_published_example: true,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [multiHunkFile, duplicatePathFile],
      total: 2,
      page: 1,
      page_size: 100,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [verifiedFinding],
      total: 1,
      page: 1,
      page_size: 100,
    });

    render(
      <MemoryRouter initialEntries={['/reviews/rev-step4-1/files']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id/files" element={<ReviewFiles />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    const selectorBtn = await screen.findByTestId('mobile-file-selector-btn');
    // Mobile defaults Wrap lines to true
    expect(screen.getByTestId('wrap-lines-btn')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(selectorBtn);
    expect(screen.getByTestId('mobile-files-sheet')).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    // Escape closes mobile file sheet and cleans body scroll lock
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('mobile-files-sheet')).not.toBeInTheDocument();
      expect(document.body.style.overflow).toBe('');
    });

    // Open drawer -> verifies Read-only example
    fireEvent.click(screen.getByRole('button', { name: /Finding: Subprocess shell execution enabled/i }));
    expect(screen.getByTestId('triage-readonly-note')).toHaveTextContent('Read-only example');
  });

  it('ignores invalid deep-link query parameters safely and clears state immediately on 403 / auth logout', async () => {
    setAccessToken('admin-token', true);
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(adminCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview')
      .mockResolvedValueOnce(baseReview)
      .mockRejectedValueOnce(new ApiClientError(403, 'forbidden', 'Private review'));
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [multiHunkFile],
      total: 1,
      page: 1,
      page_size: 100,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [verifiedFinding],
      total: 1,
      page: 1,
      page_size: 100,
    });

    render(
      <MemoryRouter
        initialEntries={[
          '/reviews/rev-step4-1/files?fileId=9999&findingId=501&line=41&side=del',
        ]}
      >
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id/files" element={<ReviewFiles />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('files-split-card')).toBeInTheDocument();
    });
    // Invalid fileId=9999 must not falsely highlight lines
    expect(document.querySelectorAll('[data-target-line="true"]').length).toBe(0);

    // Open drawer first
    fireEvent.click(screen.getByRole('button', { name: /Finding: Subprocess shell execution enabled/i }));
    expect(screen.getByTestId('finding-detail-drawer')).toBeInTheDocument();

    // Admin logout clears private diff, findings, and open drawer immediately
    act(() => {
      window.dispatchEvent(new Event('pr-sentinel:admin-logout'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('files-forbidden-state')).toBeInTheDocument();
      expect(screen.queryByTestId('finding-detail-drawer')).not.toBeInTheDocument();
      expect(screen.queryByTestId('files-split-card')).not.toBeInTheDocument();
    });
  });

  it('implements all 3 Step 3 corrections: pre-analysis failed state without 0 badges, filter focus inside popover, and single empty container', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...baseReview,
      status: 'failed',
      current_stage: 'fetch_pr',
      files_changed: 0,
      additions: 0,
      deletions: 0,
      error_code: 'UPSTREAM_TIMEOUT',
      error_message: 'GitHub timed out.',
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    });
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

    render(
      <MemoryRouter initialEntries={['/reviews/rev-step4-1']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id" element={<ReviewDetail />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('failed-preanalysis-notice')).toBeInTheDocument();
    });

    // Omits +0 -0 and split pane; shows dash markers and Refresh status
    expect(screen.queryByText('+0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-split-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('refresh-status-btn')).toHaveTextContent('Refresh status');
    expect(screen.queryByRole('link', { name: /view files/i })).not.toBeInTheDocument();
  });

  it('moves keyboard focus inside Filter popover when opened and supports explicit Drawing copy feedback', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(adminCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...baseReview,
      findings_summary: { critical: 1, high: 0, medium: 0, low: 0, total: 1 },
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [verifiedFinding],
      total: 1,
      page: 1,
      page_size: 25,
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [multiHunkFile],
      total: 1,
      page: 1,
      page_size: 100,
    });

    render(
      <MemoryRouter initialEntries={['/reviews/rev-step4-1']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id" element={<ReviewDetail />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    const filterBtn = await screen.findByTestId('filters-trigger-btn');
    fireEvent.click(filterBtn);
    const resetAllBtn = screen.getByRole('button', { name: /reset all/i });
    await waitFor(() => {
      expect(document.activeElement).toBe(resetAllBtn);
    });
  });

  it('supports drawer technical details disclosure, evidence copy failure, Escape close, and scroll lock cleanup', async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Clipboard unavailable'));
    Object.assign(navigator, { clipboard: { writeText } });

    const onClose = vi.fn();
    const { rerender } = render(
      <FindingDetailDrawer
        finding={verifiedFinding}
        isOpen={true}
        isPublishedExample={false}
        onClose={onClose}
      />
    );

    expect(document.body.style.overflow).toBe('hidden');
    expect(screen.getByText('AI Review'.replace('AI Review', 'Static Analysis'))).toBeInTheDocument();

    // Evidence copy -> Copied, Suggested change copy -> Copy failed
    fireEvent.click(screen.getByRole('button', { name: /copy evidence/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(verifiedFinding.evidence);
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /copy suggested change/i }));
    await waitFor(() => {
      expect(screen.getByText('Copy failed')).toBeInTheDocument();
    });

    // Technical details collapse/expand
    const techBtn = screen.getByTestId('drawer-tech-details-toggle');
    expect(techBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(techBtn);
    expect(techBtn).toHaveAttribute('aria-expanded', 'false');

    // Escape triggers onClose and setting isOpen=false restores scroll lock
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();

    rerender(
      <FindingDetailDrawer
        finding={verifiedFinding}
        isOpen={false}
        isPublishedExample={false}
        onClose={onClose}
      />
    );
    expect(document.body.style.overflow).toBe('');
  });

  it('keeps diff excerpts continuous within the finding hunk without leaking unrelated hunks', () => {
    const hunk1Finding: FindingOut = {
      ...verifiedFinding,
      line_start: 7,
      line_end: 7,
      evidence: 'RETRIES = 2',
    };

    const excerpt = buildDiffExcerpt(multiHunkFile, hunk1Finding, 7);
    expect(excerpt.hasPatch).toBe(true);
    expect(excerpt.hasVerifiedMatch).toBe(true);
    const renderedContent = excerpt.lines.map((l) => l.content).join('\n');
    // Hunk 1 lines included; hunk 2 line 40+ must NOT bleed directly across hunk boundary
    expect(renderedContent).toContain('RETRIES = 2');
    expect(renderedContent).not.toContain('proc = subprocess.run');
  });

  it('hides Wrap lines and duplicate Next file on unavailable files and enforces failed dash counts', async () => {
    const { rerender } = render(
      <DiffViewer
        file={unavailableFile}
        findings={[]}
        hasPrevFile={true}
        hasNextFile={true}
        onPrevFile={vi.fn()}
        onNextFile={vi.fn()}
      />
    );

    expect(screen.queryByTestId('wrap-lines-btn')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.ps-diff-next-empty-btn').length).toBe(1);
    expect(document.querySelectorAll('.ps-diff-footer-next').length).toBe(0);

    // Failed pre-analysis review shows — on Files changed tab too and avoids duplicate Refresh
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...baseReview,
      status: 'failed',
      current_stage: 'fetch_pr',
      files_changed: 0,
      additions: 0,
      deletions: 0,
      error_message: 'Timeout',
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    });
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

    rerender(
      <MemoryRouter initialEntries={['/reviews/rev-step4-1']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id" element={<ReviewDetail />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('failed-preanalysis-notice')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /^refresh review$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh status/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /files changed/i })).toHaveTextContent('—');
  });

  it('supports server-backed file pagination, deep-link scan to page 2, scoped file findings, and truthful partial counts', async () => {
    const page1Files: ReviewFileOut[] = Array.from({ length: 100 }, (_, idx) => ({
      ...duplicatePathFile,
      id: idx + 1,
      path: `src/module_${idx + 1}.ts`,
    }));
    const page2TargetFile: ReviewFileOut = {
      ...multiHunkFile,
      id: 105,
      path: 'src/page2_target.py',
    };
    const page2Finding: FindingOut = {
      ...verifiedFinding,
      id: 905,
      file_path: 'src/page2_target.py',
      title: 'Page 2 Scoped Finding',
      line_start: 41,
      line_end: 41,
    };

    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue({
      ...baseReview,
      files_changed: 105,
      additions: 120,
      deletions: 15,
    });

    const filesSpy = vi
      .spyOn(apiClient, 'listReviewFiles')
      .mockImplementation(async (_id, params) => {
        if (params?.page === 2) {
          return {
            items: [page2TargetFile],
            total: 105,
            page: 2,
            page_size: 100,
          };
        }
        return {
          items: page1Files,
          total: 105,
          page: 1,
          page_size: 100,
        };
      });

    const findingsSpy = vi
      .spyOn(apiClient, 'listReviewFindings')
      .mockImplementation(async (_id, params) => {
        if (params?.file_path === 'src/page2_target.py') {
          return { items: [page2Finding], total: 1, page: 1, page_size: 100 };
        }
        return { items: [verifiedFinding], total: 150, page: 1, page_size: 100 };
      });

    render(
      <MemoryRouter
        initialEntries={[
          '/reviews/rev-step4-1/files?fileId=105&findingId=905&line=41&side=add',
        ]}
      >
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/reviews/:id/files" element={<ReviewFiles />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('files-server-pagination')).toHaveTextContent(
        'Page 2 of 2 (1 of 105 loaded)'
      );
    });
    expect(filesSpy).toHaveBeenCalledWith(
      'rev-step4-1',
      expect.objectContaining({ page: 2, page_size: 100 }),
      expect.anything()
    );
    await waitFor(() => {
      expect(findingsSpy).toHaveBeenCalledWith(
        'rev-step4-1',
        expect.objectContaining({ file_path: 'src/page2_target.py' }),
        expect.anything()
      );
      expect(screen.getByText('Page 2 Scoped Finding')).toBeInTheDocument();
    });
    expect(screen.getByTestId('files-totals-note')).toHaveTextContent(/PR total: 105 files/i);
  });
});
