import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  FileCode2,
  GitPullRequest,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { FindingOut, ReviewFileOut, ReviewListItem, Severity } from '../../types/api';
import { buildDiffExcerpt, tokenizeCodeLine } from '../../utils/diffExcerpt';
import {
  getConciseRuleExplanation,
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../../utils/findingPresentation';

interface ExampleReviewCardProps {
  review: ReviewListItem;
  files: ReviewFileOut[];
  findings: FindingOut[];
  isLoadingDetails: boolean;
  detailsError?: string | null;
  onRetryDetails?: () => void;
  onInspectFinding: (finding: FindingOut) => void;
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function selectPrimaryFinding(findings: FindingOut[]): FindingOut | null {
  if (!findings || findings.length === 0) return null;
  return [...findings].sort((a, b) => {
    const rankDiff = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
    if (rankDiff !== 0) return rankDiff;
    return (b.confidence || 0) - (a.confidence || 0);
  })[0];
}

function formatSeverityLabel(severity: Severity): string {
  return severity.charAt(0).toUpperCase() + severity.slice(1);
}

function formatToolName(toolName: string): string {
  if (!toolName) return 'Analyzer';
  const lower = toolName.toLowerCase();
  if (lower === 'bandit') return 'Bandit';
  if (lower === 'ruff') return 'Ruff';
  if (lower === 'gemini') return 'Gemini';
  return toolName;
}

export const ExampleReviewCard: React.FC<ExampleReviewCardProps> = ({
  review,
  files,
  findings,
  isLoadingDetails,
  detailsError = null,
  onRetryDetails,
  onInspectFinding,
}) => {
  const primaryFinding = useMemo(() => selectPrimaryFinding(findings), [findings]);
  const summaryRawTotal = review.findings_summary?.total;
  const hasValidSummaryTotal =
    typeof summaryRawTotal === 'number' &&
    Number.isInteger(summaryRawTotal) &&
    summaryRawTotal >= 0;
  const summaryFindingsCount = hasValidSummaryTotal ? summaryRawTotal : null;
  const hasInconsistentZero =
    !isLoadingDetails &&
    !detailsError &&
    ((summaryFindingsCount === null && findings.length === 0) ||
      (summaryFindingsCount !== null &&
        summaryFindingsCount > 0 &&
        findings.length === 0));
  const hasDetailsUnavailable = Boolean(detailsError) || hasInconsistentZero;
  const primaryTitle = primaryFinding
    ? stripLeadingRulePrefix(primaryFinding.title, primaryFinding.rule_id)
    : '';
  const primaryExplanation = primaryFinding
    ? getConciseRuleExplanation(primaryFinding)
    : '';

  const targetFile = useMemo(() => {
    if (!files || files.length === 0) return null;
    if (primaryFinding) {
      // Never pair a finding with an unrelated file's diff
      return files.find((f) => f.path === primaryFinding.file_path) || null;
    }
    return files.find((f) => Boolean(f.patch && f.patch.trim())) || files[0];
  }, [files, primaryFinding]);

  const excerpt = useMemo(
    () => buildDiffExcerpt(targetFile, primaryFinding, 7),
    [targetFile, primaryFinding]
  );

  const filesLabel = review.files_changed === 1 ? '1 file' : `${review.files_changed} files`;
  const findingsLabel = hasDetailsUnavailable && !primaryFinding
    ? '— findings'
    : summaryFindingsCount === null
      ? '— findings'
      : summaryFindingsCount === 1
        ? '1 finding'
        : `${summaryFindingsCount} findings`;

  return (
    <section
      className="ps-example-section"
      aria-labelledby="ps-example-heading"
      data-testid="published-example-section"
    >
      <div className="ps-example-header-row">
        <h2 id="ps-example-heading" className="ps-section-title">
          Example review
        </h2>
        <Link to={`/reviews/${review.id}`} className="ps-open-review-link">
          <span>Open review</span>
          <ArrowRight size={15} className="ps-arrow-accent" aria-hidden="true" />
        </Link>
      </div>

      <article className="ps-example-card">
        <div className="ps-example-card-top">
          <div className="ps-example-identity">
            <div className="ps-example-repo">
              <GitPullRequest size={14} aria-hidden="true" />
              <span>
                {review.owner} / {review.repo} #{review.pr_number}
              </span>
            </div>
            <h3 className="ps-example-title">{review.pr_title}</h3>
          </div>

          <div className="ps-example-stats">
            <span className="ps-completed-pill">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>Completed</span>
            </span>
            <span className="ps-stat-sep" aria-hidden="true">
              |
            </span>
            <span className="ps-stat-item">{filesLabel}</span>
            <span className="ps-stat-sep" aria-hidden="true">
              |
            </span>
            <span className="ps-stat-item">{findingsLabel}</span>
          </div>
        </div>

        <div className="ps-example-body">
          <div className="ps-example-diff-pane">
            <div className="ps-example-file-bar">
              <div className="ps-example-file-path">
                <FileCode2 size={14} aria-hidden="true" />
                <span>{targetFile ? targetFile.path : 'Changed files'}</span>
              </div>
              {targetFile && (
                <div className="ps-example-file-counts">
                  <span className="ps-count-add">+{targetFile.additions}</span>
                  <span className="ps-count-del">-{targetFile.deletions}</span>
                </div>
              )}
            </div>

            {isLoadingDetails ? (
              <div className="ps-example-diff-placeholder">
                <div className="skeleton" style={{ height: '16px', width: '78%' }} />
                <div className="skeleton" style={{ height: '16px', width: '92%' }} />
                <div className="skeleton" style={{ height: '16px', width: '64%' }} />
              </div>
            ) : excerpt.hasPatch ? (
              <div className="ps-excerpt-scroll">
                <table className="ps-excerpt-table" aria-label="Diff excerpt">
                  <colgroup>
                    <col className="ps-excerpt-col-num" />
                    <col className="ps-excerpt-col-num" />
                    <col className="ps-excerpt-col-code" />
                  </colgroup>
                  <tbody>
                    {excerpt.lines.map((line, idx) => (
                      <tr
                        key={idx}
                        className={`ps-excerpt-row is-${line.type} ${
                          line.isHighlighted ? 'is-highlighted' : ''
                        }`}
                      >
                        <td className="ps-excerpt-num">{line.oldLineNumber ?? ''}</td>
                        <td className="ps-excerpt-num">{line.newLineNumber ?? ''}</td>
                        <td className="ps-excerpt-code-cell">
                          <span className="ps-excerpt-sign" aria-hidden="true">
                            {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                          </span>
                          <span className="ps-excerpt-text">
                            {line.content
                              ? tokenizeCodeLine(line.content).map((tok, tokIdx) =>
                                  tok.kind === 'plain' ? (
                                    <React.Fragment key={tokIdx}>{tok.text}</React.Fragment>
                                  ) : (
                                    <span key={tokIdx} className={`ps-tok-${tok.kind}`}>
                                      {tok.text}
                                    </span>
                                  )
                                )
                              : ' '}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="ps-example-diff-empty">
                <p>
                  {targetFile
                    ? 'Patch excerpt is not stored for this file.'
                    : 'No file diff preview available for this review.'}
                </p>
                {targetFile?.skipped_reason && (
                  <span className="ps-example-diff-note">
                    Reason: {targetFile.skipped_reason}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="ps-example-finding-pane">
            {isLoadingDetails ? (
              <div className="ps-example-finding-loading">
                <div className="skeleton" style={{ height: '22px', width: '110px' }} />
                <div className="skeleton" style={{ height: '20px', width: '85%' }} />
                <div className="skeleton" style={{ height: '42px', width: '100%' }} />
              </div>
            ) : hasDetailsUnavailable && !primaryFinding ? (
              <div
                className="ps-finding-empty-outcome"
                role="status"
                data-testid="example-details-unavailable"
              >
                <div className="ps-finding-meta-row">
                  <span className="ps-severity-chip is-medium">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>Unavailable</span>
                  </span>
                </div>
                <h4 className="ps-finding-card-title">
                  Example details temporarily unavailable
                </h4>
                <p className="ps-finding-card-desc">
                  {detailsError ||
                    'Could not load verified findings for this example right now.'}
                </p>
                <div className="ps-example-unavailable-actions">
                  {onRetryDetails && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={onRetryDetails}
                      data-testid="retry-example-details-btn"
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  )}
                  <Link to={`/reviews/${review.id}`} className="ps-inspect-finding-btn">
                    <span>Open review</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            ) : primaryFinding ? (
              <>
                {detailsError && (
                  <div
                    className="ps-stale-refresh-note"
                    role="status"
                    data-testid="example-stale-refresh-note"
                  >
                    <span>{detailsError}</span>
                    <div className="ps-stale-refresh-actions">
                      {onRetryDetails && (
                        <button
                          type="button"
                          className="ps-stale-retry-link"
                          onClick={onRetryDetails}
                          data-testid="retry-example-details-btn"
                        >
                          <RefreshCw size={12} aria-hidden="true" />
                          <span>Retry</span>
                        </button>
                      )}
                      <Link to={`/reviews/${review.id}`} className="ps-stale-retry-link">
                        <span>Open review</span>
                      </Link>
                    </div>
                  </div>
                )}
                <div className="ps-finding-meta-row">
                  <span className={`ps-severity-chip is-${primaryFinding.severity}`}>
                    {formatSeverityLabel(primaryFinding.severity)}
                  </span>
                  <span className="ps-finding-source-label">
                    {formatToolName(primaryFinding.tool_name)}
                    {primaryFinding.rule_id ? ` · ${primaryFinding.rule_id}` : ''}
                  </span>
                </div>

                <h4 className="ps-finding-card-title">
                  {renderInlineCodeText(primaryTitle)}
                </h4>
                {primaryExplanation && (
                  <p className="ps-finding-card-desc">
                    {renderInlineCodeText(primaryExplanation)}
                  </p>
                )}

                <button
                  type="button"
                  className="ps-inspect-finding-btn"
                  onClick={() => onInspectFinding(primaryFinding)}
                >
                  <span>Inspect finding</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </>
            ) : (
              <div className="ps-finding-empty-outcome">
                <div className="ps-finding-meta-row">
                  <span className="ps-completed-pill">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>Zero findings</span>
                  </span>
                </div>
                <h4 className="ps-finding-card-title">No issues detected</h4>
                <p className="ps-finding-card-desc">
                  This completed example finished with zero verified security or quality findings.
                </p>
                <Link to={`/reviews/${review.id}`} className="ps-inspect-finding-btn">
                  <span>View review details</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </div>
            )}
          </div>
        </div>
      </article>

      <div className="ps-example-footer-note">
        <span className="ps-example-footer-left">
          <Eye size={14} aria-hidden="true" />
          <span>Published example</span>
        </span>
        <span className="ps-example-footer-right">
          Opening an example uses no review quota.
        </span>
      </div>
    </section>
  );
};
