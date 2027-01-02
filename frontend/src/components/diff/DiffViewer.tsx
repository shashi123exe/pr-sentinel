import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileWarning,
  WrapText,
} from 'lucide-react';
import type { FindingOut, ReviewFileOut } from '../../types/api';
import {
  parseUnifiedDiffLines,
  tokenizeCodeLine,
  verifyFindingDiffTarget,
  type ParsedUnifiedDiffLine,
} from '../../utils/diffExcerpt';
import {
  formatSeverityDisplay,
  formatToolDisplay,
} from '../../utils/reviewWorkspace';
import {
  renderInlineCodeText,
  stripLeadingRulePrefix,
} from '../../utils/findingPresentation';

interface DiffViewerProps {
  file: ReviewFileOut;
  findings: FindingOut[];
  onSelectFinding?: (finding: FindingOut, triggerEl?: HTMLElement | null) => void;
  targetLine?: number | null;
  targetSide?: 'add' | 'del' | 'context' | null;
  targetFindingId?: number | null;
  wrapLines?: boolean;
  onToggleWrap?: () => void;
  hasPrevFile?: boolean;
  hasNextFile?: boolean;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  filePositionLabel?: string;
  hidePathOnMobile?: boolean;
}

interface VerifiedLineFinding {
  finding: FindingOut;
}

interface UnmatchedFindingItem {
  finding: FindingOut;
  reason: string;
}

function getTargetMatchLineIndex(
  parsedLines: ParsedUnifiedDiffLine[],
  targetLine: number | null | undefined,
  targetSide: 'add' | 'del' | 'context' | null | undefined
): number | null {
  if (!targetLine || targetLine <= 0) return null;

  const sideCandidates = parsedLines.filter((line) => {
    if (line.type === 'meta' || line.type === 'hunk') return false;
    if (targetSide === 'del') {
      return line.type === 'del' && line.oldLineNumber === targetLine;
    }
    if (targetSide === 'add') {
      return line.type === 'add' && line.newLineNumber === targetLine;
    }
    if (targetSide === 'context') {
      return line.type === 'context' && line.newLineNumber === targetLine;
    }
    return line.newLineNumber === targetLine || line.oldLineNumber === targetLine;
  });

  if (sideCandidates.length === 1) {
    return sideCandidates[0].lineIndex;
  }

  // If no explicit side, prefer a unique new-side match first
  if (!targetSide) {
    const newMatches = parsedLines.filter(
      (line) =>
        line.type !== 'meta' &&
        line.type !== 'hunk' &&
        line.type !== 'del' &&
        line.newLineNumber === targetLine
    );
    if (newMatches.length === 1) {
      return newMatches[0].lineIndex;
    }
  }

  return null;
}

function describeUnmatchedReason(
  hasPatch: boolean,
  reason?: string
): string {
  if (!hasPatch || reason === 'missing_patch') {
    return 'Diff patch unavailable — verified line placement skipped.';
  }
  switch (reason) {
    case 'ambiguous':
      return 'Evidence appears on multiple candidate lines in this patch; exact diff line was not guessed.';
    case 'no_match':
      return 'Reported line does not match available diff hunks.';
    case 'mismatched_path':
    case 'mismatched_review':
      return 'Finding location metadata does not match this file record.';
    default:
      return 'Stored evidence could not be uniquely matched to a diff line.';
  }
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  file,
  findings,
  onSelectFinding,
  targetLine = null,
  targetSide = null,
  targetFindingId = null,
  wrapLines,
  onToggleWrap,
  hasPrevFile = false,
  hasNextFile = false,
  onPrevFile,
  onNextFile,
  filePositionLabel,
  hidePathOnMobile = false,
}) => {
  const [internalWrap, setInternalWrap] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const targetRowRef = useRef<HTMLTableRowElement | null>(null);
  const lastScrolledTargetRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const isWrapped = wrapLines !== undefined ? wrapLines : internalWrap;
  const handleToggleWrap = () => {
    if (onToggleWrap) {
      onToggleWrap();
    } else {
      setInternalWrap((prev) => !prev);
    }
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const hasPatch = Boolean(file.patch && file.patch.trim().length > 0);
  const parsedLines = useMemo(
    () => (hasPatch ? parseUnifiedDiffLines(file.patch) : []),
    [file.patch, hasPatch]
  );

  const { verifiedByLineIndex, unmatchedFindings, resolvedTargetIndex } = useMemo(() => {
    const byLine = new Map<number, VerifiedLineFinding[]>();
    const unmatched: UnmatchedFindingItem[] = [];
    let findingTargetIdx: number | null = null;

    for (const finding of findings) {
      const preferredSide =
        finding.id === targetFindingId && targetSide ? targetSide : undefined;
      const result = verifyFindingDiffTarget(file, finding, preferredSide);
      if (result.verified && result.lineIndex !== null) {
        const list = byLine.get(result.lineIndex) || [];
        list.push({ finding });
        byLine.set(result.lineIndex, list);
        if (finding.id === targetFindingId) {
          findingTargetIdx = result.lineIndex;
        }
      } else {
        unmatched.push({
          finding,
          reason: describeUnmatchedReason(hasPatch, result.reason),
        });
      }
    }

    let targetIdx: number | null = findingTargetIdx;
    if (targetIdx === null && targetLine !== null && targetFindingId === null) {
      targetIdx = getTargetMatchLineIndex(parsedLines, targetLine, targetSide);
    } else if (
      targetIdx === null &&
      targetLine !== null &&
      targetFindingId !== null
    ) {
      // Only fall back to explicit targetLine/side when that specific finding was verified
      // OR when targetLine+targetSide uniquely identifies the row cleanly
      const targetFinding = findings.find((f) => f.id === targetFindingId);
      if (targetFinding) {
        const v = verifyFindingDiffTarget(file, targetFinding, targetSide);
        if (v.verified && v.lineIndex !== null) {
          targetIdx = v.lineIndex;
        }
      }
    }

    return {
      verifiedByLineIndex: byLine,
      unmatchedFindings: unmatched,
      resolvedTargetIndex: targetIdx,
    };
  }, [file, findings, hasPatch, parsedLines, targetFindingId, targetLine, targetSide]);

  const targetScrollKey =
    resolvedTargetIndex !== null
      ? `${file.review_id}:${file.id}:${resolvedTargetIndex}:${targetFindingId ?? ''}:${targetLine ?? ''}:${targetSide ?? ''}`
      : null;

  useEffect(() => {
    if (!targetScrollKey || resolvedTargetIndex === null) return;
    if (lastScrolledTargetRef.current === targetScrollKey) return;

    const row = targetRowRef.current;
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      lastScrolledTargetRef.current = targetScrollKey;
    }
  }, [targetScrollKey, resolvedTargetIndex]);

  const handleCopyPath = async () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(file.path);
      setCopyState('copied');
      copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('failed');
      copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2500);
    }
  };

  const renderTokenizedCode = (content: string) => {
    if (!content) return ' ';
    return tokenizeCodeLine(content).map((tok, idx) =>
      tok.kind === 'plain' ? (
        <React.Fragment key={idx}>{tok.text}</React.Fragment>
      ) : (
        <span key={idx} className={`ps-tok-${tok.kind}`}>
          {tok.text}
        </span>
      )
    );
  };

  const showNavControls = Boolean(onPrevFile || onNextFile);
  const isTruncatedNotice =
    hasPatch &&
    Boolean(file.skipped_reason) &&
    file.skipped_reason?.toLowerCase().includes('truncat');

  return (
    <div className="ps-diff-viewer diff-viewer-container" data-testid="diff-viewer">
      <div className={`ps-diff-toolbar diff-viewer-header ${hidePathOnMobile ? 'is-mobile-compact' : ''}`}>
        <div className="ps-diff-path-group">
          <span
            className={`ps-diff-path font-mono ${hidePathOnMobile ? 'ps-hide-on-mobile' : ''}`}
            title={file.path}
          >
            {file.path}
          </span>
          <button
            type="button"
            className="ps-diff-copy-btn"
            onClick={() => void handleCopyPath()}
            aria-label="Copy file path"
            title={file.path}
          >
            {copyState === 'copied' ? (
              <Check size={13} className="text-success" aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            {hidePathOnMobile && copyState === 'idle' && (
              <span className="ps-diff-copy-mobile-label">Copy path</span>
            )}
            {copyState !== 'idle' && (
              <span className="ps-diff-copy-status">
                {copyState === 'copied' ? 'Copied' : 'Copy failed'}
              </span>
            )}
          </button>
        </div>

        <div className="ps-diff-toolbar-right">
          <span className="ps-diff-delta font-mono">
            <span className="ps-diff-add">+{file.additions}</span>
            <span className="ps-diff-del">-{file.deletions}</span>
          </span>

          {hasPatch && (
            <button
              type="button"
              className={`ps-diff-wrap-btn ${isWrapped ? 'is-active' : ''}`}
              aria-pressed={isWrapped}
              onClick={handleToggleWrap}
              data-testid="wrap-lines-btn"
            >
              <WrapText size={14} aria-hidden="true" />
              <span>Wrap lines</span>
            </button>
          )}

          {showNavControls && (
            <div className="ps-diff-nav-btns" role="group" aria-label="Adjacent files">
              <button
                type="button"
                className="ps-diff-nav-btn"
                disabled={!hasPrevFile}
                onClick={onPrevFile}
                aria-label="Previous file"
                data-testid="prev-file-btn"
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ps-diff-nav-btn"
                disabled={!hasNextFile}
                onClick={onNextFile}
                aria-label="Next file"
                data-testid="next-file-btn"
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>

      {isTruncatedNotice && (
        <div className="ps-diff-partial-notice" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            Patch truncated ({file.skipped_reason}); only included hunks are displayed.
          </span>
        </div>
      )}

      {!hasPatch ? (
        <div
          className="ps-diff-unavailable diff-empty-container"
          data-testid="diff-unavailable-state"
        >
          <div className="ps-diff-unavailable-icon" aria-hidden="true">
            <FileWarning size={22} />
          </div>
          <h2 className="ps-diff-unavailable-title">Diff unavailable for this file</h2>
          <p className="ps-diff-unavailable-desc">
            No diff patch available for this file.
          </p>
          <div className="ps-diff-unavailable-meta font-mono">
            <span>Status: {file.status}</span>
            {file.skipped_reason && (
              <span className="ps-diff-reason-badge">{file.skipped_reason}</span>
            )}
          </div>
          {hasNextFile && onNextFile && (
            <button
              type="button"
              className="ps-diff-next-empty-btn"
              onClick={onNextFile}
            >
              <span>Next file</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div
          className={`ps-diff-scroll ${isWrapped ? 'is-wrapped' : 'is-unwrapped'}`}
          data-testid="diff-scroll-container"
        >
          <table className="ps-diff-table" aria-label={`Diff for ${file.path}`}>
            <colgroup>
              <col className="ps-diff-col-num diff-col-num" />
              <col className="ps-diff-col-num diff-col-num" />
              <col className="ps-diff-col-code diff-col-code" />
            </colgroup>
            <tbody>
              {parsedLines.map((line) => {
                if (line.type === 'meta') {
                  return (
                    <tr key={`meta-${line.lineIndex}`} className="ps-diff-row-meta diff-row-meta">
                      <td className="ps-diff-num old-num" aria-hidden="true" />
                      <td className="ps-diff-num new-num" aria-hidden="true" />
                      <td className="ps-diff-meta-cell">{line.content}</td>
                    </tr>
                  );
                }

                if (line.type === 'hunk') {
                  return (
                    <tr key={`hunk-${line.lineIndex}`} className="ps-diff-row-hunk diff-row-hunk">
                      <td className="ps-diff-num old-num" aria-hidden="true">
                        ...
                      </td>
                      <td className="ps-diff-num new-num" aria-hidden="true">
                        ...
                      </td>
                      <td className="ps-diff-hunk-cell">{line.content}</td>
                    </tr>
                  );
                }

                const lineFindings = verifiedByLineIndex.get(line.lineIndex) || [];
                const isTargetRow = resolvedTargetIndex === line.lineIndex;
                const rowClass =
                  line.type === 'add'
                    ? 'ps-diff-row-add diff-row-add'
                    : line.type === 'del'
                      ? 'ps-diff-row-del diff-row-del'
                      : 'ps-diff-row-context diff-row-context';

                return (
                  <React.Fragment key={`line-${line.lineIndex}`}>
                    <tr
                      ref={isTargetRow ? targetRowRef : undefined}
                      data-target-line={isTargetRow ? 'true' : undefined}
                      className={`${rowClass} ${isTargetRow ? 'is-target-line' : ''} ${
                        lineFindings.length > 0 ? 'has-inline-findings' : ''
                      }`}
                    >
                      <td className="ps-diff-num old-num">
                        {line.oldLineNumber ?? ''}
                      </td>
                      <td className="ps-diff-num new-num">
                        {line.newLineNumber ?? ''}
                      </td>
                      <td className="ps-diff-code-cell">
                        <span className="ps-diff-sign" aria-hidden="true">
                          {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                        </span>
                        <span
                          className={`ps-diff-code-text ${
                            isWrapped ? 'is-wrapped' : 'is-unwrapped'
                          }`}
                        >
                          {renderTokenizedCode(line.content)}
                        </span>
                      </td>
                    </tr>

                    {lineFindings.length > 0 && (
                      <tr className="ps-diff-inline-row" data-testid="inline-finding-row">
                        <td className="ps-diff-inline-gutter" colSpan={2} aria-hidden="true" />
                        <td className="ps-diff-inline-cell">
                          <div className="ps-diff-inline-stack">
                            {lineFindings.map(({ finding }) => (
                              <button
                                key={finding.id}
                                type="button"
                                className="ps-diff-inline-card"
                                aria-label={`Finding: ${finding.title}`}
                                onClick={() => onSelectFinding?.(finding)}
                              >
                                <span className={`ps-severity-chip is-${finding.severity}`}>
                                  {formatSeverityDisplay(finding.severity)}
                                </span>
                                <span className="ps-diff-inline-tool font-mono">
                                  {formatToolDisplay(finding.tool_name)}
                                  {finding.rule_id ? ` · ${finding.rule_id}` : ''}
                                </span>
                                <span className="ps-diff-inline-title">
                                  {renderInlineCodeText(
                                    stripLeadingRulePrefix(finding.title, finding.rule_id)
                                  )}
                                </span>
                                <span className="ps-diff-inline-action">
                                  <span>Inspect finding</span>
                                  <ArrowRight size={13} aria-hidden="true" />
                                </span>
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {unmatchedFindings.length > 0 && (
        <section
          className="ps-unmatched-section"
          aria-label="Unmatched file findings"
          data-testid="unmatched-file-findings"
        >
          <div className="ps-unmatched-header">
            <h3 className="ps-unmatched-title">
              Unmatched file findings ({unmatchedFindings.length})
            </h3>
            <p className="ps-unmatched-subtitle">
              Findings associated with this file whose stored evidence could not be uniquely aligned to a single diff row.
            </p>
          </div>
          <div className="ps-unmatched-list">
            {unmatchedFindings.map(({ finding, reason }) => (
              <button
                key={finding.id}
                type="button"
                className="ps-unmatched-card"
                onClick={() => onSelectFinding?.(finding)}
              >
                <div className="ps-unmatched-card-top">
                  <div className="ps-unmatched-card-meta">
                    <span className={`ps-severity-chip is-${finding.severity}`}>
                      {formatSeverityDisplay(finding.severity)}
                    </span>
                    <span className="ps-diff-inline-tool font-mono">
                      {formatToolDisplay(finding.tool_name)}
                      {finding.rule_id ? ` · ${finding.rule_id}` : ''}
                    </span>
                    <span className="ps-unmatched-loc font-mono">
                      Line {finding.line_start}
                    </span>
                  </div>
                  <span className="ps-diff-inline-action">
                    <span>Inspect finding</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </span>
                </div>
                <div className="ps-unmatched-card-title">
                  {renderInlineCodeText(
                    stripLeadingRulePrefix(finding.title, finding.rule_id)
                  )}
                </div>
                <div className="ps-unmatched-card-reason">{reason}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <footer className="ps-diff-footer">
        <div className="ps-diff-footer-left">
          <span>Language: {file.language || 'Unknown'}</span>
          {filePositionLabel && (
            <>
              <span className="ps-dot-sep" aria-hidden="true">
                ·
              </span>
              <span>{filePositionLabel}</span>
            </>
          )}
        </div>
        {hasPatch && hasNextFile && onNextFile && (
          <button
            type="button"
            className="ps-diff-footer-next"
            onClick={onNextFile}
          >
            <span>Next file</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
      </footer>
    </div>
  );
};
