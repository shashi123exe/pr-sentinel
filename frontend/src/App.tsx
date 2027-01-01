import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CapabilitiesProvider } from './context/CapabilitiesContext';
import { useCapabilities } from './context/capabilitiesStore';
import { AppLayout } from './components/layout/AppLayout';
import { Dashboard } from './pages/Dashboard';
import { PublicWorkspace } from './pages/PublicWorkspace';
import { NewReview } from './pages/NewReview';
import { ReviewDetail } from './pages/ReviewDetail';
import { ReviewFiles } from './pages/ReviewFiles';
import { History } from './pages/History';
import { Settings } from './pages/Settings';

const HomeRoute: React.FC = () => {
  const {
    hasProvider,
    capabilities,
    isLoadingCapabilities,
    isPublicDemoMode,
    refreshCapabilities,
  } = useCapabilities();

  if (hasProvider && isLoadingCapabilities) {
    return (
      <div className="ps-workspace-loading" role="status" aria-label="Loading workspace">
        <div className="ps-hero">
          <div className="ps-hero-main">
            <div className="skeleton" style={{ height: '58px', width: '78%', marginBottom: '14px' }} />
            <div className="skeleton" style={{ height: '24px', width: '66%', marginBottom: '26px' }} />
            <div className="skeleton" style={{ height: '58px', width: '100%', maxWidth: '670px', marginBottom: '14px' }} />
            <div className="skeleton" style={{ height: '18px', width: '240px' }} />
          </div>
          <div className="ps-hero-art" aria-hidden="true">
            <div className="skeleton" style={{ width: '420px', height: '300px', borderRadius: '12px' }} />
          </div>
        </div>
        <hr className="ps-divider" />
        <div className="ps-example-card ps-example-skeleton">
          <div className="skeleton" style={{ height: '20px', width: '26%' }} />
          <div className="skeleton" style={{ height: '24px', width: '48%' }} />
          <div className="skeleton" style={{ height: '170px', width: '100%' }} />
        </div>
      </div>
    );
  }

  if (hasProvider && !isLoadingCapabilities && capabilities === null) {
    return (
      <div className="ps-capabilities-error" role="alert">
        <h2>Unable to reach PR Sentinel API</h2>
        <p>
          Check your connection or retry verifying server capabilities before continuing.
        </p>
        <button
          type="button"
          className="ps-btn-action"
          onClick={() => {
            void refreshCapabilities();
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  if (isPublicDemoMode) {
    return <PublicWorkspace />;
  }

  return <Dashboard />;
};

function App() {
  return (
    <BrowserRouter>
      <CapabilitiesProvider>
        <AppLayout>
          <Routes>
            <Route path="/" element={<HomeRoute />} />
            <Route path="/new" element={<NewReview />} />
            <Route path="/reviews/:id" element={<ReviewDetail />} />
            <Route path="/reviews/:id/files" element={<ReviewFiles />} />
            <Route path="/history" element={<History />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AppLayout>
      </CapabilitiesProvider>
    </BrowserRouter>
  );
}

export default App;
