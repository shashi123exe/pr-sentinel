import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  FileCode2,
  PanelRight,
} from 'lucide-react';
import type { FindingOut, ReviewFileOut } from '../../types/api';
import {
  buildDiffExcerpt,
  tokenizeCodeLine,
  verifyFindingDiffTarget,
} from '../../utils/diffExcerpt';
import {
  formatCategoryDisplay,
  formatSeverityDisplay,
  formatStatusDisplay,
  formatToolDisplay,
} from '../../utils/reviewWorkspace';
import {
  getConciseRuleExplanation,
  isCodeLikeSuggestion,
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../../utils/findingPresentation';

interface FindingDetailPaneProps {
  finding: FindingOut | null;
  reviewId: string;
  prNumber: number;
  files: ReviewFileOut[];
  isLoadingFiles: boolean;
  emptyReason?: 'no_matches' | 'no_findings' | 'failed';
  emptyContextText?: string;
  isMobileDetailMode?: boolean;
  detailHeadingRef?: React.RefObject<HTMLHeadingElement | null>;
  onMobileBack?: () => void;
  onOpenFullDetails: (finding: FindingOut, triggerEl?: HTMLElement | null) => void;
}

export const FindingDetailPane: React.FC<FindingDetailPaneProps> = ({
  finding,
  reviewId,
  prNumber,
  files,
  isLoadingFiles,
  emptyReason,
  emptyContextText,
  isMobileDetailMode = false,
  detailHeadingRef,
  onMobileBack,
  onOpenFullDetails,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const matchedFile = useMemo(() => {
    if (!finding || files.length === 0) return null;
    return (
      files.find((f) => f.review_id === reviewId && f.path === finding.file_path) || null
    );
  }, [finding, files, reviewId]);

  const excerpt = useMemo(() => {
    if (!finding) return { lines: [], hasPatch: false, hasVerifiedMatch: false };
    return buildDiffExcerpt(matchedFile, finding, 7);
  }, [matchedFile, finding]);

  const diffTarget = useMemo(() => {
    return verifyFindingDiffTarget(matchedFile, finding);
  }, [matchedFile, finding]);

  const handleCopySuggestion = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('failed');
      setTimeout(() => setCopyState('idle'), 2500);
    }
  };

  if (!finding) {
    return (
      <div className="ps-detail-empty">
        <p className="ps-detail-empty-title">
          {emptyReason === 'no_matches'
            ? 'No matching findings'
            : emptyReason === 'no_findings'
              ? 'No findings reported'
              : emptyReason === 'failed'
                ? 'Analysis did not finish'
                : 'Select a finding to inspect'}
        </p>
        <p className="ps-detail-empty-desc">
          {emptyContextText ||
            'Choose a finding from the list to view verified diff evidence and remediation guidance.'}
        </p>
      </div>
    );
  }

  const lineLabel =
    finding.line_end && finding.line_end !== finding.line_start
      ? `${finding.line_start}-${finding.line_end}`
      : `${finding.line_start}`;

  const displayTitle = stripLeadingRulePrefix(finding.title, finding.rule_id);
  const displayExplanation = getConciseRuleExplanation(finding);
  const suggestionIsCode = finding.suggested_fix
    ? isCodeLikeSuggestion(finding.suggested_fix)
    : false;

  const renderTokenizedLine = (line: string) => {
    if (!line) return ' ';
    return tokenizeCodeLine(line).map((tok, idx) =>
      tok.kind === 'plain' ? (
        <React.Fragment key={idx}>{tok.text}</React.Fragment>
      ) : (
        <span key={idx} className={`ps-tok-${tok.kind}`}>
          {tok.text}
        </span>
      )
    );
  };

  return (
    <div className="ps-detail-pane" data-testid="finding-detail-pane">
      {isMobileDetailMode && (
        <div className="ps-mobile-detail-topbar">
          <button
            type="button"
            className="ps-mobile-back-btn"
            onClick={onMobileBack}
            data-testid="mobile-all-findings-btn"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>All findings</span>
          </button>
          <span className="ps-mobile-detail-pr font-mono">#{prNumber}</span>
        </div>
      )}

      <div className="ps-detail-meta-header">
        <div className="ps-detail-meta-left">
          <span className={`ps-severity-chip is-${finding.severity}`}>
            {formatSeverityDisplay(finding.severity)}
          </span>
          <span className="ps-detail-tool-rule font-mono">
            {formatToolDisplay(finding.tool_name)}
            {finding.rule_id ? ` · ${finding.rule_id}` : ''}
          </span>
          {!isMobileDetailMode && (
            <>
              <span className="ps-dot-sep" aria-hidden="true">
                ·
              </span>
              <span className="ps-detail-meta-text">
                {formatCategoryDisplay(finding.category)}
              </span>
              <span className="ps-dot-sep" aria-hidden="true">
                ·
              </span>
              <span className="ps-detail-meta-text">
                {Math.round((finding.confidence || 0) * 100)}% confidence
              </span>
            </>
          )}
        </div>

        <span className={`ps-detail-status is-${finding.status}`}>
          <span className="ps-detail-status-ring" aria-hidden="true" />
          <span>{formatStatusDisplay(finding.status)}</span>
        </span>
      </div>

      <h2
        ref={detailHeadingRef}
        tabIndex={isMobileDetailMode ? -1 : undefined}
        className="ps-detail-title"
      >
        {renderInlineCodeText(displayTitle)}
      </h2>

      {displayExplanation && (
        <p className="ps-detail-explanation">
          {renderInlineCodeText(displayExplanation)}
        </p>
      )}

      <div className="ps-detail-code-card">
        <div className="ps-detail-code-header">
          <div className="ps-detail-file-loc font-mono">
            <FileCode2 size={14} aria-hidden="true" />
            <span>
              {finding.file_path}:{lineLabel}
            </span>
          </div>
          {matchedFile && diffTarget.verified && diffTarget.lineNumber && diffTarget.side ? (
            <Link
              to={`/reviews/${reviewId}/files?fileId=${encodeURIComponent(String(matchedFile.id))}&findingId=${encodeURIComponent(String(finding.id))}&line=${encodeURIComponent(String(diffTarget.lineNumber))}&side=${encodeURIComponent(diffTarget.side)}`}
              className="ps-view-files-link"
              data-testid="view-line-link"
            >
              <span>View line</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          ) : (
            <Link
              to={`/reviews/${reviewId}/files`}
              className="ps-view-files-link"
              data-testid="view-files-link"
            >
              <span>View files</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          )}
        </div>

        {isLoadingFiles ? (
          <div className="ps-detail-code-loading">
            <div className="skeleton" style={{ height: '16px', width: '76%' }} />
            <div className="skeleton" style={{ height: '16px', width: '90%' }} />
            <div className="skeleton" style={{ height: '16px', width: '62%' }} />
          </div>
        ) : excerpt.hasPatch && excerpt.hasVerifiedMatch ? (
          <div className="ps-detail-excerpt-scroll">
            <table className="ps-detail-excerpt-table" aria-label="Verified finding diff context">
              <colgroup>
                <col className="ps-excerpt-col-num" />
                <col className="ps-excerpt-col-num" />
                <col className="ps-excerpt-col-code" />
              </colgroup>
              <tbody>
                {excerpt.lines.map((line, idx) =>
                  line.type === 'separator' ? (
                    <tr key={idx} className="ps-excerpt-row is-separator" data-testid="excerpt-hunk-separator">
                      <td className="ps-excerpt-num" aria-hidden="true">
                        ...
                      </td>
                      <td className="ps-excerpt-num" aria-hidden="true">
                        ...
                      </td>
                      <td className="ps-excerpt-code-cell ps-excerpt-separator-cell">
                        {line.content}
                      </td>
                    </tr>
                  ) : (
                    <tr
                      key={idx}
                      className={`ps-excerpt-row is-${line.type} ${
                        line.isHighlighted ? 'is-highlighted' : ''
                      }`}
                    >
                      <td className="ps-excerpt-num">{line.oldLineNumber ?? ''}</td>
                      <td className="ps-excerpt-num">{line.newLineNumber ?? ''}</td>
                      <td className="ps-excerpt-code-cell ps-detail-code-cell">
                        <span className="ps-excerpt-sign" aria-hidden="true">
                          {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                        </span>
                        <span className="ps-excerpt-text">
                          {renderTokenizedLine(line.content)}
                        </span>
                      </td>
                    </tr>
                  )
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="ps-detail-evidence-fallback">
            <div className="ps-detail-evidence-label">
              {excerpt.hasPatch
                ? 'Diff line location did not match stored evidence — showing saved evidence:'
                : 'Diff patch unavailable — showing saved evidence:'}
            </div>
            {finding.evidence ? (
              <pre className="ps-detail-evidence-pre">
                <code>
                  {finding.evidence.split('\n').map((line, idx) => (
                    <span key={idx} className="ps-suggestion-line">
                      {renderTokenizedLine(line)}
                    </span>
                  ))}
                </code>
              </pre>
            ) : (
              <p className="ps-detail-evidence-missing">No verbatim evidence stored.</p>
            )}
          </div>
        )}
      </div>

      {finding.suggested_fix && finding.suggested_fix.trim().length > 0 && (
        <div className="ps-suggestion-block">
          <div className="ps-suggestion-head">
            <h3 className="ps-suggestion-title">Suggested change</h3>
            <button
              type="button"
              className="ps-suggestion-copy-btn"
              onClick={() => void handleCopySuggestion(finding.suggested_fix || '')}
              aria-label="Copy suggested change"
            >
              {copyState === 'copied' ? (
                <Check size={13} className="text-success" aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              <span>
                {copyState === 'copied'
                  ? 'Copied'
                  : copyState === 'failed'
                    ? 'Copy failed'
                    : 'Copy'}
              </span>
            </button>
          </div>

          {suggestionIsCode ? (
            <pre className="ps-suggestion-code">
              <code>
                {finding.suggested_fix.split('\n').map((line, idx) => (
                  <span key={idx} className="ps-suggestion-line">
                    {renderTokenizedLine(line)}
                  </span>
                ))}
              </code>
            </pre>
          ) : (
            <p className="ps-suggestion-prose">
              {renderInlineCodeText(finding.suggested_fix)}
            </p>
          )}
        </div>
      )}

      {isMobileDetailMode && (
        <div className="ps-mobile-detail-submeta">
          <span>
            {formatCategoryDisplay(finding.category)} ·{' '}
            {Math.round((finding.confidence || 0) * 100)}% confidence
          </span>
        </div>
      )}

      <div className="ps-detail-footer-row">
        <button
          type="button"
          className="ps-full-details-btn"
          onClick={(e) => onOpenFullDetails(finding, e.currentTarget)}
          data-testid="full-details-btn"
        >
          <span>Full details</span>
          <PanelRight size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
