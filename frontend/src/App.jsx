import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { api } from './services/api';
import { DashboardLayout } from './layouts/DashboardLayout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { GuestsPage } from './pages/GuestsPage';
import { FamiliesPage } from './pages/FamiliesPage';
import { TablesPage } from './pages/TablesPage';
import { SeatingPlannerPage } from './pages/SeatingPlannerPage';
import { FloorPlanPage } from './pages/FloorPlanPage';
import { RsvpPage } from './pages/RsvpPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { CheckInPage } from './pages/CheckInPage';
import { GuestInvitePage } from './pages/GuestInvitePage';
import { PublicPassPage } from './pages/PublicPassPage';
import { AlertBanner } from './components/StatusFeedback';

function AuthenticatedApp() {
  const { isAuthenticated, isAdmin, logout } = useAuth();
  const [passToken] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('pass') || '';
  });
  const [guestPortalMode, setGuestPortalMode] = useState(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(new URLSearchParams(window.location.search).get('invite'));
  });
  const [inviteToken] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('invite') || '';
  });
  const [activeTab, setActiveTab] = useState(
    () => sessionStorage.getItem('shaadi_active_tab') || 'overview'
  );
  const [searchQuery, setSearchQuery] = useState('');
  // Persistent filters preserved across page navigation (Overview <-> Guests <-> Families <-> Planner)
  const [focusedFamilyId, setFocusedFamilyId] = useState(
    () => sessionStorage.getItem('shaadi_family_filter') || 'all'
  );
  const [focusedRsvpStatus, setFocusedRsvpStatus] = useState(
    () => sessionStorage.getItem('shaadi_rsvp_filter') || 'all'
  );
  const [focusedTableId, setFocusedTableId] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [guests, setGuests] = useState([]);
  const [families, setFamilies] = useState([]);
  const [tables, setTables] = useState([]);
  const [seatingData, setSeatingData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [optimizing, setOptimizing] = useState(false);
  const [banner, setBanner] = useState(null);

  const handleNavigate = useCallback((tab) => {
    setActiveTab(tab);
    sessionStorage.setItem('shaadi_active_tab', tab);
  }, []);

  const handleFocusFamily = useCallback((familyId) => {
    const val = familyId || 'all';
    setFocusedFamilyId(val);
    sessionStorage.setItem('shaadi_family_filter', val);
  }, []);

  const handleFocusRsvpStatus = useCallback((status) => {
    const val = status || 'all';
    setFocusedRsvpStatus(val);
    sessionStorage.setItem('shaadi_rsvp_filter', val);
  }, []);

  const loadAllData = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const [dash, guestRes, famRes, tableRes, seatRes] = await Promise.all([
        api.getDashboard(),
        api.listGuests(),
        api.listFamilies(),
        api.listTables(),
        api.getCurrentSeating(),
      ]);
      setDashboard(dash);
      setGuests(guestRes.guests || []);
      setFamilies(famRes.families || []);
      setTables(tableRes.tables || []);
      setSeatingData(seatRes);
    } catch (err) {
      if (err.status === 401) {
        logout();
      } else {
        setBanner({ type: 'error', message: err.message || 'Failed to sync with backend API.' });
      }
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, logout]);

  useEffect(() => {
    if (!isAuthenticated) {
      setActiveTab('overview');
      return;
    }
    loadAllData();
  }, [isAuthenticated, loadAllData]);

  if (passToken) {
    return <PublicPassPage token={passToken} />;
  }

  if (guestPortalMode) {
    return (
      <GuestInvitePage
        initialToken={inviteToken}
        onExitGuestPortal={() => {
          setGuestPortalMode(false);
          if (typeof window !== 'undefined' && window.location.search.includes('invite=')) {
            window.history.replaceState({}, document.title, window.location.pathname);
          }
        }}
      />
    );
  }

  if (!isAuthenticated) {
    return <LoginPage onOpenGuestPortal={() => setGuestPortalMode(true)} />;
  }

  const handleQuickOptimize = async () => {
    if (!isAdmin) {
      setBanner({ type: 'warning', message: 'Read-only staff cannot run seating optimization.' });
      return;
    }
    setOptimizing(true);
    setBanner(null);
    try {
      const res = await api.generateSeating({ save_plan: true, trigger: 'dashboard_quick_run' });
      setBanner({
        type: 'success',
        message: `Auto-seating complete! Seated ${res.assignments?.length || 0} confirmed guests (Score ${res.score?.normalized_score}/100).`,
      });
      await loadAllData();
    } catch (err) {
      setBanner({ type: 'error', message: err.message });
    } finally {
      setOptimizing(false);
    }
  };

  return (
    <DashboardLayout
      activeTab={activeTab}
      onNavigate={handleNavigate}
      weddingName={dashboard?.event?.event_name}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      notifications={dashboard?.notifications || []}
    >
      {banner && (
        <div className="mb-5">
          <AlertBanner
            type={banner.type}
            message={banner.message}
            onClose={() => setBanner(null)}
          />
        </div>
      )}

      {activeTab === 'overview' && (
        <OverviewPage
          dashboard={dashboard}
          guests={guests}
          families={families}
          focusedFamilyId={focusedFamilyId}
          onFocusFamily={handleFocusFamily}
          loading={loading}
          isAdmin={isAdmin}
          onNavigate={handleNavigate}
          onQuickOptimize={handleQuickOptimize}
          onRefresh={loadAllData}
          optimizing={optimizing}
        />
      )}
      {activeTab === 'checkin' && (
        <CheckInPage
          guests={guests}
          families={families}
          tables={tables}
          capacityRequests={dashboard?.capacity_requests || []}
          recentCheckins={dashboard?.recent_checkins || []}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'guests' && (
        <GuestsPage
          guests={guests}
          families={families}
          globalSearch={searchQuery}
          familyFilter={focusedFamilyId}
          onFamilyFilterChange={handleFocusFamily}
          rsvpFilter={focusedRsvpStatus}
          onRsvpFilterChange={handleFocusRsvpStatus}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'families' && (
        <FamiliesPage
          families={families}
          guests={guests}
          tables={tables}
          conflictPairs={dashboard?.event?.conflict_pairs || []}
          focusedFamilyId={focusedFamilyId}
          onFocusFamily={handleFocusFamily}
          onNavigate={handleNavigate}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'tables' && (
        <TablesPage
          tables={tables}
          guests={guests}
          families={families}
          conflictPairs={dashboard?.event?.conflict_pairs || []}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
          onNavigate={handleNavigate}
        />
      )}
      {activeTab === 'planner' && (
        <SeatingPlannerPage
          guests={guests}
          families={families}
          tables={tables}
          conflictPairs={dashboard?.event?.conflict_pairs || []}
          focusedFamilyId={focusedFamilyId}
          onFocusFamily={handleFocusFamily}
          seatingData={seatingData}
          loading={loading}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'floorplan' && (
        <FloorPlanPage
          tables={tables}
          guests={guests}
          families={families}
          conflictPairs={dashboard?.event?.conflict_pairs || []}
          focusedTableId={focusedTableId}
          onSelectTableFocus={setFocusedTableId}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'rsvp' && (
        <RsvpPage
          guests={guests}
          families={families}
          tables={tables}
          isAdmin={isAdmin}
          onNavigate={handleNavigate}
          onFocusTable={setFocusedTableId}
          onRefresh={loadAllData}
        />
      )}
      {activeTab === 'reports' && <ReportsPage />}
      {activeTab === 'settings' && (
        <SettingsPage
          guests={guests}
          initialSettings={dashboard?.event}
          initialAuditLogs={dashboard?.audit_logs || []}
          isAdmin={isAdmin}
          onRefresh={loadAllData}
        />
      )}
    </DashboardLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AuthenticatedApp />
    </AuthProvider>
  );
}
