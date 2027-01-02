import type { FindingOut, Page, ReviewFileOut, ReviewListItem } from '../types/api';

export type ExampleDetailsValidation =
  | {
      status: 'ready' | 'zero_findings';
      files: ReviewFileOut[];
      findings: FindingOut[];
      verifiedTotal: number;
    }
  | {
      status: 'inconsistent';
      reason: string;
    };

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Validate example review summary and detail responses before presenting them.
 * Never coerces missing or malformed arrays/totals to zero.
 * Respects pagination (does not require items.length === total).
 */
export function validateExampleDetails(
  review: ReviewListItem,
  filesPage: Partial<Page<ReviewFileOut>> | null | undefined,
  findingsPage: Partial<Page<FindingOut>> | null | undefined
): ExampleDetailsValidation {
  if (!findingsPage || !Array.isArray(findingsPage.items)) {
    return {
      status: 'inconsistent',
      reason: 'Example findings response was missing or malformed.',
    };
  }

  if (!filesPage || !Array.isArray(filesPage.items)) {
    return {
      status: 'inconsistent',
      reason: 'Example files response was missing or malformed.',
    };
  }

  const summaryTotal = review.findings_summary?.total;
  const pageTotal = findingsPage.total;

  if (!isNonNegativeInt(summaryTotal) || !isNonNegativeInt(pageTotal)) {
    return {
      status: 'inconsistent',
      reason: 'Example findings totals were missing or invalid.',
    };
  }

  if (summaryTotal !== pageTotal) {
    return {
      status: 'inconsistent',
      reason: 'Example findings summary did not match loaded results.',
    };
  }

  if (pageTotal > 0 && findingsPage.items.length === 0) {
    return {
      status: 'inconsistent',
      reason: 'Example findings could not be loaded cleanly.',
    };
  }

  if (pageTotal === 0 && findingsPage.items.length > 0) {
    return {
      status: 'inconsistent',
      reason: 'Example findings response conflicted with its reported total.',
    };
  }

  if (findingsPage.items.length > pageTotal) {
    return {
      status: 'inconsistent',
      reason: 'Example findings response contained more items than its reported total.',
    };
  }

  if (pageTotal === 0) {
    return {
      status: 'zero_findings',
      files: filesPage.items,
      findings: [],
      verifiedTotal: 0,
    };
  }

  return {
    status: 'ready',
    files: filesPage.items,
    findings: findingsPage.items,
    verifiedTotal: pageTotal,
  };
}
