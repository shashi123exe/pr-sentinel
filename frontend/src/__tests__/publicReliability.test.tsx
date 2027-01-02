import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { CapabilitiesContext } from '../context/capabilitiesStore';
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

function makeFailedReview(): ReviewOut {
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
      'GitHub API rate limit exceeded. Resets at 2027-01-02 08:35:14 UTC. Configure a valid GITHUB_TOKEN in your environment to increase rate limits.',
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

  it('sanitizes legacy GITHUB_TOKEN error message for public visitors', async () => {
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
    expect(notice.textContent).toContain('GitHub is temporarily limiting requests');
    expect(notice.textContent).not.toContain('GITHUB_TOKEN');
    expect(notice.textContent).toContain('does not rerun this review');
    expect(screen.getByTestId('refresh-status-btn')).toHaveTextContent('Refresh status');
  });

  it('preserves operator diagnostics for authenticated admins', async () => {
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
  });
});
