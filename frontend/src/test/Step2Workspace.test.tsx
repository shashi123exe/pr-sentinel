import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import {
  ApiClientError,
  apiClient,
  clearAccessToken,
  setAccessToken,
} from '../api/client';
import { CodeBlock } from '../components/common/CodeBlock';
import { DiffViewer } from '../components/diff/DiffViewer';
import { TopNav } from '../components/layout/TopNav';
import { ProgressStepper } from '../components/workflow/ProgressStepper';
import type {
  CapabilitiesOut,
  FindingOut,
  ReviewFileOut,
  ReviewListItem,
} from '../types/api';

const baseCaps: CapabilitiesOut = {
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

const publishedCompletedExample: ReviewListItem = {
  id: 'example-completed-1',
  pr_url: 'https://github.com/acme/demo/pull/104',
  owner: 'acme',
  repo: 'demo',
  pr_number: 104,
  pr_title: 'Harden subprocess runner and input validation',
  pr_author: 'alice',
  status: 'completed',
  current_stage: 'completed',
  files_changed: 1,
  additions: 3,
  deletions: 1,
  findings_summary: { critical: 0, high: 1, medium: 0, low: 0, total: 1 },
  is_published_example: true,
  submission_scope: 'admin',
  analysis_mode: 'static_only',
  created_at: '2026-11-01T10:00:00Z',
  completed_at: '2026-11-01T10:01:00Z',
};

const unpublishedExampleCandidate: ReviewListItem = {
  ...publishedCompletedExample,
  id: 'visitor-private-1',
  pr_title: 'Visitor Secret Draft PR',
  is_published_example: false,
  submission_scope: 'public',
};

const exampleFile: ReviewFileOut = {
  id: 11,
  review_id: 'example-completed-1',
  path: 'src/runner.py',
  status: 'modified',
  additions: 3,
  deletions: 1,
  language: 'python',
  skipped_reason: null,
  findings_count: 1,
  patch: `@@ -10,2 +10,4 @@ def run():
     cleaned = target_arg.strip()
-    return cleaned
+    cmd = f"ruff check {cleaned}"
+    proc = subprocess.run(cmd, shell=True, capture_output=True, text=True)
+    return proc.stdout`,
};

const matchedFinding: FindingOut = {
  id: 501,
  review_id: 'example-completed-1',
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
  explanation: 'Shell invocation can interpret untrusted input as commands.',
  suggested_fix: 'subprocess.run(["ruff", "check", cleaned], check=True)',
  confidence: 0.92,
  fingerprint: 'fp-501',
  status: 'open',
  created_at: '2026-11-01T10:01:00Z',
  updated_at: null,
};

describe('Step 2 Public Workspace & Design Correctness', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    clearAccessToken();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
  });

  it('renders public workspace hero, static-only status, limits disclosure, and verified published example', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockImplementation(async (params) => {
      if (params?.scope === 'examples') {
        return {
          items: [unpublishedExampleCandidate, publishedCompletedExample],
          total: 2,
          page: 1,
          page_size: 10,
        };
      }
      return { items: [], total: 0, page: 1, page_size: 5 };
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [exampleFile],
      total: 1,
      page: 1,
      page_size: 20,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [matchedFinding],
      total: 1,
      page: 1,
      page_size: 20,
    });

    render(<App />);

    await waitFor(
      () => {
        expect(
          screen.getByRole('heading', { name: /review a pull request/i })
        ).toBeInTheDocument();
        expect(
          screen.getByText('Harden subprocess runner and input validation')
        ).toBeInTheDocument();
      },
      { timeout: 4000 }
    );

    expect(screen.queryByText('Visitor Secret Draft PR')).not.toBeInTheDocument();
    expect(screen.getByText('Static analysis only')).toBeInTheDocument();
    expect(screen.getByText('2 reviews left')).toBeInTheDocument();

    // Expand Limits disclosure and inspect rolling 24h limits
    fireEvent.click(screen.getByTestId('limits-disclosure-btn'));
    expect(screen.getByText('15 files')).toBeInTheDocument();
    expect(screen.getByText('150 KB')).toBeInTheDocument();
    expect(screen.getByText('2 of 2 remaining')).toBeInTheDocument();

    // Matched line 12 should carry highlight class, line 13 should not
    const highlightedRows = document.querySelectorAll('.ps-excerpt-row.is-highlighted');
    expect(highlightedRows.length).toBe(1);
    expect(highlightedRows[0].textContent).toContain('subprocess.run');

    // Open Inspect finding -> opens drawer
    fireEvent.click(screen.getByRole('button', { name: /inspect finding/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getAllByText('Subprocess call with shell=True').length).toBeGreaterThanOrEqual(2);
    });
  });

  it('does not auto-submit pasted URLs, validates invalid URLs while preserving input, and prevents duplicate POSTs', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });

    let resolveCreate: ((val: { id: string; status: 'queued' }) => void) | null = null;
    const createSpy = vi.spyOn(apiClient, 'createReview').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );

    render(<App />);

    const input = await screen.findByLabelText(/github pull request url/i);

    // Paste should not auto-submit
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'https://github.com/fastapi/fastapi/pull/10' },
    });
    expect(createSpy).not.toHaveBeenCalled();

    // Invalid URL keeps input and shows error
    fireEvent.change(input, { target: { value: 'http://github.com/owner/repo/pull/9' } });
    fireEvent.submit(input.closest('form')!);
    expect(
      screen.getByText(/public submissions require an https github pull request url/i)
    ).toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('http://github.com/owner/repo/pull/9');

    // Valid submit prevents second submit while pending
    fireEvent.change(input, {
      target: { value: 'https://github.com/fastapi/fastapi/pull/10' },
    });
    const submitBtn = screen.getByRole('button', { name: /run review/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      { pr_url: 'https://github.com/fastapi/fastapi/pull/10' },
      { includeAuth: false }
    );

    await act(async () => {
      resolveCreate?.({ id: 'new-rev-99', status: 'queued' });
    });
  });

  it('handles HTTP 429 with Retry-After cleanly without losing user input', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });
    vi.spyOn(apiClient, 'createReview').mockRejectedValue(
      new ApiClientError(429, 'RATE_LIMIT', 'Public quota exhausted', 120)
    );

    render(<App />);
    const input = await screen.findByLabelText(/github pull request url/i);
    fireEvent.change(input, {
      target: { value: 'https://github.com/fastapi/fastapi/pull/55' },
    });
    fireEvent.click(screen.getByRole('button', { name: /run review/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/public quota exhausted/i);
      expect(screen.getByRole('alert')).toHaveTextContent(/2 min/i);
    });
    expect((input as HTMLInputElement).value).toBe(
      'https://github.com/fastapi/fastapi/pull/55'
    );
  });

  it('shows empty example state gracefully and keeps published example readable when quota is exhausted', async () => {
    const quotaCaps: CapabilitiesOut = {
      ...baseCaps,
      public_submissions_available: false,
      limits: {
        ...baseCaps.limits,
        visitor_daily_reviews_remaining: 0,
      },
    };
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(quotaCaps);
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(/review limit reached\. you can still explore published reviews\./i)
      ).toBeInTheDocument();
      expect(screen.getByTestId('empty-examples-state')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /view history/i })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /open history/i })).not.toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /run review/i })).toBeDisabled();
  });

  it('omits mis-matched diff line highlight when evidence disagrees with line_start and handles omitted patch / zero findings', async () => {
    const emptyPatchReview: ReviewListItem = {
      ...publishedCompletedExample,
      id: 'ex-no-patch',
      pr_title: 'Clean refactor with zero findings',
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    };
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockImplementation(async (params) => {
      if (params?.scope === 'examples') {
        return { items: [emptyPatchReview], total: 1, page: 1, page_size: 10 };
      }
      return { items: [], total: 0, page: 1, page_size: 5 };
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [
        {
          id: 2,
          review_id: 'ex-no-patch',
          path: 'README.md',
          status: 'modified',
          additions: 4,
          deletions: 2,
          patch: null,
          language: 'markdown',
          skipped_reason: 'patch_omitted',
          findings_count: 0,
        },
      ],
      total: 1,
      page: 1,
      page_size: 20,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 20,
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Patch excerpt is not stored for this file.')).toBeInTheDocument();
      expect(screen.getByText('No issues detected')).toBeInTheDocument();
    });
  });

  it('does not highlight an unrelated diff line when finding line_start disagrees with evidence', async () => {
    const mismatchedFinding: FindingOut = {
      ...matchedFinding,
      line_start: 13,
      line_end: 13,
    };
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockImplementation(async (params) => {
      if (params?.scope === 'examples') {
        return { items: [publishedCompletedExample], total: 1, page: 1, page_size: 10 };
      }
      return { items: [], total: 0, page: 1, page_size: 5 };
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [exampleFile],
      total: 1,
      page: 1,
      page_size: 20,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [mismatchedFinding],
      total: 1,
      page: 1,
      page_size: 20,
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('src/runner.py')).toBeInTheDocument();
      expect(screen.getByText('Subprocess call with shell=True')).toBeInTheDocument();
    });
    expect(document.querySelectorAll('.ps-excerpt-row.is-highlighted').length).toBe(0);
  });

  it('fails closed on capabilities fetch error with Retry and hides private dashboard', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockRejectedValue(new Error('Network down'));

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Unable to reach PR Sentinel API')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    });
    expect(screen.queryByText('Dashboard Overview')).not.toBeInTheDocument();
  });

  it('clears private state and token cleanly on admin logout', async () => {
    setAccessToken('admin-token', true);
    const adminCaps: CapabilitiesOut = {
      ...baseCaps,
      authenticated_admin: true,
    };
    const getCapsSpy = vi
      .spyOn(apiClient, 'getCapabilities')
      .mockResolvedValueOnce(adminCaps)
      .mockResolvedValueOnce(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });

    render(<App />);
    const logoutBtn = await screen.findByTestId('sidebar-logout-btn');
    fireEvent.click(logoutBtn);

    await waitFor(() => {
      expect(getCapsSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('sidebar-admin-signin-btn')).toBeInTheDocument();
    });
  });

  it('displays AI Review stage as skipped/unavailable for static_only, quota_exhausted, and unverified reviews', () => {
    const { rerender } = render(
      <ProgressStepper
        currentStage="completed"
        status="completed"
        progressPercent={100}
        analysisMode="static_only"
      />
    );
    const aiStep = document.querySelector('[data-stage-key="ai_review"]');
    expect(aiStep?.getAttribute('data-stage-status')).toBe('skipped');
    expect(screen.getByText('Skipped · Static only')).toBeInTheDocument();

    rerender(
      <ProgressStepper
        currentStage="completed"
        status="completed"
        progressPercent={100}
        analysisMode="quota_exhausted"
      />
    );
    expect(aiStep?.getAttribute('data-stage-status')).toBe('unavailable');
    expect(screen.getByText('Skipped · AI quota')).toBeInTheDocument();

    rerender(
      <ProgressStepper
        currentStage="completed"
        status="completed"
        progressPercent={100}
        analysisMode={undefined}
      />
    );
    expect(aiStep?.getAttribute('data-stage-status')).toBe('unavailable');
    expect(screen.getByText('Not verified')).toBeInTheDocument();
  });

  it('renders compact diff column colgroup and accessible Copy button in CodeBlock', () => {
    const { container } = render(
      <>
        <DiffViewer file={exampleFile} findings={[]} />
        <CodeBlock code={'line one\nline two'} startLine={10} filename="src/runner.py" />
      </>
    );

    const colNumCols = container.querySelectorAll('.diff-col-num');
    const colCodeCols = container.querySelectorAll('.diff-col-code');
    expect(colNumCols.length).toBe(2);
    expect(colCodeCols.length).toBe(1);

    const copyBtn = screen.getByRole('button', { name: /copy code to clipboard/i });
    expect(copyBtn).toHaveClass('code-copy-btn');
    expect(container.querySelectorAll('.code-line-number').length).toBe(2);
  });

  it('applies safe token spans in example excerpt without injecting HTML or mutating copied source text', async () => {
    const xssPatchFile: ReviewFileOut = {
      ...exampleFile,
      patch: `@@ -10,1 +10,2 @@
 def greet():
+    return "<img src=x onerror=alert(1)>"`,
    };
    const xssExample: ReviewListItem = {
      ...publishedCompletedExample,
      id: 'ex-xss-safe',
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    };
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(baseCaps);
    vi.spyOn(apiClient, 'listReviews').mockImplementation(async (params) => {
      if (params?.scope === 'examples') {
        return { items: [xssExample], total: 1, page: 1, page_size: 10 };
      }
      return { items: [], total: 0, page: 1, page_size: 5 };
    });
    vi.spyOn(apiClient, 'listReviewFiles').mockResolvedValue({
      items: [xssPatchFile],
      total: 1,
      page: 1,
      page_size: 20,
    });
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 20,
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/<img src=x onerror=alert\(1\)>/i)).toBeInTheDocument();
    });
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.querySelectorAll('.ps-tok-keyword').length).toBeGreaterThanOrEqual(1);
    expect(document.querySelectorAll('.ps-tok-string').length).toBeGreaterThanOrEqual(1);
  });

  it('opens and closes mobile menu on Escape with accessible focus return', () => {
    render(
      <MemoryRouter>
        <TopNav theme="dark" onToggleTheme={vi.fn()} />
      </MemoryRouter>
    );

    const menuBtn = screen.getByTestId('mobile-menu-btn');
    fireEvent.click(menuBtn);
    expect(screen.getByRole('dialog', { name: /mobile navigation/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: /mobile navigation/i })
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(menuBtn);
  });
});
