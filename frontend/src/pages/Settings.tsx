import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Lock,
  LogOut,
  RefreshCw,
  ScanSearch,
  SlidersHorizontal,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useCapabilities } from '../context/capabilitiesStore';
import type { Category, SettingsOut, SettingsUpdate } from '../types/api';
import { ALL_CATEGORIES } from '../types/api';
import { formatCategoryDisplay } from '../utils/reviewWorkspace';
import { ErrorBanner } from '../components/common/ErrorBanner';
import { Skeleton } from '../components/common/Skeleton';

type SettingsSectionId = 'limits' | 'categories' | 'model' | 'access';

function sameCategories(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

export const Settings: React.FC = () => {
  const { hasProvider, isLoadingCapabilities, isPublicDemoMode, isAdmin } =
    useCapabilities();
  const canAccessSettings =
    !hasProvider || (!isLoadingCapabilities && (!isPublicDemoMode || isAdmin));

  const [initialSettings, setInitialSettings] = useState<SettingsOut | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('limits');

  // Draft form state
  const [maxFiles, setMaxFiles] = useState<string>('50');
  const [maxDiffBytes, setMaxDiffBytes] = useState<string>('200000');
  const [minConfidence, setMinConfidence] = useState<number>(0.7);
  const [geminiModel, setGeminiModel] = useState<string>('');
  const [enabledCategories, setEnabledCategories] = useState<string[]>([...ALL_CATEGORIES]);

  // UI state
  const [isLoading, setIsLoading] = useState<boolean>(canAccessSettings);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [reloadTrigger, setReloadTrigger] = useState<number>(0);

  // Private mode token management state
  const [sessionToken, setSessionToken] = useState<string>(() => apiClient.getAccessToken() || '');
  const [rememberDevice, setRememberDevice] = useState<boolean>(() => apiClient.isDeviceRemembered());
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);

  const maxFilesRef = useRef<HTMLInputElement | null>(null);
  const maxDiffBytesRef = useRef<HTMLInputElement | null>(null);
  const minConfidenceRef = useRef<HTMLInputElement | null>(null);
  const categoriesRef = useRef<HTMLDivElement | null>(null);
  const loadGenRef = useRef(0);

  useEffect(() => {
    const handleTokenUpdated = () => {
      setSessionToken(apiClient.getAccessToken() || '');
      setRememberDevice(apiClient.isDeviceRemembered());
      setReloadTrigger((prev) => prev + 1);
    };
    const handleAdminLogout = () => {
      loadGenRef.current += 1;
      setSessionToken('');
      setRememberDevice(false);
      setInitialSettings(null);
      setSuccessMessage(null);
      setErrorMessage(null);
      setValidationErrors({});
      setTokenMessage(null);
    };

    window.addEventListener('pr-sentinel:token-updated', handleTokenUpdated);
    window.addEventListener('pr-sentinel:admin-logout', handleAdminLogout);
    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleTokenUpdated);
      window.removeEventListener('pr-sentinel:admin-logout', handleAdminLogout);
    };
  }, []);

  useEffect(() => {
    if (!canAccessSettings) {
      return;
    }

    const gen = ++loadGenRef.current;

    apiClient
      .getSettings()
      .then((data) => {
        if (gen !== loadGenRef.current) return;
        setInitialSettings(data);
        setMaxFiles(String(data.max_files));
        setMaxDiffBytes(String(data.max_diff_bytes));
        setMinConfidence(data.min_confidence);
        setGeminiModel(data.gemini_model || '');
        setEnabledCategories(data.enabled_categories || [...ALL_CATEGORIES]);
        setValidationErrors({});
        setErrorMessage(null);
      })
      .catch((err) => {
        if (gen !== loadGenRef.current) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to retrieve application settings.'
        );
      })
      .finally(() => {
        if (gen === loadGenRef.current) {
          setIsLoading(false);
        }
      });
  }, [reloadTrigger, canAccessSettings]);

  const isDirty = useMemo(() => {
    if (!initialSettings) return false;
    const parsedFiles = Number(maxFiles);
    const parsedBytes = Number(maxDiffBytes);
    return (
      parsedFiles !== initialSettings.max_files ||
      parsedBytes !== initialSettings.max_diff_bytes ||
      Math.abs(minConfidence - initialSettings.min_confidence) > 0.0001 ||
      geminiModel.trim() !== (initialSettings.gemini_model || '').trim() ||
      !sameCategories(enabledCategories, initialSettings.enabled_categories || [...ALL_CATEGORIES])
    );
  }, [initialSettings, maxFiles, maxDiffBytes, minConfidence, geminiModel, enabledCategories]);

  // Preserve valid unknown categories returned by backend
  const displayedCategories = useMemo(() => {
    const set = new Set<string>(ALL_CATEGORIES);
    for (const cat of initialSettings?.enabled_categories || []) {
      set.add(cat);
    }
    for (const cat of enabledCategories) {
      set.add(cat);
    }
    return Array.from(set);
  }, [initialSettings, enabledCategories]);

  const handleReload = () => {
    setIsLoading(true);
    setSuccessMessage(null);
    setErrorMessage(null);
    setReloadTrigger((prev) => prev + 1);
  };

  const handleCategoryToggle = (category: string) => {
    setSuccessMessage(null);
    setEnabledCategories((prev) =>
      prev.includes(category)
        ? prev.filter((c) => c !== category)
        : [...prev, category]
    );
    if (validationErrors.categories) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next.categories;
        return next;
      });
    }
  };

  const handleDiscard = () => {
    if (!initialSettings) return;
    setMaxFiles(String(initialSettings.max_files));
    setMaxDiffBytes(String(initialSettings.max_diff_bytes));
    setMinConfidence(initialSettings.min_confidence);
    setGeminiModel(initialSettings.gemini_model || '');
    setEnabledCategories(initialSettings.enabled_categories || [...ALL_CATEGORIES]);
    setValidationErrors({});
    setSuccessMessage(null);
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setSuccessMessage(null);
    setErrorMessage(null);

    const parsedFiles = Number(maxFiles);
    const parsedBytes = Number(maxDiffBytes);
    const errors: Record<string, string> = {};

    if (!Number.isInteger(parsedFiles) || parsedFiles < 1 || parsedFiles > 200) {
      errors.maxFiles = 'Choose a whole number from 1 to 200.';
    }
    if (!Number.isInteger(parsedBytes) || parsedBytes < 10000 || parsedBytes > 5000000) {
      errors.maxDiffBytes = 'Enter a whole number from 10,000 to 5,000,000 bytes.';
    }
    if (!Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) {
      errors.minConfidence = 'Confidence threshold must be between 0% and 100%.';
    }
    if (enabledCategories.length === 0) {
      errors.categories = 'Select at least one review category.';
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      if (errors.maxFiles) maxFilesRef.current?.focus();
      else if (errors.maxDiffBytes) maxDiffBytesRef.current?.focus();
      else if (errors.minConfidence) minConfidenceRef.current?.focus();
      else if (errors.categories) categoriesRef.current?.focus();
      return;
    }
    setValidationErrors({});

    setIsSaving(true);
    try {
      const payload: SettingsUpdate = {
        max_files: parsedFiles,
        max_diff_bytes: parsedBytes,
        min_confidence: Number(minConfidence.toFixed(2)),
        enabled_categories: enabledCategories as Category[],
        gemini_model: geminiModel.trim(),
      };

      const updated = await apiClient.updateSettings(payload);
      setInitialSettings(updated);
      setMaxFiles(String(updated.max_files));
      setMaxDiffBytes(String(updated.max_diff_bytes));
      setMinConfidence(updated.min_confidence);
      setGeminiModel(updated.gemini_model || '');
      setEnabledCategories(updated.enabled_categories || [...ALL_CATEGORIES]);
      setSuccessMessage('Application analysis settings successfully updated.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update application settings.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleLogout = () => {
    loadGenRef.current += 1;
    apiClient.clearAccessToken();
    setSessionToken('');
    setRememberDevice(false);
    setInitialSettings(null);
    setTokenMessage('Logged out. Access token cleared from all browser storage.');
    if (hasProvider && isPublicDemoMode) {
      window.dispatchEvent(new CustomEvent('pr-sentinel:admin-logout'));
    } else {
      window.dispatchEvent(new CustomEvent('pr-sentinel:unauthorized'));
      setReloadTrigger((prev) => prev + 1);
    }
  };

  const scrollToSection = (sectionId: SettingsSectionId) => {
    setActiveSection(sectionId);
    const el = document.getElementById(`settings-section-${sectionId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.focus({ preventScroll: true });
    }
  };

  if (hasProvider && isLoadingCapabilities) {
    return (
      <div className="ps-settings-page">
        <Skeleton width="220px" height="34px" className="mb-2" />
        <Skeleton width="360px" height="20px" className="mb-6" />
        <Skeleton width="100%" height="260px" />
      </div>
    );
  }

  if (hasProvider && isPublicDemoMode && !isAdmin) {
    return (
      <div className="ps-settings-page">
        <div className="ps-settings-header">
          <div>
            <h1 className="ps-settings-title">Settings</h1>
            <p className="ps-settings-subtitle">
              Global analysis configuration is restricted to administrators.
            </p>
          </div>
        </div>

        <div className="ps-settings-gate-card" data-testid="settings-admin-required">
          <div className="ps-dialog-icon-badge mb-3" aria-hidden="true">
            <Lock size={19} />
          </div>
          <h2 className="ps-settings-section-title mb-2">Administrator sign-in required</h2>
          <p className="ps-settings-help mb-4">
            Public visitors can browse published examples and submit supported public pull requests without an access token.
            Sign in with the administrator token to view or change global settings.
          </p>
          <button
            type="button"
            className="ps-btn-action"
            onClick={() => window.dispatchEvent(new CustomEvent('pr-sentinel:open-admin-signin'))}
          >
            Sign in as administrator
          </button>
        </div>
      </div>
    );
  }

  if (!initialSettings && !errorMessage) {
    return (
      <div className="ps-settings-page">
        <Skeleton width="220px" height="34px" className="mb-2" />
        <Skeleton width="360px" height="20px" className="mb-6" />
        <Skeleton width="100%" height="320px" />
      </div>
    );
  }

  const confidencePercent = Number.isFinite(minConfidence)
    ? Math.round(minConfidence * 100)
    : 0;

  const navItems: Array<{ id: SettingsSectionId; label: string; icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }> }> = [
    { id: 'limits', label: 'Analysis limits', icon: SlidersHorizontal },
    { id: 'categories', label: 'Categories', icon: ScanSearch },
    { id: 'model', label: 'Review model', icon: Cpu },
    { id: 'access', label: 'Admin access', icon: Lock },
  ];

  return (
    <div className="ps-settings-page" data-testid="settings-page">
      <div className="ps-settings-header">
        <div>
          <h1 className="ps-settings-title">Settings</h1>
          <p className="ps-settings-subtitle">
            Manage how PR Sentinel reviews pull requests.
          </p>
        </div>
        <button
          type="button"
          className="ps-hist-refresh-btn"
          onClick={handleReload}
          disabled={isLoading || isSaving}
          aria-label="Reload settings"
        >
          <RefreshCw
            size={15}
            className={isLoading ? 'animate-spin' : ''}
            aria-hidden="true"
          />
          <span>Reload</span>
        </button>
      </div>

      <hr className="ps-settings-top-rule" />

      {successMessage && (
        <div className="ps-settings-alert is-success mb-4" role="status">
          <CheckCircle2 size={17} aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="mb-4">
          <ErrorBanner message={errorMessage} onDismiss={() => setErrorMessage(null)} />
        </div>
      )}

      <div className="ps-settings-layout">
        <nav className="ps-settings-rail" aria-label="Settings sections">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`ps-settings-rail-link ${active ? 'is-active' : ''}`}
                aria-current={active ? 'location' : undefined}
                onClick={() => scrollToSection(item.id)}
              >
                <Icon size={16} aria-hidden={true} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <form className="ps-settings-form" onSubmit={handleSubmit} noValidate>
          {/* Analysis limits */}
          <section
            id="settings-section-limits"
            tabIndex={-1}
            className="ps-settings-section"
            aria-labelledby="settings-heading-limits"
          >
            <h2 id="settings-heading-limits" className="ps-settings-section-title">
              Analysis limits
            </h2>

            <div className="ps-settings-row">
              <div className="ps-settings-row-info">
                <label htmlFor="max-files-input" className="ps-settings-label">
                  Maximum files per PR
                </label>
                <p className="ps-settings-help">Choose a value from 1 to 200.</p>
                {validationErrors.maxFiles && (
                  <p className="ps-settings-error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{validationErrors.maxFiles}</span>
                  </p>
                )}
              </div>
              <div className="ps-settings-unit-input">
                <input
                  ref={maxFilesRef}
                  id="max-files-input"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  className="ps-settings-num-field"
                  value={maxFiles}
                  onChange={(e) => {
                    setSuccessMessage(null);
                    setMaxFiles(e.target.value);
                  }}
                  disabled={isSaving}
                  aria-invalid={Boolean(validationErrors.maxFiles)}
                />
                <span className="ps-settings-unit">files</span>
              </div>
            </div>

            <div className="ps-settings-row">
              <div className="ps-settings-row-info">
                <label htmlFor="max-diff-bytes-input" className="ps-settings-label">
                  Maximum diff size
                </label>
                <p className="ps-settings-help">Enter 10,000 to 5,000,000 bytes.</p>
                {validationErrors.maxDiffBytes && (
                  <p className="ps-settings-error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{validationErrors.maxDiffBytes}</span>
                  </p>
                )}
              </div>
              <div className="ps-settings-unit-input">
                <input
                  ref={maxDiffBytesRef}
                  id="max-diff-bytes-input"
                  type="number"
                  min={10000}
                  max={5000000}
                  step={1000}
                  className="ps-settings-num-field"
                  value={maxDiffBytes}
                  onChange={(e) => {
                    setSuccessMessage(null);
                    setMaxDiffBytes(e.target.value);
                  }}
                  disabled={isSaving}
                  aria-invalid={Boolean(validationErrors.maxDiffBytes)}
                />
                <span className="ps-settings-unit">bytes</span>
              </div>
            </div>

            <div className="ps-settings-row">
              <div className="ps-settings-row-info">
                <label htmlFor="min-confidence-input" className="ps-settings-label">
                  Minimum confidence
                </label>
                <p className="ps-settings-help">
                  Filter out findings below this confidence level.
                </p>
                {validationErrors.minConfidence && (
                  <p className="ps-settings-error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{validationErrors.minConfidence}</span>
                  </p>
                )}
              </div>
              <div className="ps-settings-confidence-ctrl">
                <input
                  ref={minConfidenceRef}
                  id="min-confidence-input"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  className="ps-settings-range"
                  value={Number.isFinite(minConfidence) ? minConfidence : 0}
                  onChange={(e) => {
                    setSuccessMessage(null);
                    setMinConfidence(parseFloat(e.target.value));
                  }}
                  disabled={isSaving}
                />
                <div className="ps-settings-unit-input is-percent">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={5}
                    aria-label="Minimum confidence percent"
                    className="ps-settings-num-field"
                    value={confidencePercent}
                    onChange={(e) => {
                      setSuccessMessage(null);
                      const val = parseFloat(e.target.value);
                      if (Number.isFinite(val)) {
                        setMinConfidence(Math.min(1, Math.max(0, val / 100)));
                      }
                    }}
                    disabled={isSaving}
                  />
                  <span className="ps-settings-unit">%</span>
                </div>
              </div>
            </div>
          </section>

          <hr className="ps-settings-rule" />

          {/* Review categories */}
          <section
            id="settings-section-categories"
            tabIndex={-1}
            className="ps-settings-section"
            aria-labelledby="settings-heading-categories"
          >
            <div className="ps-settings-section-head">
              <h2 id="settings-heading-categories" className="ps-settings-section-title">
                Review categories
              </h2>
              <span className="ps-settings-selected-count" data-testid="categories-selected-count">
                {enabledCategories.length} selected
              </span>
            </div>

            {validationErrors.categories && (
              <p className="ps-settings-error mb-3" role="alert">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{validationErrors.categories}</span>
              </p>
            )}

            <div
              ref={categoriesRef}
              tabIndex={-1}
              className="ps-settings-cat-grid"
            >
              {displayedCategories.map((cat) => {
                const isChecked = enabledCategories.includes(cat);
                return (
                  <label key={cat} className="ps-settings-cat-item">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => handleCategoryToggle(cat)}
                      disabled={isSaving}
                    />
                    <span>{formatCategoryDisplay(cat)}</span>
                  </label>
                );
              })}
            </div>
          </section>

          <hr className="ps-settings-rule" />

          {/* Review model */}
          <section
            id="settings-section-model"
            tabIndex={-1}
            className="ps-settings-section"
            aria-labelledby="settings-heading-model"
          >
            <h2 id="settings-heading-model" className="ps-settings-section-title">
              Review model
            </h2>

            <div className="ps-settings-row">
              <div className="ps-settings-row-info">
                <label htmlFor="gemini-model-input" className="ps-settings-label">
                  Gemini model ID
                </label>
                <p className="ps-settings-help">
                  Leave blank to use the server default. Changing this does not enable public AI or override fixed public quotas.
                </p>
              </div>
              <input
                id="gemini-model-input"
                type="text"
                className="ps-settings-text-field font-mono"
                placeholder="Server default"
                value={geminiModel}
                onChange={(e) => {
                  setSuccessMessage(null);
                  setGeminiModel(e.target.value);
                }}
                disabled={isSaving}
              />
            </div>
          </section>

          <hr className="ps-settings-rule" />

          {/* Admin access */}
          <section
            id="settings-section-access"
            tabIndex={-1}
            className="ps-settings-section"
            aria-labelledby="settings-heading-access"
            data-testid="access-token-card"
          >
            <div className="ps-settings-access-head">
              <div>
                <h2 id="settings-heading-access" className="ps-settings-section-title">
                  Admin access
                </h2>
                <p className="ps-settings-help">
                  {hasProvider && isPublicDemoMode
                    ? "You're signed in as an administrator."
                    : 'Manage your API access token for this private deployment.'}
                </p>
              </div>

              {(isAdmin || sessionToken) && (
                <button
                  type="button"
                  className="ps-hist-refresh-btn"
                  onClick={handleLogout}
                  data-testid="logout-btn"
                >
                  <LogOut size={15} aria-hidden="true" />
                  <span>Log out</span>
                </button>
              )}
            </div>

            {(!hasProvider || !isPublicDemoMode) && (
              <div className="ps-settings-private-token">
                <label htmlFor="session-token-input" className="ps-settings-label">
                  Bearer Access Token
                </label>
                <div className="ps-settings-token-row">
                  <input
                    id="session-token-input"
                    type="password"
                    className="ps-settings-text-field font-mono"
                    placeholder="Enter shared access token..."
                    value={sessionToken}
                    onChange={(e) => {
                      setSessionToken(e.target.value);
                      setTokenMessage(null);
                    }}
                  />
                  <button
                    type="button"
                    className="ps-dialog-cancel-btn"
                    onClick={() => {
                      apiClient.setAccessToken(sessionToken, rememberDevice);
                      setTokenMessage(
                        sessionToken
                          ? rememberDevice
                            ? 'Access token saved and remembered on this device.'
                            : 'Access token saved for this browser session.'
                          : 'Token cleared.'
                      );
                      window.dispatchEvent(new CustomEvent('pr-sentinel:token-updated'));
                      setReloadTrigger((prev) => prev + 1);
                    }}
                  >
                    Save Token
                  </button>
                </div>

                <label className="ps-signin-remember mt-2">
                  <input
                    id="settings-remember-device"
                    type="checkbox"
                    checked={rememberDevice}
                    onChange={(e) => setRememberDevice(e.target.checked)}
                    data-testid="settings-remember-device-checkbox"
                  />
                  <span>Remember this device (localStorage survives browser restarts)</span>
                </label>

                <p className="ps-settings-help mt-1">
                  Persistent storage increases XSS exposure compared to tab-scoped sessionStorage.
                </p>
              </div>
            )}

            {tokenMessage && (
              <p className="ps-settings-help mt-2" role="status">
                {tokenMessage}
              </p>
            )}
          </section>

          <hr className="ps-settings-rule" />

          {/* Save / Discard Action Bar */}
          <div className="ps-settings-action-bar">
            <div className="ps-settings-dirty-state">
              {isDirty ? (
                <span className="ps-dirty-indicator" data-testid="settings-unsaved-indicator">
                  <span className="ps-dirty-ring" aria-hidden="true" />
                  <span>Unsaved changes</span>
                </span>
              ) : (
                <span className="ps-settings-help">All changes saved.</span>
              )}
            </div>

            <div className="ps-settings-action-btns">
              <button
                type="button"
                className="ps-dialog-cancel-btn"
                onClick={handleDiscard}
                disabled={isSaving || !isDirty}
              >
                Discard changes
              </button>
              <button
                type="submit"
                className="ps-btn-action"
                disabled={isSaving || !isDirty}
              >
                {isSaving ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
