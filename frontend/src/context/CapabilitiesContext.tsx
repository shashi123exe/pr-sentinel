import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { CapabilitiesOut } from '../types/api';
import { CapabilitiesContext } from './capabilitiesStore';

const MIN_REFRESH_DELAY_MS = 1000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const RESET_BUFFER_MS = 250;
const FOCUS_THROTTLE_MS = 2000;

export const CapabilitiesProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [capabilities, setCapabilities] = useState<CapabilitiesOut | null>(null);
  const [isLoadingCapabilities, setIsLoadingCapabilities] = useState<boolean>(true);
  const cooldownTimerRef = useRef<number | null>(null);
  const lastRefreshAtRef = useRef<number>(0);

  const clearCooldownTimer = useCallback(() => {
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  }, []);

  const refreshCapabilities = useCallback(async (): Promise<CapabilitiesOut | null> => {
    lastRefreshAtRef.current = Date.now();
    try {
      const hadToken = Boolean(apiClient.getAccessToken());
      const data = await apiClient.getCapabilities({ includeAuth: hadToken });
      // Do not keep or inject unverified/stale stored tokens in public visitor mode
      if (data.public_demo_mode && !data.authenticated_admin && hadToken) {
        apiClient.clearAccessToken();
      }
      setCapabilities(data);
      setIsLoadingCapabilities(false);
      return data;
    } catch {
      setIsLoadingCapabilities(false);
      return null;
    }
  }, []);

  useEffect(() => {
    const loadInitial = async () => {
      await refreshCapabilities();
    };
    void loadInitial();

    const handleRefresh = () => {
      void refreshCapabilities();
    };

    window.addEventListener('pr-sentinel:token-updated', handleRefresh);
    window.addEventListener('pr-sentinel:unauthorized', handleRefresh);
    window.addEventListener('pr-sentinel:admin-logout', handleRefresh);

    return () => {
      window.removeEventListener('pr-sentinel:token-updated', handleRefresh);
      window.removeEventListener('pr-sentinel:unauthorized', handleRefresh);
      window.removeEventListener('pr-sentinel:admin-logout', handleRefresh);
    };
  }, [refreshCapabilities]);

  const isPublicDemoMode = Boolean(capabilities?.public_demo_mode);
  // Fail-closed inside provider: admin privileges require verified server state
  const isAdmin = Boolean(
    !isLoadingCapabilities &&
      capabilities &&
      (!capabilities.public_demo_mode || capabilities.authenticated_admin)
  );

  // Automatic cooldown recovery: schedule a single timer to refresh capabilities
  // right after the public GitHub cooldown deadline, plus focus/visibility catch-up.
  useEffect(() => {
    clearCooldownTimer();
    const inPublicCooldown = Boolean(
      capabilities?.public_demo_mode &&
        !isAdmin &&
        capabilities.public_github_rate_limited
    );
    if (!inPublicCooldown) {
      return undefined;
    }

    const computeDelayMs = (): number => {
      const resetIso = capabilities?.public_github_reset_at;
      if (resetIso) {
        const parsedMs = Date.parse(resetIso);
        if (Number.isFinite(parsedMs)) {
          return Math.min(
            MAX_TIMEOUT_MS,
            Math.max(MIN_REFRESH_DELAY_MS, parsedMs - Date.now() + RESET_BUFFER_MS)
          );
        }
      }
      const retrySecs = capabilities?.public_github_retry_after_seconds;
      if (typeof retrySecs === 'number' && Number.isFinite(retrySecs) && retrySecs > 0) {
        return Math.min(
          MAX_TIMEOUT_MS,
          Math.max(MIN_REFRESH_DELAY_MS, Math.ceil(retrySecs) * 1000 + RESET_BUFFER_MS)
        );
      }
      return 60_000;
    };

    cooldownTimerRef.current = window.setTimeout(() => {
      cooldownTimerRef.current = null;
      void refreshCapabilities();
    }, computeDelayMs());

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRefreshAtRef.current < FOCUS_THROTTLE_MS) return;
      const resetIso = capabilities?.public_github_reset_at;
      if (resetIso) {
        const parsedMs = Date.parse(resetIso);
        if (Number.isFinite(parsedMs) && Date.now() >= parsedMs) {
          clearCooldownTimer();
          void refreshCapabilities();
        }
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      clearCooldownTimer();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [
    capabilities?.public_demo_mode,
    capabilities?.public_github_rate_limited,
    capabilities?.public_github_reset_at,
    capabilities?.public_github_retry_after_seconds,
    isAdmin,
    clearCooldownTimer,
    refreshCapabilities,
  ]);

  return (
    <CapabilitiesContext.Provider
      value={{
        hasProvider: true,
        capabilities,
        isLoadingCapabilities,
        isPublicDemoMode,
        isAdmin,
        refreshCapabilities,
      }}
    >
      {children}
    </CapabilitiesContext.Provider>
  );
};
