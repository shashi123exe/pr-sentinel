import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  getConciseRuleExplanation,
  isCodeLikeSuggestion,
  isRedundantExplanation,
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../utils/findingPresentation';
import { ExampleReviewCard } from '../components/workspace/ExampleReviewCard';
import { ReviewWorkspaceHeader } from '../components/review-workspace/ReviewWorkspaceHeader';
import { FindingDetailPane } from '../components/review-workspace/FindingDetailPane';
import type { FindingOut, ReviewListItem, ReviewOut } from '../types/api';

function makeExampleReview(totalFindings = 2): ReviewListItem {
  return {
    id: 'rev-example-synth',
    pr_url: 'https://github.com/acme/demo/pull/7',
    owner: 'acme',
    repo: 'demo',
    pr_number: 7,
    pr_title: 'Refactor invoice rounding helpers',
    pr_author: 'developer',
    status: 'completed',
    current_stage: 'completed',
    files_changed: 2,
    additions: 14,
    deletions: 2,
    findings_summary: {
      critical: 0,
      high: 0,
      medium: 0,
      low: totalFindings,
      total: totalFindings,
    },
    is_published_example: true,
    created_at: '2027-01-02T10:00:00Z',
    completed_at: '2027-01-02T10:00:10Z',
  };
}

function makeFinding(overrides: Partial<FindingOut> = {}): FindingOut {
  return {
    id: 1,
    review_id: 'rev-example-synth',
    file_path: 'src/calc.py',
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
    fingerprint: 'abcdef1234567890',
    status: 'open',
    created_at: '2027-01-02T10:00:10Z',
    updated_at: null,
    ...overrides,
  };
}

describe('Step 7A finding presentation utilities', () => {
  it('strips duplicate leading rule prefix only when exact rule matches', () => {
    expect(stripLeadingRulePrefix('[F401] `math` imported but unused', 'F401')).toBe(
      '`math` imported but unused'
    );
    expect(stripLeadingRulePrefix('[f401]: Unused import', 'F401')).toBe('Unused import');
    // Preserve unrelated bracketed text
    expect(stripLeadingRulePrefix('[SEC] Validate input', 'F401')).toBe(
      '[SEC] Validate input'
    );
    expect(stripLeadingRulePrefix('[F401] Something', '')).toBe('[F401] Something');
  });

  it('renders paired backticks as inline code and handles untrusted / unmatched text safely', () => {
    const { container } = render(
      <div>
        {renderInlineCodeText(
          'Unused `math` and `rounding_note` <script>alert(1)</script> plus `unmatched'
        )}
      </div>
    );
    const codes = container.querySelectorAll('code.ps-inline-code');
    expect(codes).toHaveLength(2);
    expect(codes[0].textContent).toBe('math');
    expect(codes[1].textContent).toBe('rounding_note');
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    expect(container.textContent).toContain('`unmatched');
  });

  it('handles redundant explanations and recognized Ruff rules without inventing unknown ones', () => {
    const f401 = makeFinding();
    expect(isRedundantExplanation(f401.title, f401.explanation, 'F401')).toBe(true);
    expect(getConciseRuleExplanation(f401)).toBe(
      'The imported module or symbol is not used in this file.'
    );

    const f841 = makeFinding({
      rule_id: 'F841',
      title: '[F841] Local variable `tmp` is assigned to but never used',
      explanation: "Ruff detected 'F841': Local variable `tmp` is assigned to but never used",
    });
    expect(getConciseRuleExplanation(f841)).toBe(
      'This local variable is assigned a value that is never read.'
    );

    const unknownRule = makeFinding({
      rule_id: 'X999',
      title: '[X999] Custom warning',
      explanation: "Ruff detected 'X999': Custom warning",
    });
    expect(getConciseRuleExplanation(unknownRule)).toBe('');
  });

  it('distinguishes prose suggestions from code-like suggestions', () => {
    expect(isCodeLikeSuggestion('Remove unused import: `math`')).toBe(false);
    expect(isCodeLikeSuggestion('Consider renaming this variable for clarity.')).toBe(false);
    expect(isCodeLikeSuggestion('@@ -1,2 +1,1 @@\n-import math')).toBe(true);
    expect(isCodeLikeSuggestion('def foo():\n    return 1')).toBe(true);
  });
});

describe('Step 7A UI polish and fallback safety', () => {
  it('shows unavailable fallback (never Zero findings) when details fail or are inconsistent', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <ExampleReviewCard
          review={makeExampleReview(2)}
          files={[]}
          findings={[]}
          isLoadingDetails={false}
          detailsError="Example details are temporarily unavailable."
          onRetryDetails={onRetry}
          onInspectFinding={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByTestId('example-details-unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/No issues detected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Zero findings/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('retry-example-details-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Inconsistent summary (2 findings) with empty findings list & no explicit error
    rerender(
      <MemoryRouter>
        <ExampleReviewCard
          review={makeExampleReview(2)}
          files={[]}
          findings={[]}
          isLoadingDetails={false}
          detailsError={null}
          onInspectFinding={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByTestId('example-details-unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/No issues detected/i)).not.toBeInTheDocument();

    // Genuine zero findings
    rerender(
      <MemoryRouter>
        <ExampleReviewCard
          review={makeExampleReview(0)}
          files={[]}
          findings={[]}
          isLoadingDetails={false}
          detailsError={null}
          onInspectFinding={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByText(/No issues detected/i)).toBeInTheDocument();
  });

  it('renders prose suggestions cleanly without a code pre block in FindingDetailPane', () => {
    const { container } = render(
      <MemoryRouter>
        <FindingDetailPane
          finding={makeFinding()}
          reviewId="rev-example-synth"
          prNumber={7}
          files={[]}
          isLoadingFiles={false}
          onOpenFullDetails={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(container.querySelector('.ps-suggestion-prose')).not.toBeNull();
    expect(container.querySelector('.ps-suggestion-code')).toBeNull();
    // Title should NOT duplicate [F401]
    expect(screen.getByRole('heading', { level: 2 }).textContent).not.toContain('[F401]');
  });

  it('shows author loading placeholder during processing and full accessible Files label', () => {
    const review: ReviewOut = {
      id: 'rev-proc',
      pr_url: 'https://github.com/acme/demo/pull/7',
      owner: 'acme',
      repo: 'demo',
      pr_number: 7,
      pr_title: 'Loading PR',
      pr_author: 'unknown',
      base_sha: '',
      head_sha: '',
      status: 'running',
      current_stage: 'fetch_pr',
      progress_percent: 10,
      error_code: null,
      error_message: null,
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
      created_at: '2027-01-02T10:00:00Z',
      completed_at: null,
    };

    const { rerender } = render(
      <MemoryRouter>
        <ReviewWorkspaceHeader
          review={review}
          activeTab="findings"
          findingsCount={null}
          returnTo="/"
          returnLabel="Workspace"
          isRefreshing={false}
          canPublish={false}
          canDelete={false}
          runDetailsOpen={false}
          onToggleRunDetails={vi.fn()}
          onRefresh={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByLabelText('Loading author')).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <ReviewWorkspaceHeader
          review={{ ...review, status: 'completed', pr_author: 'octocat', files_changed: 2 }}
          activeTab="findings"
          findingsCount={2}
          returnTo="/"
          returnLabel="Workspace"
          isRefreshing={false}
          canPublish={false}
          canDelete={false}
          runDetailsOpen={false}
          onToggleRunDetails={vi.fn()}
          onRefresh={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: /Files changed \(2\)/i })).toBeInTheDocument();
  });
});
