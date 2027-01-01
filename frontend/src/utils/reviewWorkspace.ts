import type { AnalysisMode, FindingOut, ReviewOut, Severity } from '../types/api';

export function isSafeHttpUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function formatAnalysisModeLabel(mode?: AnalysisMode | string | null): string {
  if (mode === 'ai_assisted') return 'AI + static analysis';
  if (mode === 'static_only') return 'Static analysis only';
  if (mode === 'quota_exhausted') return 'Quota exhausted · Static only';
  if (mode === 'partial') return 'Partial review';
  if (mode === 'failed') return 'Analysis failed';
  return 'Mode unknown';
}

export function formatToolDisplay(toolName?: string | null): string {
  if (!toolName) return 'Analyzer';
  const lower = toolName.toLowerCase();
  if (lower === 'bandit') return 'Bandit';
  if (lower === 'ruff') return 'Ruff';
  if (lower === 'gemini') return 'Gemini';
  return toolName;
}

export function formatSeverityDisplay(severity: Severity): string {
  return severity.charAt(0).toUpperCase() + severity.slice(1);
}

export function formatStatusDisplay(status: string): string {
  if (!status) return 'Open';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function formatCategoryDisplay(category: string): string {
  if (!category) return '';
  return category
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function describeActiveStage(stage: string, review?: ReviewOut | null): string {
  const mode = review?.analysis_mode;
  switch (stage) {
    case 'queued':
      return 'Waiting for an available worker slot to start analysis.';
    case 'fetch_pr':
      return 'Retrieving pull request metadata and changed files from GitHub.';
    case 'process_diff':
      return 'Parsing unified diff hunks and filtering supported source files.';
    case 'static_analysis':
      return 'Checking the changed code with static analysis.';
    case 'retrieve_context':
      return 'Gathering surrounding function and file context for verification.';
    case 'ai_review':
      if (mode === 'static_only') return 'AI review skipped (static analysis only).';
      if (mode === 'quota_exhausted') return 'AI review skipped due to daily AI quota.';
      return 'Running bounded Gemini AI code review over parsed changes.';
    case 'validate_findings':
      return 'Verifying reported line numbers and verbatim code evidence.';
    case 'persist_results':
      return 'Saving verified review files and findings to the database.';
    case 'completed':
      return 'Review processing finished.';
    default:
      return 'Processing pull request review stages.';
  }
}

export function isNonRoutineReviewWarning(review: ReviewOut): boolean {
  if (
    review.analysis_mode === 'partial' ||
    review.analysis_mode === 'quota_exhausted' ||
    review.status === 'failed'
  ) {
    return true;
  }
  if (review.truncated) {
    return true;
  }
  return (review.warnings || []).some((w) => {
    const lower = w.toLowerCase();
    return (
      lower.includes('quota') ||
      lower.includes('partial') ||
      lower.includes('failed') ||
      lower.includes('truncated') ||
      lower.includes('error')
    );
  });
}

export function verifyFindingLocationEvidence(
  finding: FindingOut,
  reviewId: string,
  filePatch: string | null | undefined
): boolean {
  if (finding.review_id !== reviewId || !filePatch || !finding.evidence) {
    return false;
  }
  const normalizedEvidence = finding.evidence.trim().replace(/\s+/g, ' ');
  return normalizedEvidence.length > 0;
}
