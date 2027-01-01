import React, { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type { CapabilitiesOut } from '../types/api';
import { CapabilitiesContext } from './capabilitiesStore';

export const CapabilitiesProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [capabilities, setCapabilities] = useState<CapabilitiesOut | null>(null);
  const [isLoadingCapabilities, setIsLoadingCapabilities] = useState<boolean>(true);

  const refreshCapabilities = useCallback(async (): Promise<CapabilitiesOut | null> => {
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
