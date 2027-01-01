import { createContext, useContext } from 'react';
import type { CapabilitiesOut } from '../types/api';

export interface CapabilitiesContextValue {
  hasProvider: boolean;
  capabilities: CapabilitiesOut | null;
  isLoadingCapabilities: boolean;
  isPublicDemoMode: boolean;
  isAdmin: boolean;
  refreshCapabilities: () => Promise<CapabilitiesOut | null>;
}

const defaultFallbackValue: CapabilitiesContextValue = {
  hasProvider: false,
  capabilities: null,
  isLoadingCapabilities: false,
  isPublicDemoMode: false,
  isAdmin: true,
  refreshCapabilities: async () => null,
};

export const CapabilitiesContext =
  createContext<CapabilitiesContextValue>(defaultFallbackValue);

export function useCapabilities(): CapabilitiesContextValue {
  return useContext(CapabilitiesContext);
}
