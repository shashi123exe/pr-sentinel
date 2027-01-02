import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilitiesProvider } from '../context/CapabilitiesContext';
import { CapabilitiesContext, useCapabilities } from '../context/capabilitiesStore';
import type { CapabilitiesOut, ReviewOut } from '../types/api';
import { PublicWorkspace } from '../pages/PublicWorkspace';
import { ReviewDetail } from '../pages/ReviewDetail';
import { apiClient } from '../api/client';

function makeCapabilities(overrides: Partial<CapabilitiesOut> = {}): CapabilitiesOut {
  return {
    public_demo_mode: true,
    public_submissions_enabled: true,
    public_submissions_available: true,
    published_examples_count: 0,
    published_examples_available: false,
    ai_review_available: false,
    ai_review_mode: 'static_only',
    allowed_ai_models: [],
    authenticated_admin: false,
    admin_auth_configured: true,
    public_github_rate_limited: false,
    public_github_retry_after_seconds: null,
    public_github_reset_at: null,
    limits: {
      max_files: 15,
      max_diff_bytes: 100000,
      global_daily_reviews_limit: 5,
      global_daily_reviews_remaining: 4,
      visitor_daily_reviews_limit: 2,
      visitor_daily_reviews_remaining: 1,
      max_concurrent_reviews: 1,
      active_reviews_count: 0,
      ai_daily_requests_limit: 15,
      ai_daily_requests_remaining: 15,
      next_quota_reset_at: null,
    },
    ...overrides,
  };
}

function makeFailedReview(overrides: Partial<ReviewOut> = {}): ReviewOut {
  return {
    id: 'rev-rate-limited',
    pr_url: 'https://github.com/shashi123exe/pr-sentinel-demo/pull/1',
    owner: 'shashi123exe',
    repo: 'pr-sentinel-demo',
    pr_number: 1,
    pr_title: 'Sample PR',
    pr_author: 'shashi123exe',
    base_sha: '',
    head_sha: '',
    status: 'failed',
    current_stage: 'fetch_pr',
    progress_percent: 10,
    error_code: 'github_rate_limited',
    error_message:
      'GitHub API rate limit exceeded. Resets at 2020-01-01 00:00:00 UTC. Configure a valid GITHUB_TOKEN in your environment to increase rate limits.',
    files_changed: 0,
    additions: 0,
    deletions: 0,
    truncated: false,
    llm_model: '',
    llm_tokens_in: 0,
    llm_tokens_out: 0,
    warnings: [],
    findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
    dropped_findings_count: 0,
    created_at: '2027-01-02T07:50:00Z',
    completed_at: '2027-01-02T07:50:02Z',
    ...overrides,
  };
}

function renderWithCapabilities(
  ui: React.ReactElement,
  capabilities: CapabilitiesOut,
  isAdmin = false,
  initialEntry = '/'
) {
  return render(
    <CapabilitiesContext.Provider
      value={{
        hasProvider: true,
        capabilities,
        isLoadingCapabilities: false,
        isPublicDemoMode: capabilities.public_demo_mode,
        isAdmin,
        refreshCapabilities: vi.fn().mockResolvedValue(capabilities),
      }}
    >
      <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
    </CapabilitiesContext.Provider>
  );
}

const CooldownProbe: React.FC = () => {
  const { capabilities } = useCapabilities();
  return (
    <div data-testid="probe">
      {capabilities?.public_github_rate_limited ? 'COOLDOWN' : 'READY'}
    </div>
  );
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Public GitHub reliability UI', () => {
  it('shows cooldown notice and avoids contradictory empty-state copy', async () => {
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });

    const resetIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    renderWithCapabilities(
      <PublicWorkspace />,
      makeCapabilities({
        public_submissions_available: false,
        public_github_rate_limited: true,
        public_github_retry_after_seconds: 600,
        public_github_reset_at: resetIso,
      })
    );

    expect(await screen.findByText('GitHub rate limit active')).toBeInTheDocument();
    expect(
      screen.getByText(/GitHub is temporarily limiting requests\. Please try again after/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Submit a public GitHub pull request above/i)
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('GITHUB_TOKEN');
  });

  it('automatically recovers from cooldown after deadline using fake timers', async () => {
    vi.useFakeTimers();
    const start = new Date('2027-01-02T10:00:00Z');
    vi.setSystemTime(start);

    const resetIso = new Date(start.getTime() + 10_000).toISOString();
    const getCapsSpy = vi
      .spyOn(apiClient, 'getCapabilities')
      .mockResolvedValueOnce(
        makeCapabilities({
          public_submissions_available: false,
          public_github_rate_limited: true,
          public_github_retry_after_seconds: 10,
          public_github_reset_at: resetIso,
        })
      )
      .mockResolvedValueOnce(
        makeCapabilities({
          public_submissions_available: true,
          public_github_rate_limited: false,
          public_github_retry_after_seconds: null,
          public_github_reset_at: null,
        })
      );

    render(
      <CapabilitiesProvider>
        <CooldownProbe />
      </CapabilitiesProvider>
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('COOLDOWN');
    expect(getCapsSpy).toHaveBeenCalledTimes(1);

    // Advance just past the 10s deadline + 250ms buffer
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(getCapsSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('probe')).toHaveTextContent('READY');
  });

  it('sanitizes legacy errors, hides raw codes, and avoids past retry times for visitors', async () => {
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(makeFailedReview());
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

    renderWithCapabilities(
      <Routes>
        <Route path="/reviews/:id" element={<ReviewDetail />} />
      </Routes>,
      makeCapabilities(),
      false,
      '/reviews/rev-rate-limited'
    );

    const notice = await screen.findByTestId('failed-preanalysis-notice');
    expect(notice.textContent).toContain(
      'GitHub is temporarily limiting requests. Please try again later.'
    );
    expect(notice.textContent).not.toContain('GITHUB_TOKEN');
    expect(notice.textContent).not.toContain('github_rate_limited');
    expect(notice.textContent).toContain('does not rerun this review');
    expect(screen.getByTestId('refresh-status-btn')).toHaveTextContent('Refresh status');
    expect(screen.getByTestId('submit-another-review-link')).toHaveAttribute('href', '/');
  });

  it('preserves operator diagnostics and error codes for authenticated admins', async () => {
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(makeFailedReview());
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

    renderWithCapabilities(
      <Routes>
        <Route path="/reviews/:id" element={<ReviewDetail />} />
      </Routes>,
      makeCapabilities({ authenticated_admin: true }),
      true,
      '/reviews/rev-rate-limited'
    );

    const notice = await screen.findByTestId('failed-preanalysis-notice');
    expect(notice.textContent).toContain('GITHUB_TOKEN');
    expect(notice.textContent).toContain('github_rate_limited');
  });

  it('shows Analysis unavailable for failed recent reviews and preserves 0 findings for completed ones', async () => {
    vi.spyOn(apiClient, 'listReviews').mockImplementation(async (params) => {
      if (params?.scope === 'mine') {
        return {
          items: [
            {
              ...makeFailedReview({ id: 'rev-failed-mine', pr_title: 'Failed PR' }),
              status: 'failed',
              findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
            },
            {
              ...makeFailedReview({ id: 'rev-ok-mine', pr_title: 'Clean Completed PR' }),
              status: 'completed',
              error_code: null,
              error_message: null,
              findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
            },
          ],
          total: 2,
          page: 1,
          page_size: 5,
        };
      }
      return { items: [], total: 0, page: 1, page_size: 10 };
    });

    renderWithCapabilities(<PublicWorkspace />, makeCapabilities());
    expect(await screen.findByText('Analysis unavailable')).toBeInTheDocument();
    expect(screen.getByText('0 findings')).toBeInTheDocument();
  });
});
