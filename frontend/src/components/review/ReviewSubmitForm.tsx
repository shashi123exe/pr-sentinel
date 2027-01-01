import React, { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, GitPullRequest, Loader2 } from 'lucide-react';
import { ApiClientError, apiClient } from '../../api/client';
import { useCapabilities } from '../../context/capabilitiesStore';
import { ErrorBanner } from '../common/ErrorBanner';
import { formatRetryAfter } from '../../utils/diffExcerpt';

const GITHUB_PR_REGEX =
  /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?:[/?#].*)?$/i;

interface ReviewSubmitFormProps {
  variant?: 'hero' | 'page';
  placeholder?: string;
  disabled?: boolean;
  disabledReason?: string | null;
  submitLabel?: string;
}

export const ReviewSubmitForm: React.FC<ReviewSubmitFormProps> = ({
  variant = 'hero',
  placeholder = 'https://github.com/owner/repo/pull/42',
  disabled = false,
  disabledReason = null,
  submitLabel = 'Run review',
}) => {
  const navigate = useNavigate();
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const {
    hasProvider,
    isLoadingCapabilities,
    isPublicDemoMode,
    isAdmin,
    refreshCapabilities,
  } = useCapabilities();

  const [prUrl, setPrUrl] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);

  const includeAuth =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));

  useEffect(() => {
    const handleTokenUpdated = () => {
      setApiError(null);
    };
    window.addEventListener('pr-sentinel:token-updated', handleTokenUpdated);
    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleTokenUpdated);
    };
  }, []);

  const validateUrl = (value: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed) {
      return 'Please enter a GitHub Pull Request URL.';
    }
    if (isPublicDemoMode && trimmed.toLowerCase().startsWith('http://')) {
      return 'Public submissions require an HTTPS GitHub pull request URL.';
    }
    if (!GITHUB_PR_REGEX.test(trimmed)) {
      return 'Invalid PR URL format. Expected: https://github.com/owner/repository/pull/42';
    }
    return null;
  };

  const handleUrlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPrUrl(e.target.value);
    if (validationError) setValidationError(null);
    if (apiError) setApiError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting || disabled) {
      return;
    }

    const trimmedUrl = prUrl.trim();
    const errMsg = validateUrl(trimmedUrl);
    if (errMsg) {
      setValidationError(errMsg);
      setApiError(null);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setValidationError(null);
    setApiError(null);

    try {
      const response = includeAuth
        ? await apiClient.createReview({ pr_url: trimmedUrl })
        : await apiClient.createReview(
            { pr_url: trimmedUrl },
            { includeAuth: false }
          );
      if (!response || !response.id) {
        throw new Error('Unexpected response from server: Review ID was not returned.');
      }
      if (hasProvider) {
        void refreshCapabilities().catch(() => {});
      }
      navigate(`/reviews/${response.id}`);
    } catch (err) {
      let message =
        'Failed to queue pull request review. Please check the URL and try again.';
      if (err instanceof ApiClientError) {
        if (err.status === 429) {
          message =
            err.retryAfter != null
              ? variant === 'page'
                ? `${err.message} (Retry after ${err.retryAfter} seconds)`
                : `${err.message} Try again in ${formatRetryAfter(err.retryAfter)}.`
              : err.message;
          if (hasProvider) {
            void refreshCapabilities().catch(() => {});
          }
        } else {
          message = err.message;
        }
      } else if (err instanceof Error) {
        message = err.message;
      }
      setApiError(message);
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const isEffectiveDisabled = disabled || isSubmitting;

  if (variant === 'page') {
    return (
      <form onSubmit={handleSubmit} className="new-review-form" noValidate>
        {apiError && (
          <ErrorBanner
            message={apiError}
            onDismiss={() => setApiError(null)}
          />
        )}

        <div className="form-group">
          <label htmlFor={inputId} className="form-label">
            GitHub Pull Request URL <span className="text-danger">*</span>
          </label>
          <div className={`ps-submit-bar ${validationError ? 'has-error' : ''}`}>
            <GitPullRequest size={18} className="ps-submit-icon" aria-hidden="true" />
            <input
              id={inputId}
              type="url"
              inputMode="url"
              className="ps-submit-input"
              placeholder={placeholder}
              value={prUrl}
              onChange={handleUrlChange}
              disabled={isEffectiveDisabled}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? errorId : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="submit"
              className="ps-btn-action"
              disabled={isEffectiveDisabled}
              title={disabled && disabledReason ? disabledReason : undefined}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                  <span>Queuing Review...</span>
                </>
              ) : (
                <>
                  <span>{submitLabel}</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </>
              )}
            </button>
          </div>
          {validationError && (
            <div id={errorId} className="ps-field-error" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{validationError}</span>
            </div>
          )}
        </div>
      </form>
    );
  }

  const heroError = validationError || apiError;

  return (
    <form onSubmit={handleSubmit} className="ps-hero-form" noValidate>
      <label htmlFor={inputId} className="sr-only">
        GitHub Pull Request URL
      </label>
      <div className={`ps-submit-bar ${heroError ? 'has-error' : ''}`}>
        <GitPullRequest size={18} className="ps-submit-icon" aria-hidden="true" />
        <input
          id={inputId}
          type="url"
          inputMode="url"
          className="ps-submit-input"
          placeholder={placeholder}
          value={prUrl}
          onChange={handleUrlChange}
          disabled={isEffectiveDisabled}
          aria-invalid={Boolean(heroError)}
          aria-describedby={heroError ? errorId : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="submit"
          className="ps-btn-action"
          disabled={isEffectiveDisabled}
          title={disabled && disabledReason ? disabledReason : undefined}
        >
          {isSubmitting ? (
            <>
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>Starting...</span>
            </>
          ) : (
            <>
              <span>{submitLabel}</span>
              <ArrowRight size={16} aria-hidden="true" />
            </>
          )}
        </button>
      </div>
      {heroError && (
        <div id={errorId} className="ps-field-error" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{heroError}</span>
        </div>
      )}
    </form>
  );
};
