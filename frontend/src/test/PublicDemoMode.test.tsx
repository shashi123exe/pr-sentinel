import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCESS_TOKEN_STORAGE_KEY,
  ApiClientError,
  apiClient,
  clearAccessToken,
  getAccessToken,
  setAccessToken,
} from '../api/client';
import App from '../App';
import { CapabilitiesProvider } from '../context/CapabilitiesContext';
import { AppLayout } from '../components/layout/AppLayout';
import { Dashboard } from '../pages/Dashboard';
import { History } from '../pages/History';
import { NewReview } from '../pages/NewReview';
import { ReviewDetail } from '../pages/ReviewDetail';
import { Settings } from '../pages/Settings';
import type { CapabilitiesOut, FindingOut, Page, ReviewListItem, ReviewOut } from '../types/api';

const publicCapabilities: CapabilitiesOut = {
  public_demo_mode: true,
  public_submissions_enabled: true,
  public_submissions_available: true,
  published_examples_count: 1,
  published_examples_available: true,
  ai_review_available: false,
  ai_review_mode: 'static_only',
  allowed_ai_models: ['gemini-3.8-flash', 'gemini-3.6-flash'],
  authenticated_admin: false,
  admin_auth_configured: true,
  limits: {
    max_files: 15,
    max_diff_bytes: 102400,
    global_daily_reviews_limit: 5,
    global_daily_reviews_remaining: 4,
    visitor_daily_reviews_limit: 2,
    visitor_daily_reviews_remaining: 2,
    max_concurrent_reviews: 1,
    active_reviews_count: 0,
    ai_daily_requests_limit: 15,
    ai_daily_requests_remaining: 15,
    next_quota_reset_at: null,
  },
};

const adminCapabilities: CapabilitiesOut = {
  ...publicCapabilities,
  authenticated_admin: true,
};

const exampleReviewItem: ReviewListItem = {
  id: 'pub-example-1',
  pr_url: 'https://github.com/fastapi/fastapi/pull/16387',
  owner: 'fastapi',
  repo: 'fastapi',
  pr_number: 16387,
  pr_title: 'Published Example PR',
  pr_author: 'tiangolo',
  status: 'completed',
  current_stage: 'completed',
  files_changed: 2,
  additions: 48,
  deletions: 3,
  findings_summary: { critical: 0, high: 0, medium: 0, low: 1, total: 1 },
  is_published_example: true,
  submission_scope: 'private',
  analysis_mode: 'static_only',
  created_at: '2026-11-01T10:00:00Z',
  completed_at: '2026-11-01T10:01:00Z',
};

const exampleReviewDetail: ReviewOut = {
  ...exampleReviewItem,
  base_sha: 'aaaaaaa111111111111111111111111111111111',
  head_sha: 'bbbbbbb222222222222222222222222222222222',
  progress_percent: 100,
  error_code: null,
  error_message: null,
  truncated: false,
  llm_model: '',
  llm_tokens_in: 0,
  llm_tokens_out: 0,
  warnings: ['Public AI review is disabled; completed using deterministic static analysis only.'],
  dropped_findings_count: 0,
};

const exampleFinding: FindingOut = {
  id: 1,
  review_id: 'pub-example-1',
  file_path: 'tests/test_app.py',
  line_start: 10,
  line_end: 10,
  title: '[B101] Use of assert detected',
  severity: 'low',
  category: 'security',
  source: 'static',
  tool_name: 'bandit',
  rule_id: 'B101',
  evidence: 'assert response.status_code == 200',
  explanation: 'Pytest assert found.',
  suggested_fix: null,
  confidence: 0.9,
  fingerprint: 'fp-1',
  status: 'open',
  created_at: '2026-11-01T10:01:00Z',
  updated_at: null,
};

describe('Public Demo Mode & Admin Flow', () => {
  beforeEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
  });

  it('fresh visitor lands directly on dashboard without token modal or error banner', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [exampleReviewItem],
      total: 1,
      page: 1,
      page_size: 20,
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Published Example PR')).toBeInTheDocument();
      expect(screen.getByTestId('public-mode-banner')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-admin-signin-btn')).toBeInTheDocument();
    expect(screen.queryByText('Settings')).not.toBeInTheDocument();
  });

  it('clears stale unverified stored token silently and never injects it into visitor requests', async () => {
    setAccessToken('stale-invalid-token', true);
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    const listSpy = vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [exampleReviewItem],
      total: 1,
      page: 1,
      page_size: 20,
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Dashboard />
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('public-mode-banner')).toBeInTheDocument();
    });

    // Stale unverified token was cleared silently without opening modal
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY)).toBeNull();
    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith(expect.any(Object), { includeAuth: false });
  });

  it('disables public submission and shows quota exhaustion banner when exhausted', async () => {
    const exhaustedCaps: CapabilitiesOut = {
      ...publicCapabilities,
      public_submissions_available: false,
      limits: {
        ...publicCapabilities.limits,
        visitor_daily_reviews_remaining: 0,
      },
    };
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(exhaustedCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });

    render(
      <MemoryRouter initialEntries={['/new']}>
        <CapabilitiesProvider>
          <AppLayout>
            <NewReview />
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('new-review-availability')).toBeInTheDocument();
    });

    expect(
      screen.getByText(/Public demo daily review quota is currently exhausted/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /launch sentinel review/i })).toBeDisabled();
  });

  it('hides delete and triage buttons for public visitors and renders analysis mode badge', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockResolvedValue(exampleReviewDetail);
    vi.spyOn(apiClient, 'listReviewFindings').mockResolvedValue({
      items: [exampleFinding],
      total: 1,
      page: 1,
      page_size: 25,
    });

    render(
      <MemoryRouter initialEntries={['/reviews/pub-example-1']}>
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
      expect(screen.getByText('Published Example PR')).toBeInTheDocument();
    });

    expect(screen.getByTestId('analysis-mode-badge')).toHaveTextContent(/static analysis only/i);
    expect(screen.getByTestId('published-example-badge')).toBeInTheDocument();
    expect(screen.queryByLabelText('Delete review')).not.toBeInTheDocument();
    expect(screen.queryByTestId('publish-example-btn')).not.toBeInTheDocument();

    // Open finding drawer -> triage buttons must be hidden for visitors
    const fullDetailsBtn = await screen.findByRole('button', { name: /full details/i });
    fireEvent.click(fullDetailsBtn);
    expect(screen.getByTestId('triage-readonly-note')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dismiss/i })).not.toBeInTheDocument();
  });

  it('handles HTTP 403 private review rejection cleanly without triggering token modal', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getReview').mockRejectedValue(
      new ApiClientError(403, 'forbidden', 'You do not have permission to access this private review.')
    );

    render(
      <MemoryRouter initialEntries={['/reviews/private-hist-1']}>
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
      expect(screen.getByTestId('review-forbidden-state')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
  });

  it('gates Settings page without calling privileged GET /api/settings in visitor mode', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    const getSettingsSpy = vi.spyOn(apiClient, 'getSettings');

    render(
      <MemoryRouter initialEntries={['/settings']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Settings />
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('settings-admin-required')).toBeInTheDocument();
    });
    expect(getSettingsSpy).not.toHaveBeenCalled();
  });

  it('hides delete buttons in History for public visitors and supports deliberate Admin Sign-In and Logout', async () => {
    const capsSpy = vi
      .spyOn(apiClient, 'getCapabilities')
      .mockResolvedValue(publicCapabilities);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    const historyPage: Page<ReviewListItem> = {
      items: [exampleReviewItem],
      total: 1,
      page: 1,
      page_size: 20,
    };
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue(historyPage);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <CapabilitiesProvider>
          <AppLayout>
            <History />
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Published Example PR')).toBeInTheDocument();
    });
    expect(screen.queryByLabelText('Delete review for PR #16387')).not.toBeInTheDocument();

    // Trigger deliberate Admin Sign-In
    fireEvent.click(screen.getByTestId('sidebar-admin-signin-btn'));
    expect(screen.getByTestId('access-token-modal')).toBeInTheDocument();

    // Invalid token is rejected without saving
    vi.spyOn(apiClient, 'verifyAdminToken').mockRejectedValueOnce(
      new ApiClientError(401, 'unauthorized', 'Invalid administrator access token.')
    );
    fireEvent.change(screen.getByLabelText(/^access token$/i), {
      target: { value: 'wrong-admin-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Unable to sign in. Check your access token and try again.')
      ).toBeInTheDocument();
    });
    expect(getAccessToken()).toBeNull();

    // Valid token verifies, updates capabilities to admin, reveals Delete and Settings
    vi.spyOn(apiClient, 'verifyAdminToken').mockResolvedValueOnce({
      authenticated: true,
      role: 'admin',
    });
    capsSpy.mockResolvedValue(adminCapabilities);

    fireEvent.change(screen.getByLabelText(/^access token$/i), {
      target: { value: 'real-admin-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /actions for fastapi\/fastapi #16387/i })).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-logout-btn')).toBeInTheDocument();
    });
    expect(getAccessToken()).toBe('real-admin-token');

    // Logging out returns cleanly to visitor mode without reopening modal
    capsSpy.mockResolvedValue(publicCapabilities);
    fireEvent.click(screen.getByTestId('sidebar-logout-btn'));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /actions for fastapi\/fastapi #16387/i })).not.toBeInTheDocument();
      expect(screen.getByTestId('sidebar-admin-signin-btn')).toBeInTheDocument();
    });
    expect(getAccessToken()).toBeNull();
    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
  });
});
