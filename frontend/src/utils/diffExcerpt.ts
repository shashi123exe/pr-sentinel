import type { FindingOut, ReviewFileOut } from '../types/api';

export interface ParsedExcerptLine {
  type: 'context' | 'add' | 'del' | 'separator';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
  isHighlighted: boolean;
  hunkIndex?: number;
}

export interface DiffExcerptResult {
  lines: ParsedExcerptLine[];
  hasPatch: boolean;
  hasVerifiedMatch: boolean;
}

export interface ParsedUnifiedDiffLine {
  type: 'context' | 'add' | 'del' | 'hunk' | 'meta';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
  hunkIndex: number;
  lineIndex: number;
}

export interface VerifiedDiffTarget {
  verified: boolean;
  lineNumber: number | null;
  side: 'add' | 'del' | 'context' | null;
  lineIndex: number | null;
  reason?: 'missing_patch' | 'mismatched_review' | 'mismatched_path' | 'no_match' | 'ambiguous';
}

export function normalizeSnippet(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Parse a complete unified diff patch preserving hunk headers, pre-hunk metadata,
 * no-newline markers, blank lines inside hunks, and accurate old/new counters across multiple hunks.
 */
export function parseUnifiedDiffLines(patch: string | null | undefined): ParsedUnifiedDiffLine[] {
  if (!patch || !patch.trim()) return [];

  const rawLines = patch.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const result: ParsedUnifiedDiffLine[] = [];
  let currentOldLine = 0;
  let currentNewLine = 0;
  let hasEncounteredHunk = false;
  let hunkIndex = -1;

  for (const raw of rawLines) {
    const cleanLine = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (cleanLine.startsWith('@@')) {
      const match = cleanLine.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
      if (match) {
        currentOldLine = parseInt(match[1], 10);
        currentNewLine = parseInt(match[2], 10);
        hasEncounteredHunk = true;
        hunkIndex += 1;
      }
      result.push({
        type: 'hunk',
        oldLineNumber: null,
        newLineNumber: null,
        content: cleanLine,
        hunkIndex,
        lineIndex: result.length,
      });
    } else if (!hasEncounteredHunk) {
      result.push({
        type: 'meta',
        oldLineNumber: null,
        newLineNumber: null,
        content: cleanLine,
        hunkIndex: -1,
        lineIndex: result.length,
      });
    } else if (cleanLine.startsWith('+')) {
      result.push({
        type: 'add',
        oldLineNumber: null,
        newLineNumber: currentNewLine,
        content: cleanLine.slice(1),
        hunkIndex,
        lineIndex: result.length,
      });
      currentNewLine++;
    } else if (cleanLine.startsWith('-')) {
      result.push({
        type: 'del',
        oldLineNumber: currentOldLine,
        newLineNumber: null,
        content: cleanLine.slice(1),
        hunkIndex,
        lineIndex: result.length,
      });
      currentOldLine++;
    } else if (cleanLine.startsWith('\\')) {
      result.push({
        type: 'meta',
        oldLineNumber: null,
        newLineNumber: null,
        content: cleanLine,
        hunkIndex,
        lineIndex: result.length,
      });
    } else {
      const text = cleanLine.startsWith(' ') ? cleanLine.slice(1) : cleanLine;
      result.push({
        type: 'context',
        oldLineNumber: currentOldLine,
        newLineNumber: currentNewLine,
        content: text,
        hunkIndex,
        lineIndex: result.length,
      });
      currentOldLine++;
      currentNewLine++;
    }
  }

  return result;
}

/**
 * Verify review membership, file path, hunk bounds, side, line number, and verbatim evidence
 * before declaring an unambiguous diff target. Never guesses first text match or nearby lines.
 */
export function verifyFindingDiffTarget(
  file: ReviewFileOut | null | undefined,
  finding: FindingOut | null | undefined,
  expectedSide?: 'add' | 'del' | 'context' | null
): VerifiedDiffTarget {
  if (!finding || !file) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'missing_patch' };
  }
  if (finding.review_id && file.review_id && finding.review_id !== file.review_id) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'mismatched_review' };
  }
  if (file.path !== finding.file_path) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'mismatched_path' };
  }
  if (!file.patch || !file.patch.trim()) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'missing_patch' };
  }

  const normalizedEvidence = finding.evidence ? normalizeSnippet(finding.evidence) : '';
  if (!normalizedEvidence) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'no_match' };
  }

  const evidenceFirstLine = normalizeSnippet(finding.evidence.split('\n')[0] || '');
  const parsed = parseUnifiedDiffLines(file.patch);
  const start = finding.line_start;
  const end = Math.max(start, finding.line_end || start);

  const candidates: Array<{ line: ParsedUnifiedDiffLine; lineNum: number; side: 'add' | 'del' | 'context' }> = [];

  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (entry.type === 'hunk' || entry.type === 'meta') continue;

    if (expectedSide && entry.type !== expectedSide) continue;

    let candidateNum: number | null = null;
    if (entry.type === 'add') {
      candidateNum = entry.newLineNumber;
    } else if (entry.type === 'del') {
      candidateNum = entry.oldLineNumber;
    } else {
      // Context line matches new or old side if within range
      if (entry.newLineNumber !== null && entry.newLineNumber >= start && entry.newLineNumber <= end) {
        candidateNum = entry.newLineNumber;
      } else if (entry.oldLineNumber !== null && entry.oldLineNumber >= start && entry.oldLineNumber <= end) {
        candidateNum = entry.oldLineNumber;
      }
    }

    if (candidateNum === null || candidateNum < start || candidateNum > end) {
      continue;
    }

    const lineText = normalizeSnippet(entry.content);
    if (!lineText) continue;

    // Match single-line or multi-line evidence anchored at this line
    let evidenceMatches =
      lineText.includes(normalizedEvidence) ||
      normalizedEvidence.includes(lineText);

    if (!evidenceMatches && evidenceFirstLine && entry.content) {
      const consecutive = parsed
        .slice(i, i + finding.evidence.split('\n').length + 1)
        .filter((l) => l.type !== 'hunk' && l.type !== 'meta')
        .map((l) => normalizeSnippet(l.content))
        .join(' ');
      if (
        (lineText.includes(evidenceFirstLine) || evidenceFirstLine.includes(lineText)) &&
        consecutive.includes(normalizedEvidence)
      ) {
        evidenceMatches = true;
      }
    }

    if (evidenceMatches) {
      candidates.push({ line: entry, lineNum: candidateNum, side: entry.type });
    }
  }

  if (candidates.length === 0) {
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'no_match' };
  }

  if (candidates.length > 1) {
    // If exactly one added-side candidate exists among mixed old/new candidates on the same line number,
    // keep ambiguous when unhinted to avoid guessing wrong side.
    return { verified: false, lineNumber: null, side: null, lineIndex: null, reason: 'ambiguous' };
  }

  const chosen = candidates[0];
  return {
    verified: true,
    lineNumber: chosen.lineNum,
    side: chosen.side,
    lineIndex: chosen.line.lineIndex,
  };
}

/**
 * Parse a unified diff patch into compact excerpt lines anchored around
 * a verified finding match. Only highlights a line when verification succeeds.
 */
export function buildDiffExcerpt(
  file: ReviewFileOut | null | undefined,
  finding: FindingOut | null | undefined,
  maxLines = 7
): DiffExcerptResult {
  if (!file || !file.patch || !file.patch.trim()) {
    return { lines: [], hasPatch: false, hasVerifiedMatch: false };
  }

  const allParsed = parseUnifiedDiffLines(file.patch);
  const hunkHeadersByIndex = new Map<number, string>();
  const codeLines: Array<ParsedExcerptLine & { hunkIndex: number }> = [];
  const indexMap = new Map<number, number>();

  for (const p of allParsed) {
    if (p.type === 'hunk') {
      hunkHeadersByIndex.set(p.hunkIndex, p.content);
      continue;
    }
    if (p.type === 'meta') continue;
    indexMap.set(p.lineIndex, codeLines.length);
    codeLines.push({
      type: p.type,
      oldLineNumber: p.oldLineNumber,
      newLineNumber: p.newLineNumber,
      content: p.content,
      isHighlighted: false,
      hunkIndex: p.hunkIndex,
    });
  }

  if (codeLines.length === 0) {
    return { lines: [], hasPatch: false, hasVerifiedMatch: false };
  }

  const verification = verifyFindingDiffTarget(file, finding);
  let anchorIndex = -1;

  if (verification.verified && verification.lineIndex !== null) {
    const mappedIdx = indexMap.get(verification.lineIndex);
    if (mappedIdx !== undefined) {
      codeLines[mappedIdx].isHighlighted = true;
      anchorIndex = mappedIdx;
    }
  }

  if (anchorIndex === -1 && finding && finding.file_path === file.path) {
    const start = finding.line_start;
    anchorIndex = codeLines.findIndex(
      (l) => l.newLineNumber === start || l.oldLineNumber === start
    );
  }
  if (anchorIndex === -1) {
    anchorIndex = codeLines.findIndex((line) => line.type === 'add' || line.type === 'del');
  }
  if (anchorIndex === -1) {
    anchorIndex = 0;
  }

  // Prefer context from the anchored finding's hunk so unrelated hunks are not merged seamlessly
  const targetHunkIndex = codeLines[anchorIndex].hunkIndex;
  const sameHunkLines = codeLines.filter((l) => l.hunkIndex === targetHunkIndex);
  const anchorInHunk = sameHunkLines.findIndex((l) => l === codeLines[anchorIndex]);
  const useSameHunk = sameHunkLines.length > 0 && anchorInHunk !== -1;

  const sourcePool = useSameHunk ? sameHunkLines : codeLines;
  const effectiveAnchor = useSameHunk ? anchorInHunk : anchorIndex;

  const contextBefore = Math.floor((maxLines - 1) / 2);
  let sliceStart = Math.max(0, effectiveAnchor - contextBefore);
  let sliceEnd = Math.min(sourcePool.length, sliceStart + maxLines);
  if (sliceEnd - sliceStart < maxLines && sliceStart > 0) {
    sliceStart = Math.max(0, sliceEnd - maxLines);
  }

  const rawSlice = sourcePool.slice(sliceStart, sliceEnd);
  const linesWithSeparators: ParsedExcerptLine[] = [];

  for (let i = 0; i < rawSlice.length; i++) {
    const curr = rawSlice[i];
    if (i > 0) {
      const prev = rawSlice[i - 1];
      const hunkChanged = prev.hunkIndex !== curr.hunkIndex;
      const newJump =
        prev.newLineNumber !== null &&
        curr.newLineNumber !== null &&
        curr.newLineNumber - prev.newLineNumber > 1;
      const oldJump =
        prev.oldLineNumber !== null &&
        curr.oldLineNumber !== null &&
        curr.oldLineNumber - prev.oldLineNumber > 1;

      if (hunkChanged || (newJump && oldJump)) {
        linesWithSeparators.push({
          type: 'separator',
          oldLineNumber: null,
          newLineNumber: null,
          content: hunkHeadersByIndex.get(curr.hunkIndex) || '··· Discontinuous hunk ···',
          isHighlighted: false,
        });
      }
    }
    linesWithSeparators.push(curr);
  }

  return {
    lines: linesWithSeparators,
    hasPatch: true,
    hasVerifiedMatch: verification.verified,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown';
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function formatRetryAfter(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'a moment';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'literal' | 'comment';

export interface CodeToken {
  text: string;
  kind: CodeTokenKind;
}

const KEYWORD_SET = new Set([
  'async',
  'await',
  'class',
  'const',
  'def',
  'elif',
  'else',
  'export',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'is',
  'let',
  'not',
  'or',
  'and',
  'return',
  'try',
  'except',
  'with',
  'as',
  'var',
]);

const LITERAL_SET = new Set(['True', 'False', 'None', 'true', 'false', 'null', 'undefined']);

const TOKEN_PATTERN =
  /(#.*$|\/\/.*$|[frbFRB]{0,2}"(?:\\.|[^"\\])*"|[frbFRB]{0,2}'(?:\\.|[^'\\])*'|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

/**
 * Tokenize a single line of code safely into structured segments for declarative React rendering.
 * Never produces HTML strings and preserves exact original characters and whitespace.
 */
export function tokenizeCodeLine(line: string): CodeToken[] {
  if (!line) return [{ text: ' ', kind: 'plain' }];

  const tokens: CodeToken[] = [];
  let lastIndex = 0;

  for (const match of line.matchAll(TOKEN_PATTERN)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, idx), kind: 'plain' });
    }
    const word = match[0];
    let kind: CodeTokenKind = 'plain';
    if (word.startsWith('#') || word.startsWith('//')) {
      kind = 'comment';
    } else if (word.includes('"') || word.includes("'")) {
      kind = 'string';
    } else if (KEYWORD_SET.has(word)) {
      kind = 'keyword';
    } else if (LITERAL_SET.has(word)) {
      kind = 'literal';
    }
    tokens.push({ text: word, kind });
    lastIndex = idx + word.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), kind: 'plain' });
  }

  return tokens.length > 0 ? tokens : [{ text: line, kind: 'plain' }];
}
