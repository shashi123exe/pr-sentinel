import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { apiClient } from './api/client';

describe('PR Sentinel App Smoke Test', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders application navigation and dashboard view', async () => {
    vi.spyOn(apiClient, 'getCapabilities').mockResolvedValueOnce({
      public_demo_mode: false,
      public_submissions_enabled: false,
      public_submissions_available: false,
      published_examples_count: 0,
      published_examples_available: false,
      ai_review_available: true,
      ai_review_mode: 'ai_assisted',
      allowed_ai_models: [],
      authenticated_admin: false,
      admin_auth_configured: true,
      limits: {
        max_files: 50,
        max_diff_bytes: 512000,
        global_daily_reviews_limit: 50,
        global_daily_reviews_remaining: 50,
        visitor_daily_reviews_limit: 50,
        visitor_daily_reviews_remaining: 50,
        max_concurrent_reviews: 2,
        active_reviews_count: 0,
        ai_daily_requests_limit: 100,
        ai_daily_requests_remaining: 100,
        next_quota_reset_at: null,
      },
    });
    vi.spyOn(apiClient, 'getHealth').mockResolvedValueOnce({
      status: 'ok',
      database: 'ok',
    });
    vi.spyOn(apiClient, 'listReviews').mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
    });

    render(<App />);

    expect(screen.getAllByText('PR Sentinel')[0]).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Dashboard Overview')).toBeInTheDocument();
    });
    expect(screen.getByText('Total Reviews')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Backend Online')).toBeInTheDocument();
    });
  });
});
