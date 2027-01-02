import React from 'react';
import type { FindingOut } from '../types/api';

/**
 * Known concise guidance for specific deterministic Ruff rules.
 * Unknown rules intentionally return no fabricated guidance.
 */
const RUFF_RULE_GUIDANCE: Record<string, string> = {
  F401: 'The imported module or symbol is not used in this file.',
  F841: 'This local variable is assigned a value that is never read.',
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove a leading `[RULE_ID]` prefix from a finding display title ONLY when
 * the exact same rule ID is already displayed nearby.
 * Preserves unrelated bracketed text (e.g., `[SEC]`, `[TODO]`) and never mutates
 * raw backend values.
 */
export function stripLeadingRulePrefix(
  title: string,
  ruleId?: string | null
): string {
  if (!title) return '';
  const trimmedRule = ruleId?.trim();
  if (!trimmedRule) return title;

  const pattern = new RegExp(`^\\[${escapeRegExp(trimmedRule)}\\]\\s*[:\\-–]?\\s*`, 'i');
  const stripped = title.replace(pattern, '').trim();
  return stripped.length > 0 ? stripped : title;
}

/**
 * Detect whether a finding explanation merely repeats the rule/title without
 * adding useful context (e.g., "Ruff detected 'F401': [F401] `math` imported...").
 */
export function isRedundantExplanation(
  title: string,
  explanation: string,
  ruleId?: string | null
): boolean {
  const normExp = (explanation || '').trim();
  const normTitle = (title || '').trim();
  if (!normExp) return true;

  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[`'"]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const expClean = normalize(normExp);
  const titleClean = normalize(normTitle);
  const strippedTitleClean = normalize(stripLeadingRulePrefix(normTitle, ruleId));

  if (expClean === titleClean || expClean === strippedTitleClean) {
    return true;
  }

  const trimmedRule = ruleId?.trim();
  if (trimmedRule) {
    const ruffPrefixRe = new RegExp(
      `^(?:ruff|bandit|eslint)?\\s*(?:detected|reported|flagged)\\s+${escapeRegExp(
        trimmedRule.toLowerCase()
      )}\\s*:\\s*(.*)$`,
      'i'
    );
    const match = expClean.match(ruffPrefixRe);
    if (match) {
      const rest = match[1].trim();
      if (rest === titleClean || rest === strippedTitleClean) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Return the concise display explanation for a finding, omitting redundant
 * boilerplate and optionally providing accurate guidance for recognized Ruff
 * rules (F401, F841). Unknown rules never receive invented text.
 */
export function getConciseRuleExplanation(
  finding: Pick<FindingOut, 'title' | 'explanation' | 'tool_name' | 'rule_id'>
): string {
  const rawExp = (finding.explanation || '').trim();
  if (!isRedundantExplanation(finding.title, rawExp, finding.rule_id)) {
    return rawExp;
  }

  const toolLower = (finding.tool_name || '').toLowerCase();
  const ruleUpper = (finding.rule_id || '').trim().toUpperCase();
  if (toolLower === 'ruff' && ruleUpper in RUFF_RULE_GUIDANCE) {
    return RUFF_RULE_GUIDANCE[ruleUpper];
  }

  return '';
}

/**
 * Determine whether a suggested fix is an actual code snippet/patch versus a
 * plain-English prose recommendation.
 */
export function isCodeLikeSuggestion(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;

  // Unified diff hunks are always code
  if (/^@@\s/.test(trimmed)) return true;

  // Multi-line code blocks
  if (trimmed.includes('\n')) {
    const codeLines = trimmed
      .split('\n')
      .filter((line) =>
        /^\s*(?:[+-]\s|def\s|class\s|import\s|from\s|return\s|if\s|for\s|const\s|let\s|function\s|[{}();])/i.test(
          line
        )
      );
    if (codeLines.length >= 1) return true;
  }

  // Clear single-line code statements (not prose starting with an imperative verb)
  if (/^(?:Remove|Delete|Replace|Rename|Use|Add|Avoid|Consider|Move|Check|Update|Ensure|Verify)\b/i.test(trimmed)) {
    return false;
  }

  return /(?:=>|;\s*$|^(?:const|let|var|def|class|import|from|return)\s)/.test(trimmed);
}

/**
 * Safely render text with paired backtick-delimited identifiers as semantic
 * `<code>` elements using pure React nodes (never dangerouslySetInnerHTML).
 * Unmatched backticks are preserved as literal text.
 */
export function renderInlineCodeText(text: string): React.ReactNode {
  if (!text) return null;
  if (!text.includes('`')) return text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < text.length) {
    const openIdx = text.indexOf('`', cursor);
    if (openIdx === -1) {
      nodes.push(text.slice(cursor));
      break;
    }

    const closeIdx = text.indexOf('`', openIdx + 1);
    if (closeIdx === -1) {
      // Unmatched backtick — leave literal remainder intact
      nodes.push(text.slice(cursor));
      break;
    }

    if (openIdx > cursor) {
      nodes.push(text.slice(cursor, openIdx));
    }

    const codeContent = text.slice(openIdx + 1, closeIdx);
    if (codeContent.length === 0) {
      // Empty `` pair — render literally
      nodes.push('``');
    } else {
      nodes.push(
        <code key={`ic-${keyIdx++}`} className="ps-inline-code">
          {codeContent}
        </code>
      );
    }

    cursor = closeIdx + 1;
  }

  return nodes;
}
