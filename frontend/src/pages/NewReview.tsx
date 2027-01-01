import React from 'react';
import {
  CheckCircle2,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { useCapabilities } from '../context/capabilitiesStore';
import { ReviewSubmitForm } from '../components/review/ReviewSubmitForm';

export const NewReview: React.FC = () => {
  const {
    hasProvider,
    capabilities,
    isPublicDemoMode,
    isAdmin,
  } = useCapabilities();

  const submissionsBlocked =
    hasProvider &&
    isPublicDemoMode &&
    !isAdmin &&
    capabilities !== null &&
    !capabilities.public_submissions_available;

  return (
    <div className="page-new-review">
      <div className="new-review-container">
        <div className="new-review-header">
          <div className="badge badge-primary inline-flex mb-2">
            <Sparkles size={13} className="badge-icon" aria-hidden="true" />
            <span>Automated Analysis</span>
          </div>
          <h1 className="page-title">Submit Pull Request for Review</h1>
          <p className="page-subtitle">
            {isPublicDemoMode && !isAdmin
              ? 'Provide a public GitHub pull request URL. Sentinel will parse the diff and execute deterministic static analysis' +
                (capabilities?.ai_review_available
                  ? ' with bounded Gemini AI review.'
                  : ' (public AI execution is currently disabled).')
              : 'Provide a public or token-accessible GitHub pull request URL. Sentinel will parse the diff, execute static security analysis, query Gemini AI, and validate findings.'}
          </p>
        </div>

        {capabilities?.public_demo_mode && (
          <div className="review-alert alert-warning mb-4" data-testid="new-review-availability">
            <ShieldCheck size={18} className="text-primary flex-shrink-0" />
            <div className="text-sm">
              <strong>
                {capabilities.ai_review_available
                  ? 'Public AI + Static Analysis Available'
                  : 'Static-Analysis-Only Public Review'}
              </strong>{' '}
              &bull; Limits: up to {capabilities.limits.max_files} files and{' '}
              {Math.round(capabilities.limits.max_diff_bytes / 1024)} KB diff per review
              {!isAdmin && capabilities.limits.visitor_daily_reviews_limit > 0 && (
                <>
                  {' '}
                  &bull; Remaining for your session:{' '}
                  <strong>
                    {capabilities.limits.visitor_daily_reviews_remaining ?? 0}/
                    {capabilities.limits.visitor_daily_reviews_limit}
                  </strong>
                </>
              )}
              {submissionsBlocked && (
                <div className="text-danger mt-1">
                  {!capabilities.public_submissions_enabled
                    ? 'Public PR submissions are currently disabled by the administrator.'
                    : 'Public demo daily review quota is currently exhausted. Published example reviews remain browsable on the Dashboard and History pages.'}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="card new-review-card">
          <ReviewSubmitForm
            variant="page"
            disabled={submissionsBlocked}
            submitLabel="Launch Sentinel Review"
            disabledReason={
              submissionsBlocked
                ? 'Public pull request submissions are currently unavailable.'
                : null
            }
          />
          <p className="form-help-text mt-2">
            Example:{' '}
            <span className="font-mono text-xs">
              https://github.com/fastapi/fastapi/pull/1000
            </span>
          </p>
        </div>

        {/* Feature Highlights Grid */}
        <div className="review-pipeline-info-grid">
          <div className="info-card">
            <div className="info-card-icon text-primary">
              <Terminal size={20} />
            </div>
            <h3 className="info-card-title">Static Security Scanning</h3>
            <p className="info-card-desc">
              Executes Bandit AST analysis to detect SQL injections, command execution,
              unsafe deserialization, and hardcoded credentials.
            </p>
          </div>

          <div className="info-card">
            <div className="info-card-icon text-info">
              <Sparkles size={20} />
            </div>
            <h3 className="info-card-title">Gemini AI Code Review</h3>
            <p className="info-card-desc">
              Context-aware deep reasoning identifies subtle logic bugs, boundary edge cases,
              and security anti-patterns across altered methods.
            </p>
          </div>

          <div className="info-card">
            <div className="info-card-icon text-success">
              <CheckCircle2 size={20} />
            </div>
            <h3 className="info-card-title">Rigorous Evidence Validation</h3>
            <p className="info-card-desc">
              Every finding must cite verbatim evidence present in the PR diff or context snippets.
              Hallucinated findings are automatically eliminated.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
