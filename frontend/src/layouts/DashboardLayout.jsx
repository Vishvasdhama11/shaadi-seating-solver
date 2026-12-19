import React, { useEffect, useState } from 'react';
import {
  Bell,
  CalendarCheck2,
  FileSpreadsheet,
  HeartHandshake,
  LayoutDashboard,
  LogOut,
  Map,
  Menu,
  Moon,
  QrCode,
  Search,
  Settings,
  Sparkles,
  Sun,
  Table2,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

export const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'checkin', label: 'Check-In & QR Desk', icon: QrCode },
  { id: 'guests', label: 'Guests', icon: Users },
  { id: 'families', label: 'Families', icon: HeartHandshake },
  { id: 'tables', label: 'Tables', icon: Table2 },
  { id: 'planner', label: 'Seating Planner', icon: Sparkles },
  { id: 'floorplan', label: 'Floor Plan', icon: Map },
  { id: 'rsvp', label: 'RSVP Management', icon: CalendarCheck2 },
  { id: 'reports', label: 'Reports', icon: FileSpreadsheet },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function DashboardLayout({
  activeTab,
  onNavigate,
  weddingName,
  searchQuery,
  onSearchChange,
  notifications = [],
  children,
}) {
  const { user, logout, isAdmin } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [lightMode, setLightMode] = useState(
    () => localStorage.getItem('shaadi_theme') === 'light'
  );

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
        setNotifOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (lightMode) {
      root.classList.add('theme-light');
      localStorage.setItem('shaadi_theme', 'light');
    } else {
      root.classList.remove('theme-light');
      localStorage.setItem('shaadi_theme', 'dark');
    }
  }, [lightMode]);

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] [background-image:var(--bg-canvas-glow)] text-main lg:flex">
      {/* Mobile/Tablet backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-[var(--border-card)] bg-[var(--bg-sidebar)] transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-card)] px-5 py-4">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-accent">
              AWS Winter Hacks
            </p>
            <h1 className="font-display text-2xl font-bold tracking-tight text-main">
              Shaadi Seating
            </h1>
            <p className="text-[11px] text-sub">Smart Guests. Smarter Seating.</p>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-sub hover:bg-[var(--bg-card-alt)] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-all ${
                  active
                    ? 'bg-[var(--badge-soft)] text-accent font-semibold ring-1 ring-[var(--border-subtle)] shadow-sm'
                    : 'text-sub hover:bg-[var(--bg-card-alt)] hover:text-main'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-sub'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--border-card)] p-4">
          <div className="surface-subcard p-3 text-xs">
            <p className="font-semibold text-accent">Constraint Guard Active</p>
            <p className="mt-1 text-[11px] leading-relaxed text-sub">
              Hard rules enforced on every OR-Tools solve and manual move.
            </p>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="no-print sticky top-0 z-20 border-b border-[var(--border-card)] bg-[var(--bg-sidebar)]/95 px-4 py-3 backdrop-blur-md sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="shrink-0 rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] p-2 text-main hover:border-[var(--accent-gold)] lg:hidden"
                aria-label="Open navigation"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-accent">
                  Active Event
                </p>
                <h2 className="truncate font-display text-lg font-bold text-main sm:text-2xl">
                  {weddingName || 'Kapoor & Verma Royal Shaadi'}
                </h2>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              {/* Desktop Search */}
              <div className="relative hidden w-56 lg:block xl:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
                <input
                  id="global-guest-search-desktop"
                  name="global_guest_search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    onSearchChange(e.target.value);
                    if (activeTab !== 'guests' && e.target.value.trim()) {
                      onNavigate('guests');
                    }
                  }}
                  placeholder="Search guests, families..."
                  aria-label="Global guest search"
                  className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-main placeholder:text-sub focus:border-[var(--accent-gold)] focus:outline-none"
                />
              </div>

              {/* Eye-Comfort Theme Switch */}
              <button
                type="button"
                onClick={() => setLightMode((v) => !v)}
                className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] p-2 text-accent hover:border-[var(--accent-gold)]"
                title={lightMode ? 'Switch to Eye-Comfort Dark Slate' : 'Switch to Eye-Comfort Warm Daylight'}
                aria-label="Toggle eye-comfort theme"
              >
                {lightMode ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              </button>

              {/* Notifications */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className="relative rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] p-2 text-main hover:border-[var(--accent-gold)]"
                  aria-label="Notifications"
                >
                  <Bell className="h-4 w-4 text-accent" />
                  {notifications.length > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-gold)] text-[10px] font-bold text-[var(--accent-gold-ink)]">
                      {Math.min(9, notifications.length)}
                    </span>
                  )}
                </button>
                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-72 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 shadow-2xl sm:w-80">
                    <div className="mb-2 flex items-center justify-between border-b border-[var(--border-card)] pb-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-accent">
                        Notifications
                      </span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-sub hover:text-main"
                      >
                        Close
                      </button>
                    </div>
                    <div className="max-h-64 space-y-2 overflow-y-auto">
                      {notifications.length === 0 ? (
                        <p className="py-4 text-center text-xs text-sub">No notifications yet.</p>
                      ) : (
                        notifications.slice(0, 8).map((n) => (
                          <div key={n.notification_id || n.SK} className="surface-subcard p-2.5 text-xs">
                            <p className="font-semibold text-accent">{n.title}</p>
                            <p className="mt-0.5 text-sub">{n.message}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Admin profile */}
              <div className="hidden items-center gap-2 rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] px-2.5 py-1.5 sm:flex">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-gold)] text-xs font-bold text-[var(--accent-gold-ink)]">
                  {(user?.name || 'A')[0]}
                </div>
                <div className="leading-tight whitespace-nowrap">
                  <p className="text-xs font-semibold text-main">{user?.name?.split(' (')[0]}</p>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-accent">
                    {isAdmin ? 'Admin' : 'Staff'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={logout}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs whitespace-nowrap sm:px-3"
                aria-label="Logout"
              >
                <LogOut className="h-3.5 w-3.5 text-accent" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </div>
          </div>

          {/* Mobile & Tablet Search Bar */}
          <div className="relative mt-2.5 lg:hidden">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
            <input
              id="global-guest-search-mobile"
              name="global_guest_search_mobile"
              type="search"
              value={searchQuery}
              onChange={(e) => {
                onSearchChange(e.target.value);
                if (activeTab !== 'guests' && e.target.value.trim()) {
                  onNavigate('guests');
                }
              }}
              placeholder="Search guests, families..."
              aria-label="Mobile guest search"
              className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-main placeholder:text-sub"
            />
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
