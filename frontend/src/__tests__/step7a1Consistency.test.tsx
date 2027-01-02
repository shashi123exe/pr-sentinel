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


// ==============================================================================
// Step 7B: Concurrent Error Handling (Deferred Promises) & Impossible Counts
// ==============================================================================

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Step 7B impossible finding counts', () => {
  it('rejects items.length > total and keeps pagination & zero safeguards', () => {
    const files = { items: [makeFile('src/pricing.py')], total: 1, page: 1, page_size: 20 };
    const f1 = makeFinding({ id: 1 });
    const f2 = makeFinding({ id: 2 });
    const f3 = makeFinding({ id: 3 });

    expect(
      validateExampleDetails(
        makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 1, total: 1 } }),
        files,
        { items: [f1, f2], total: 1, page: 1, page_size: 20 }
      ).status
    ).toBe('inconsistent');

    expect(
      validateExampleDetails(
        makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 2, total: 2 } }),
        files,
        { items: [f1, f2, f3], total: 2, page: 1, page_size: 20 }
      ).status
    ).toBe('inconsistent');

    expect(
      validateExampleDetails(
        makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 12, total: 12 } }),
        files,
        { items: [f1], total: 12, page: 1, page_size: 20 }
      ).status
    ).toBe('ready');

    expect(
      validateExampleDetails(
        makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 2, total: 2 } }),
        files,
        { items: [f1, f2], total: 2, page: 1, page_size: 20 }
      ).status
    ).toBe('ready');

    expect(
      validateExampleDetails(
        makeReview({ findings_summary: { critical: 0, high: 0, medium: 0, low: 0, total: 0 } }),
        files,
        { items: [], total: 0, page: 1, page_size: 20 }
      ).status
    ).toBe('zero_findings');
  });
});

describe('Step 7B concurrent detail rejection order', () => {
  it.each([
    ['files 500 first, findings 403 second', 'files', 500, 'findings', 403],
    ['findings 500 first, files 403 second', 'findings', 500, 'files', 403],
    ['files 403 first, findings 500 second', 'files', 403, 'findings', 500],
    ['findings 403 first, files 500 second', 'findings', 403, 'files', 500],
    ['files 500 first, findings 401 second', 'files', 500, 'findings', 401],
    ['findings 500 first, files 404 second', 'findings', 500, 'files', 404],
  ] as const)(
    'clears stale cached details when %s',
    async (_label, firstKey, firstStatus, secondKey, secondStatus) => {
      const createSpy = vi.spyOn(apiClient, 'createReview');
      vi.spyOn(apiClient, 'listReviews').mockResolvedValue({
        items: [makeReview()],
        total: 1,
        page: 1,
        page_size: 10,
      });

      const dFiles = createDeferred<{ items: ReviewFileOut[]; total: number; page: number; page_size: number }>();
      const dFindings = createDeferred<{ items: FindingOut[]; total: number; page: number; page_size: number }>();

      const filesSpy = vi
        .spyOn(apiClient, 'listReviewFiles')
        .mockResolvedValueOnce({
          items: [makeFile('src/pricing.py')],
          total: 1,
          page: 1,
          page_size: 20,
        })
        .mockImplementationOnce(() => dFiles.promise)
        .mockResolvedValueOnce({
          items: [makeFile('src/pricing.py')],
          total: 1,
          page: 1,
          page_size: 20,
        });

      const findingsSpy = vi
        .spyOn(apiClient, 'listReviewFindings')
        .mockResolvedValueOnce({
          items: [makeFinding()],
          total: 1,
          page: 1,
          page_size: 20,
        })
        .mockImplementationOnce(() => dFindings.promise)
        .mockResolvedValueOnce({
          items: [makeFinding()],
          total: 1,
          page: 1,
          page_size: 20,
        });

      render(
        <MemoryRouter>
          <PublicWorkspace />
        </MemoryRouter>
      );

      // Initial valid load
      expect(await screen.findByText(/imported but unused/i)).toBeInTheDocument();

      // Trigger refresh where both endpoints reject in controlled order
      fireEvent(window, new Event('pr-sentinel:token-updated'));
      await waitFor(() => {
        expect(filesSpy).toHaveBeenCalledTimes(2);
        expect(findingsSpy).toHaveBeenCalledTimes(2);
      });

      const rejectFirst = firstKey === 'files' ? dFiles.reject : dFindings.reject;
      const rejectSecond = secondKey === 'files' ? dFiles.reject : dFindings.reject;

      rejectFirst(new ApiClientError(firstStatus, 'err1', `HTTP ${firstStatus}`));
      await Promise.resolve();
      rejectSecond(new ApiClientError(secondStatus, 'err2', `HTTP ${secondStatus}`));

      // Stale cached findings AND file excerpt must be cleared completely
      expect(await screen.findByTestId('example-details-unavailable')).toBeInTheDocument();
      expect(screen.queryByText(/imported but unused/i)).not.toBeInTheDocument();
      expect(screen.queryByText('src/pricing.py')).not.toBeInTheDocument();

      // Retry restores normal rendering without submitting any review
      fireEvent.click(screen.getByTestId('retry-example-details-btn'));
      expect(await screen.findByText(/imported but unused/i)).toBeInTheDocument();
      expect(createSpy).not.toHaveBeenCalled();
    }
  );
});
