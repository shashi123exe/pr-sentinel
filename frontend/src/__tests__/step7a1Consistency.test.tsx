import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateExampleDetails } from '../utils/exampleValidation';
import { isCodeLikeSuggestion } from '../utils/findingPresentation';
import { ExampleReviewCard } from '../components/workspace/ExampleReviewCard';
import { FindingDetailDrawer } from '../components/findings/FindingDetailDrawer';
import { PublicWorkspace } from '../pages/PublicWorkspace';
import { apiClient, ApiClientError } from '../api/client';
import type { FindingOut, ReviewFileOut, ReviewListItem } from '../types/api';

function makeReview(overrides: Partial<ReviewListItem> = {}): ReviewListItem {
  return {
    id: 'rev-7a1-ex',
    pr_url: 'https://github.com/acme/demo/pull/1',
    owner: 'acme',
    repo: 'demo',
    pr_number: 1,
    pr_title: 'Pricing summary updates',
    pr_author: 'developer',
    status: 'completed',
    current_stage: 'completed',
    files_changed: 2,
    additions: 10,
    deletions: 1,
    findings_summary: { critical: 0, high: 0, medium: 0, low: 1, total: 1 },
    is_published_example: true,
    created_at: '2027-01-02T10:00:00Z',
    completed_at: '2027-01-02T10:00:10Z',
    ...overrides,
  };
}

function makeFinding(overrides: Partial<FindingOut> = {}): FindingOut {
  return {
    id: 1,
    review_id: 'rev-7a1-ex',
    file_path: 'src/pricing.py',
    line_start: 3,
    line_end: 3,
    title: '[F401] `math` imported but unused',
    severity: 'low',
    category: 'code_quality',
    source: 'static',
    tool_name: 'ruff',
    rule_id: 'F401',
    evidence: 'import math',
    explanation: "Ruff detected 'F401': `math` imported but unused",
    suggested_fix: 'Remove unused import: `math`',
    confidence: 1.0,
    fingerprint: 'fp-1234567890abcdef',
    status: 'open',
    created_at: '2027-01-02T10:00:10Z',
    updated_at: null,
    ...overrides,
  };
}

function makeFile(path: string, patch = '@@ -1,1 +1,2 @@\n+x = 1\n'): ReviewFileOut {
  return {
    id: 1,
    review_id: 'rev-7a1-ex',
    path,
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch,
    language: 'python',
    skipped_reason: null,
    findings_count: 0,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Step 7A.1 example validation matrix', () => {
  it('catches Case A, Case B, and Case C inconsistencies', () => {
    const emptyFiles = { items: [], total: 0, page: 1, page_size: 20 };

    // Case A: summary.total=0, findingsPage.total=2, items=[]
    const resA = validateExampleDetails(
      makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 } }),
      emptyFiles,
      { items: [], total: 2, page: 1, page_size: 20 }
    );
    expect(resA.status).toBe('inconsistent');

    // Case B: summary missing, findingsPage.total=2, items missing
    const revMissingSummary = makeReview();
    // @ts-expect-error testing malformed payload
    delete revMissingSummary.findings_summary;
    const resB = validateExampleDetails(revMissingSummary, emptyFiles, {
      total: 2,
      page: 1,
      page_size: 20,
    });
    expect(resB.status).toBe('inconsistent');

    // Case C: summary.total=0, findingsPage.total=1, items=[finding]
    const resC = validateExampleDetails(
      makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 } }),
      emptyFiles,
      { items: [makeFinding()], total: 1, page: 1, page_size: 20 }
    );
    expect(resC.status).toBe('inconsistent');
  });

  it('accepts valid paginated first page and genuine zero findings', () => {
    const paginated = validateExampleDetails(
      makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 12, total: 12 } }),
      { items: [makeFile('src/pricing.py')], total: 1, page: 1, page_size: 20 },
      { items: [makeFinding()], total: 12, page: 1, page_size: 20 }
    );
    expect(paginated.status).toBe('ready');

    const zero = validateExampleDetails(
      makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 } }),
      { items: [makeFile('src/pricing.py')], total: 1, page: 1, page_size: 20 },
      { items: [], total: 0, page: 1, page_size: 20 }
    );
    expect(zero.status).toBe('zero_findings');
  });
});

describe('Step 7A.1 presentation, refresh recovery, and pairing', () => {
  it('classifies code snippets accurately and rejects English bullet lists', () => {
    expect(isCodeLikeSuggestion('value = 42\nprint(value)')).toBe(true);
    expect(
      isCodeLikeSuggestion('- Remove unused import\n- Check null handling before use')
    ).toBe(false);
    expect(isCodeLikeSuggestion('Remove unused import: `math`')).toBe(false);
  });

  it('never pairs a finding with an unrelated file diff', () => {
    render(
      <MemoryRouter>
        <ExampleReviewCard
          review={makeReview()}
          files={[makeFile('tests/unrelated.py')]}
          findings={[makeFinding({ file_path: 'src/missing.py' })]}
          isLoadingDetails={false}
          onInspectFinding={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.queryByText('tests/unrelated.py')).not.toBeInTheDocument();
  });

  it('retains original title and diagnostic in FindingDetailDrawer technical details', () => {
    render(
      <MemoryRouter>
        <FindingDetailDrawer finding={makeFinding()} isOpen={true} onClose={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByText('Original title')).toBeInTheDocument();
    expect(screen.getByText('Original diagnostic')).toBeInTheDocument();
  });

  it('keeps stale banner + Retry on transient refresh failure and clears on 403', async () => {
    const createSpy = vi.spyOn(apiClient, 'createReview');
    vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
      items: [makeReview()],
      total: 1,
      page: 1,
      page_size: 10,
    });
    const filesSpy = vi
      .spyOn(apiClient, 'listReviewFiles')
      .mockResolvedValueOnce({
        items: [makeFile('src/pricing.py')],
        total: 1,
        page: 1,
        page_size: 20,
      })
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({
        items: [makeFile('src/pricing.py')],
        total: 1,
        page: 1,
        page_size: 20,
      })
      .mockRejectedValueOnce(new ApiClientError(403, 'forbidden', 'Forbidden'));

    const findingsSpy = vi
      .spyOn(apiClient, 'listReviewFindings')
      .mockResolvedValueOnce({
        items: [makeFinding()],
        total: 1,
        page: 1,
        page_size: 20,
      })
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({
        items: [makeFinding()],
        total: 1,
        page: 1,
        page_size: 20,
      })
      .mockRejectedValueOnce(new ApiClientError(403, 'forbidden', 'Forbidden'));

    render(
      <MemoryRouter>
        <PublicWorkspace />
      </MemoryRouter>
    );

    // 1. Initial load succeeds
    expect(await screen.findByText(/imported but unused/i)).toBeInTheDocument();

    // 2. Refresh via auth event triggers transient failure -> shows stale banner + Retry
    fireEvent(window, new Event('pr-sentinel:token-updated'));
    expect(await screen.findByTestId('example-stale-refresh-note')).toBeInTheDocument();
    expect(screen.getByText(/Showing previously loaded results/i)).toBeInTheDocument();

    // 3. Retry recovers cleanly with ZERO POSTs
    fireEvent.click(screen.getByTestId('retry-example-details-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('example-stale-refresh-note')).not.toBeInTheDocument();
    });
    expect(createSpy).not.toHaveBeenCalled();

    // 4. 403 clears stale data immediately
    fireEvent(window, new Event('pr-sentinel:token-updated'));
    expect(await screen.findByTestId('example-details-unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/imported but unused/i)).not.toBeInTheDocument();
    expect(filesSpy).toHaveBeenCalledTimes(4);
    expect(findingsSpy).toHaveBeenCalledTimes(4);
  });
});
