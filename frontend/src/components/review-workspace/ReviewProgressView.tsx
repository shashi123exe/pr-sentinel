import React from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Circle,
  History as HistoryIcon,
  MinusCircle,
  ScanSearch,
  XCircle,
} from 'lucide-react';
import type { AnalysisMode, ReviewStatus } from '../../types/api';

interface StageDef {
  key: string;
  label: string;
}

const PROGRESS_STAGES: StageDef[] = [
  { key: 'fetch_pr', label: 'Fetch pull request' },
  { key: 'process_diff', label: 'Process diff' },
  { key: 'static_analysis', label: 'Static analysis' },
  { key: 'retrieve_context', label: 'Retrieve context' },
  { key: 'ai_review', label: 'AI review' },
  { key: 'validate_findings', label: 'Validate findings' },
  { key: 'persist_results', label: 'Save results' },
];

type StageVisual = 'completed' | 'active' | 'pending' | 'failed' | 'skipped' | 'unknown';

interface ReviewProgressViewProps {
  currentStage: string;
  status: ReviewStatus;
  progressPercent: number | null | undefined;
  analysisMode?: AnalysisMode | string | null;
  warnings?: string[];
  aiRequestsCount?: number;
  llmTokensIn?: number;
  llmTokensOut?: number;
  subtitle: string;
  showFooter?: boolean;
}

function getAiStageResolution(
  analysisMode?: AnalysisMode | string | null,
  warnings?: string[],
  aiRequestsCount?: number,
  llmTokensIn?: number,
  llmTokensOut?: number,
  reachedAiOrPassed = false
): { state: 'completed' | 'active' | 'pending' | 'skipped' | 'unknown'; suffix?: string; badge: string } | null {
  if (analysisMode === 'static_only') {
    return {
      state: 'skipped',
      suffix: 'Static analysis only',
      badge: 'Skipped',
    };
  }
  if (analysisMode === 'quota_exhausted') {
    return {
      state: 'skipped',
      suffix: 'Daily AI quota reached',
      badge: 'Skipped',
    };
  }

  const warningText = (warnings || []).join(' ').toLowerCase();
  if (
    warningText.includes('static') ||
    warningText.includes('disabled') ||
    warningText.includes('skipped') ||
    warningText.includes('quota')
  ) {
    return {
      state: 'skipped',
      suffix: 'Static analysis only',
      badge: 'Skipped',
    };
  }

  if (reachedAiOrPassed) {
    if (analysisMode === 'ai_assisted') {
      return null;
    }
    const hasTelemetry =
      (aiRequestsCount ?? 0) > 0 || (llmTokensIn ?? 0) > 0 || (llmTokensOut ?? 0) > 0;
    if (hasTelemetry) {
      return null;
    }
    return {
      state: 'unknown',
      suffix: 'Execution unverified',
      badge: 'Unknown',
    };
  }

  return null;
}

export const ReviewProgressView: React.FC<ReviewProgressViewProps> = ({
  currentStage,
  status,
  progressPercent,
  analysisMode,
  warnings,
  aiRequestsCount,
  llmTokensIn,
  llmTokensOut,
  subtitle,
  showFooter = true,
}) => {
  const isCompleted = status === 'completed';
  const isFailed = status === 'failed';
  const hasKnownPercent =
    typeof progressPercent === 'number' && Number.isFinite(progressPercent);
  const clampedPercent = hasKnownPercent
    ? Math.min(100, Math.max(0, progressPercent))
    : null;

  const currentIdx = PROGRESS_STAGES.findIndex((s) => s.key === currentStage);
  const effectiveIdx = currentStage === 'completed' ? PROGRESS_STAGES.length : currentIdx;

  return (
    <div className="ps-progress-section" role="region" aria-label="Review progress">
      <div className="ps-progress-header">
        <div>
          <h2 className="ps-progress-title">
            {isCompleted
              ? 'Review completed'
              : isFailed
                ? 'Review failed'
                : 'Review in progress'}
          </h2>
          <p className="ps-progress-subtitle" aria-live="polite">
            {subtitle}
          </p>
        </div>
        <span className="ps-progress-pct font-mono">
          {clampedPercent !== null ? `${clampedPercent}%` : status === 'queued' ? 'Queued' : 'Working'}
        </span>
      </div>

      <div
        className="ps-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clampedPercent ?? undefined}
      >
        <div
          className={`ps-progress-fill ${isFailed ? 'is-failed' : ''} ${
            clampedPercent === null ? 'is-indeterminate' : ''
          }`}
          style={clampedPercent !== null ? { width: `${clampedPercent}%` } : undefined}
        />
      </div>

      <ol className="ps-stage-list" data-testid="progress-stage-list">
        {PROGRESS_STAGES.map((stage, idx) => {
          let visual: StageVisual = 'pending';
          let rightLabel = 'Pending';
          let displayTitle = stage.label;

          if (isCompleted) {
            visual = 'completed';
            rightLabel = 'Completed';
          } else if (effectiveIdx >= 0) {
            if (isFailed && idx === effectiveIdx) {
              visual = 'failed';
              rightLabel = 'Failed';
            } else if (idx < effectiveIdx) {
              visual = 'completed';
              rightLabel = 'Completed';
            } else if (idx === effectiveIdx) {
              visual = 'active';
              rightLabel = status === 'queued' ? 'Queued' : 'Running';
            } else {
              visual = 'pending';
              rightLabel = 'Pending';
            }
          } else if (currentStage !== 'queued') {
            visual = 'unknown';
            rightLabel = 'Unknown';
          }

          if (stage.key === 'ai_review') {
            const reachedOrPassed = isCompleted || (effectiveIdx >= 0 && effectiveIdx > idx);
            const aiOverride = getAiStageResolution(
              analysisMode,
              warnings,
              aiRequestsCount,
              llmTokensIn,
              llmTokensOut,
              reachedOrPassed
            );
            if (aiOverride && (visual !== 'failed')) {
              visual = aiOverride.state;
              rightLabel = aiOverride.badge;
              if (aiOverride.suffix) {
                displayTitle = `${stage.label} · ${aiOverride.suffix}`;
              }
            }
          }

          return (
            <li
              key={stage.key}
              className={`ps-stage-row is-${visual}`}
              aria-current={visual === 'active' ? 'step' : undefined}
              data-stage-key={stage.key}
              data-stage-status={visual}
            >
              <div className="ps-stage-left">
                <span className="ps-stage-icon" aria-hidden="true">
                  {visual === 'completed' && <CheckCircle2 size={16} />}
                  {visual === 'active' && <ScanSearch size={16} />}
                  {visual === 'skipped' && <MinusCircle size={16} />}
                  {visual === 'failed' && <XCircle size={16} />}
                  {visual === 'unknown' && <AlertCircle size={16} />}
                  {visual === 'pending' && <Circle size={15} />}
                </span>
                <span className="ps-stage-label">{displayTitle}</span>
              </div>
              <span className="ps-stage-status">{rightLabel}</span>
            </li>
          );
        })}
      </ol>

      {showFooter && (
        <div className="ps-progress-footer">
          <span className="ps-progress-footer-note">
            <HistoryIcon size={14} aria-hidden="true" />
            <span>You can return to this review from History.</span>
          </span>
          <Link to="/history" className="ps-progress-history-link">
            <span>View history</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      )}
    </div>
  );
};
