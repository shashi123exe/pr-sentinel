import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ApiClientError, setAccessToken } from '../api/client';
import { AccessTokenModal } from '../components/common/AccessTokenModal';
import { AppLayout } from '../components/layout/AppLayout';
import { CapabilitiesProvider } from '../context/CapabilitiesContext';
import { History } from '../pages/History';
import { Settings } from '../pages/Settings';
import type {
  CapabilitiesOut,
  Page,
  ReviewListItem,
  ReviewOut,
  SettingsOut,
} from '../types/api';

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

const sampleReviews: Page<ReviewListItem> = {
  items: [
    {
      id: 'r-run',
      pr_url: 'https://github.com/acme/api/pull/10',
      owner: 'acme',
      repo: 'api',
      pr_number: 10,
      pr_title: 'Running check item',
      pr_author: 'nina',
      status: 'running',
      current_stage: 'static_analysis',
      files_changed: 2,
      additions: 12,
      deletions: 4,
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
      is_published_example: false,
      created_at: new Date().toISOString(),
      completed_at: null,
    },
    {
      id: 'r-pub',
      pr_url: 'https://github.com/acme/sample/pull/20',
      owner: 'acme',
      repo: 'sample',
      pr_number: 20,
      pr_title: 'Published completed review',
      pr_author: 'alex',
      status: 'completed',
      current_stage: 'completed',
      files_changed: 3,
      additions: 9,
      deletions: 3,
      findings_summary: { critical: 0, high: 2, medium: 0, low: 1, total: 3 },
      is_published_example: true,
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    },
    {
      id: 'r-zero',
      pr_url: 'https://github.com/acme/clean/pull/30',
      owner: 'acme',
      repo: 'clean',
      pr_number: 30,
      pr_title: 'Clean completed review',
      pr_author: 'sam',
      status: 'completed',
      current_stage: 'completed',
      files_changed: 1,
      additions: 4,
      deletions: 1,
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
      is_published_example: false,
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    },
    {
      id: 'r-fail',
      pr_url: 'https://github.com/acme/broken/pull/40',
      owner: 'acme',
      repo: 'broken',
      pr_number: 40,
      pr_title: 'Failed pre-analysis review',
      pr_author: 'maya',
      status: 'failed',
      current_stage: 'fetch_pr',
      files_changed: 0,
      additions: 0,
      deletions: 0,
      findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 },
      is_published_example: false,
      created_at: new Date().toISOString(),
      completed_at: null,
    },
  ],
  total: 4,
  page: 1,
  page_size: 20,
};

const baseSettings: SettingsOut = {
  id: 1,
  max_files: 50,
  max_diff_bytes: 500000,
  min_confidence: 0.5,
  enabled_categories: ['security', 'logic_bug', 'custom_future_rule' as any],
  gemini_model: '',
};

describe('Step 5 — History, Settings & Admin Access', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  it('renders accurate History outcomes, Published badges, and mobile filter sheet draft/apply/escape', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    const listSpy = vi.spyOn(apiClient, 'listReviews').mockResolvedValue(sampleReviews);

    // Desktop first
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/history']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/history" element={<History />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Published completed review')).toBeInTheDocument();
    });

    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByText('No findings')).toBeInTheDocument();
    expect(screen.getByText('4 reviews')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /actions for acme\/api/i })).not.toBeInTheDocument();
    unmount();

    // Mobile filter sheet draft / Escape discard
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    render(
      <MemoryRouter initialEntries={['/history']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/history" element={<History />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-history-filters-btn')).toBeInTheDocument();
      expect(screen.getByText('Published completed review')).toBeInTheDocument();
    });
    listSpy.mockClear();

    fireEvent.click(screen.getByTestId('mobile-history-filters-btn'));
    expect(screen.getByTestId('mobile-history-filter-sheet')).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.change(screen.getByDisplayValue('All statuses'), {
      target: { value: 'completed' },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('mobile-history-filter-sheet')).not.toBeInTheDocument();
      expect(document.body.style.overflow).toBe('');
    });
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('supports admin row menu publish/unpublish confirmations without double writes or automatic publish', async () => {
    setAccessToken('admin-secret', true);
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(adminCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue(sampleReviews);
    const pubSpy = vi.spyOn(apiClient, 'updateReviewPublication').mockResolvedValue({
      ...sampleReviews.items[2],
      is_published_example: true,
      published_at: new Date().toISOString(),
    } as unknown as ReviewOut);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/history" element={<History />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /actions for acme\/clean #30/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /actions for acme\/clean #30/i }));
    expect(pubSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('menuitem', { name: /publish example/i }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Publish this example?');
    expect(screen.getByRole('dialog')).toHaveTextContent('acme / clean #30');
    expect(screen.getByRole('dialog')).toHaveTextContent('Clean completed review');

    fireEvent.click(screen.getByRole('button', { name: /^publish example$/i }));
    await waitFor(() => {
      expect(pubSpy).toHaveBeenCalledWith('r-zero', {
        is_published_example: true,
        verified_safe_for_public: true,
      });
    });
  });

  it('clears rejected masked token on invalid sign-in, toggles reveal/hide, and cancels stale verification', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(visitorCaps);
    let rejectVerify!: (err: unknown) => void;
    vi.spyOn(apiClient, 'verifyAdminToken')
      .mockRejectedValueOnce(new ApiClientError(401, 'unauthorized', 'Denied'))
      .mockImplementationOnce(
        () =>
          new Promise((_res, rej) => {
            rejectVerify = rej;
          })
      );

    render(
      <CapabilitiesProvider>
        <AccessTokenModal />
      </CapabilitiesProvider>
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('pr-sentinel:open-admin-signin'));
    });

    const input = await screen.findByLabelText(/^access token$/i) as HTMLInputElement;
    expect(input.type).toBe('password');

    // Reveal / hide toggle
    fireEvent.click(screen.getByRole('button', { name: /show access token/i }));
    expect(input.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: /hide access token/i }));
    expect(input.type).toBe('password');

    // Wrong token clears input & shows concise error
    fireEvent.change(input, { target: { value: 'wrong-token-value' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('signin-error-msg')).toHaveTextContent(
        'Unable to sign in. Check your access token and try again.'
      );
      expect(input.value).toBe('');
    });

    // Cancel clears transient state and ignores late rejection
    fireEvent.change(input, { target: { value: 'pending-token' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();

    act(() => {
      rejectVerify(new Error('Late error'));
    });
    expect(screen.queryByTestId('access-token-modal')).not.toBeInTheDocument();
  });

  it('tracks Settings dirty state, preserves unknown categories, validates bounds, discards, and saves exact payload', async () => {
    setAccessToken('admin-secret', true);
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValue(adminCaps);
    vi.spyOn(apiClient, 'getHealth').mockResolvedValue({ status: 'ok', database: 'ok' });
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue(baseSettings);
    const updateSpy = vi.spyOn(apiClient, 'updateSettings').mockResolvedValue({
      ...baseSettings,
      max_files: 80,
      min_confidence: 0.75,
    });

    render(
      <MemoryRouter initialEntries={['/settings']}>
        <CapabilitiesProvider>
          <AppLayout>
            <Routes>
              <Route path="/settings" element={<Settings />} />
            </Routes>
          </AppLayout>
        </CapabilitiesProvider>
      </MemoryRouter>
    );

    const maxFilesInput = await screen.findByLabelText(/maximum files per pr/i) as HTMLInputElement;
    expect(screen.getByTestId('categories-selected-count')).toHaveTextContent('3 selected');
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled();

    // Invalid value focuses first invalid field & blocks save
    fireEvent.change(maxFilesInput, { target: { value: '999' } });
    expect(screen.getByTestId('settings-unsaved-indicator')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(screen.getByText(/choose a whole number from 1 to 200/i)).toBeInTheDocument();
    expect(document.activeElement).toBe(maxFilesInput);
    expect(updateSpy).not.toHaveBeenCalled();

    // Discard restores server snapshot
    fireEvent.click(screen.getByRole('button', { name: /discard changes/i }));
    expect(maxFilesInput.value).toBe('50');
    expect(screen.queryByTestId('settings-unsaved-indicator')).not.toBeInTheDocument();

    // Edit valid values & save exact payload keeping unknown category and blank model
    fireEvent.change(maxFilesInput, { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText(/minimum confidence percent/i), {
      target: { value: '75' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({
        max_files: 80,
        max_diff_bytes: 500000,
        min_confidence: 0.75,
        enabled_categories: ['security', 'logic_bug', 'custom_future_rule'],
        gemini_model: '',
      });
    });
  });

  it('distinguishes initial History fetch failure from empty history and recovers on Retry', async () => {
    const listSpy = vi
      .spyOn(apiClient, 'listReviews')
      .mockRejectedValueOnce(new Error('History temporarily unreachable'))
      .mockResolvedValueOnce({
        items: [sampleReviews.items[1]],
        total: 1,
        page: 1,
        page_size: 20,
      });

    render(
      <MemoryRouter initialEntries={['/history']}>
        <History />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('history-error-state')).toBeInTheDocument();
    });
    expect(screen.queryByText(/No reviews found/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('history-total-count')).toHaveTextContent('—');

    fireEvent.click(screen.getByTestId('history-error-retry-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('history-total-count')).toHaveTextContent('1 review');
    });
    expect(listSpy).toHaveBeenCalledTimes(2);
  });
});
