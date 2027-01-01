import React from 'react';
import { AlertCircle, Check, Loader2, MinusCircle, XCircle } from 'lucide-react';
import type { AnalysisMode, ReviewStatus } from '../../types/api';
import { STAGE_DISPLAY_NAMES } from '../../types/api';

interface ProgressStepperProps {
  currentStage: string;
  status: ReviewStatus;
  progressPercent: number;
  analysisMode?: AnalysisMode | string | null;
  warnings?: string[];
  aiRequestsCount?: number;
  llmTokensIn?: number;
  llmTokensOut?: number;
}

interface StageStep {
  key: string;
  label: string;
}

type StepVisualStatus =
  | 'completed'
  | 'active'
  | 'pending'
  | 'failed'
  | 'skipped'
  | 'unavailable';

const ORDERED_STAGES: StageStep[] = [
  { key: 'fetch_pr', label: 'Fetch PR' },
  { key: 'process_diff', label: 'Process Diff' },
  { key: 'static_analysis', label: 'Static Analysis' },
  { key: 'retrieve_context', label: 'Context Retrieval' },
  { key: 'ai_review', label: 'AI Review' },
  { key: 'validate_findings', label: 'Validate Findings' },
  { key: 'persist_results', label: 'Persist Results' },
];

function resolveAiStageState(
  analysisMode?: AnalysisMode | string | null,
  warnings?: string[],
  aiRequestsCount?: number,
  llmTokensIn?: number,
  llmTokensOut?: number
): { status: 'completed' | 'skipped' | 'unavailable'; note?: string } {
  if (analysisMode === 'static_only') {
    return { status: 'skipped', note: 'Skipped · Static only' };
  }
  if (analysisMode === 'quota_exhausted') {
    return { status: 'unavailable', note: 'Skipped · AI quota' };
  }
  if (analysisMode === 'partial' || analysisMode === 'failed') {
    return { status: 'unavailable', note: 'Unavailable' };
  }
  if (analysisMode === 'ai_assisted') {
    return { status: 'completed' };
  }

  const warningText = (warnings || []).join(' ').toLowerCase();
  if (
    warningText.includes('static') ||
    warningText.includes('disabled') ||
    warningText.includes('skipped') ||
    warningText.includes('quota') ||
    warningText.includes('unavailable')
  ) {
    return { status: 'skipped', note: 'Skipped' };
  }

  const hasAiTelemetry =
    (aiRequestsCount ?? 0) > 0 || (llmTokensIn ?? 0) > 0 || (llmTokensOut ?? 0) > 0;
  if (hasAiTelemetry) {
    return { status: 'completed' };
  }

  return { status: 'unavailable', note: 'Not verified' };
}

export const ProgressStepper: React.FC<ProgressStepperProps> = ({
  currentStage,
  status,
  progressPercent,
  analysisMode,
  warnings,
  aiRequestsCount,
  llmTokensIn,
  llmTokensOut,
}) => {
  const isCompleted = status === 'completed';
  const isFailed = status === 'failed';

  const currentIndex = ORDERED_STAGES.findIndex((s) => s.key === currentStage);

  return (
    <div className="stepper-card" role="region" aria-label="Review Workflow Progress">
      <div className="stepper-header">
        <div className="stepper-title-row">
          <span className="stepper-label font-semibold">Workflow Execution</span>
          <span className="stepper-percentage font-mono text-primary font-bold">
            {progressPercent}%
          </span>
        </div>
        <div className="stepper-progress-bar">
          <div
            className={`stepper-progress-fill ${isFailed ? 'bg-danger' : 'bg-primary'}`}
            style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
          />
        </div>
      </div>

      <ol className="stepper-steps-list">
        {ORDERED_STAGES.map((step, idx) => {
          let stepStatus: StepVisualStatus = 'pending';
          let stepNote: string | undefined;

          if (isCompleted) {
            stepStatus = 'completed';
          } else if (isFailed && idx === currentIndex) {
            stepStatus = 'failed';
          } else if (idx < currentIndex) {
            stepStatus = 'completed';
          } else if (idx === currentIndex) {
            stepStatus = 'active';
          } else {
            stepStatus = 'pending';
          }

          if (
            step.key === 'ai_review' &&
            stepStatus === 'completed'
          ) {
            const aiState = resolveAiStageState(
              analysisMode,
              warnings,
              aiRequestsCount,
              llmTokensIn,
              llmTokensOut
            );
            stepStatus = aiState.status;
            stepNote = aiState.note;
          }

          return (
            <li
              key={step.key}
              className={`stepper-step step-${stepStatus}`}
              aria-current={stepStatus === 'active' ? 'step' : undefined}
              data-stage-key={step.key}
              data-stage-status={stepStatus}
            >
              <div className="step-icon-wrapper" aria-hidden="true">
                {stepStatus === 'completed' && <Check size={14} className="step-check" />}
                {stepStatus === 'active' && (
                  <Loader2 size={14} className="step-spinner animate-spin" />
                )}
                {stepStatus === 'failed' && <XCircle size={14} className="step-fail" />}
                {stepStatus === 'skipped' && (
                  <MinusCircle size={14} className="step-skipped" />
                )}
                {stepStatus === 'unavailable' && (
                  <AlertCircle size={14} className="step-unavailable" />
                )}
                {stepStatus === 'pending' && <span className="step-num">{idx + 1}</span>}
              </div>
              <span className="step-title">
                {STAGE_DISPLAY_NAMES[step.key] || step.label}
              </span>
              {stepNote && <span className="step-subnote">{stepNote}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
};
