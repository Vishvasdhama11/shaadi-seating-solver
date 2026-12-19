import React, { useEffect, useMemo, useState } from 'react';
import {
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner } from '../components/StatusFeedback';
import { StaffManagementCard } from '../components/StaffManagementCard';

const DEFAULT_WEIGHTS = {
  family_together: 100,
  guest_preferences: 40,
  stability: 35,
  balance: 15,
};

const WEIGHT_PRESETS = [
  { id: 'balanced', label: 'Balanced Wedding', weights: { family_together: 100, guest_preferences: 40, stability: 35, balance: 15 } },
  { id: 'family', label: 'Family First', weights: { family_together: 180, guest_preferences: 40, stability: 25, balance: 10 } },
  { id: 'stability', label: 'Minimal Seat Moves', weights: { family_together: 80, guest_preferences: 35, stability: 180, balance: 10 } },
  { id: 'comfort', label: 'Comfort & Balance', weights: { family_together: 90, guest_preferences: 120, stability: 35, balance: 60 } },
];

export function SettingsPage({
  guests,
  initialSettings = null,
  initialAuditLogs = [],
  isAdmin,
  onRefresh,
}) {
  const { user } = useAuth();
  const [settings, setSettings] = useState(
    () =>
      initialSettings || {
        event_name: 'Kapoor & Verma Royal Shaadi',
        event_date: '2026-12-20',
        venue_name: 'Grand Durbar Ballroom, Udaipur Palace',
        conflict_pairs: null,
        weights: DEFAULT_WEIGHTS,
      }
  );
  const [auditLogs, setAuditLogs] = useState(initialAuditLogs);
  const [loadingPage, setLoadingPage] = useState(!initialSettings);
  const [guestSearch, setGuestSearch] = useState('');
  const [guestA, setGuestA] = useState('');
  const [guestB, setGuestB] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const loadSettings = async () => {
    if (!settings) setLoadingPage(true);
    try {
      const data = await api.getSettings();
      if (data?.settings) {
        setSettings(data.settings);
      }
      setAuditLogs(data?.audit_logs || []);
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load settings.' });
    } finally {
      setLoadingPage(false);
    }
  };

  useEffect(() => {
    loadSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const guestName = (gid) => guests.find((g) => g.guest_id === gid)?.full_name || gid;

  const selectableGuests = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    if (!q) return guests;
    return guests.filter((g) =>
      `${g.full_name} ${g.family_id} ${g.relationship}`.toLowerCase().includes(q)
    );
  }, [guests, guestSearch]);

  const persistSettings = async (nextSettings, msg) => {
    setBusy(true);
    setFeedback(null);
    try {
      const payload = {
        event_name: nextSettings.event_name,
        event_date: nextSettings.event_date,
        venue_name: nextSettings.venue_name,
        weights: nextSettings.weights || DEFAULT_WEIGHTS,
      };
      if (Array.isArray(nextSettings.conflict_pairs)) {
        payload.conflict_pairs = nextSettings.conflict_pairs;
      }
      const updated = await api.updateSettings(payload);
      setSettings(updated);
      setFeedback({ type: 'success', message: msg });
      await onRefresh();
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleAddConflict = async () => {
    if (!guestA || !guestB || guestA === guestB) {
      setFeedback({ type: 'warning', message: 'Please select two different guests.' });
      return;
    }
    const existing = settings.conflict_pairs || [];
    const existsAlready = existing.some(
      (p) => (p[0] === guestA && p[1] === guestB) || (p[0] === guestB && p[1] === guestA)
    );
    if (existsAlready) {
      setFeedback({ type: 'warning', message: 'This conflict pair is already configured.' });
      return;
    }
    const next = { ...settings, conflict_pairs: [...existing, [guestA, guestB]] };
    setGuestA('');
    setGuestB('');
    await persistSettings(next, 'Added conflict pair and saved.');
  };

  const handleRemoveConflict = async (idx) => {
    const next = {
      ...settings,
      conflict_pairs: (settings.conflict_pairs || []).filter((_, i) => i !== idx),
    };
    await persistSettings(next, 'Removed conflict pair and saved.');
  };

  const handleApplyPreset = (preset) => {
    setSettings((prev) => ({
      ...prev,
      weights: { ...preset.weights },
    }));
    setFeedback({
      type: 'info',
      message: `Applied "${preset.label}" weight preset. Click "Save Settings" to persist.`,
    });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    await persistSettings(settings, 'Settings and constraint weights saved.');
  };

  if (loadingPage) {
    return <LoadingSpinner label="Loading settings & security profile..." />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">
            Settings, Constraints &amp; Security
          </h3>
          <p className="text-sm text-sub">
            Configure wedding metadata, hard conflict pairs, soft-constraint weights, and review RBAC audit logs.
          </p>
        </div>
        <button
          type="button"
          onClick={loadSettings}
          disabled={busy}
          className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5 text-accent" />
          Refresh Settings
        </button>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {/* Admin Profile & Security Settings Summary */}
      <div className="surface-panel grid grid-cols-1 gap-4 p-5 md:grid-cols-3">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-[var(--badge-soft)] p-2.5">
            <UserCheck className="h-5 w-5 text-accent" />
          </div>
          <div className="min-w-0 text-xs">
            <p className="font-bold uppercase tracking-wider text-accent">
              {isAdmin ? 'Admin Profile' : 'Event Staff Profile'}
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-main">{user?.name}</p>
            <p className="truncate text-sub">{user?.email}</p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-emerald-500/15 p-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
          </div>
          <div className="text-xs">
            <p className="font-bold uppercase tracking-wider text-emerald-400">Role Authorization</p>
            <p className="mt-1 text-sm font-semibold uppercase text-main">{user?.role}</p>
            <p className="text-sub">Backend-enforced Cognito RBAC</p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-[var(--badge-soft)] p-2.5">
            <Lock className="h-5 w-5 text-accent" />
          </div>
          <div className="text-xs">
            <p className="font-bold uppercase tracking-wider text-accent">Security &amp; Isolation</p>
            <p className="mt-1 text-sub">
              Event ID: <strong className="text-main">{settings.event_id || 'shaadi-2026-royal-palace'}</strong> · Zero passwords in DynamoDB
            </p>
          </div>
        </div>
      </div>

      {/* Event Staff Account Management (Admin-only via Amazon Cognito) */}
      <StaffManagementCard isAdmin={isAdmin} />

      <form onSubmit={handleSave} className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Wedding Info & Weights */}
        <div className="surface-card space-y-4 p-5 sm:p-6 text-sm">
          <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
            <Sliders className="h-5 w-5 text-accent" />
            Wedding &amp; Soft-Constraint Configuration
          </h4>
          <div>
            <label htmlFor="cfg-name" className="text-xs font-bold uppercase text-accent">
              Wedding Name
            </label>
            <input
              id="cfg-name"
              required
              disabled={!isAdmin}
              value={settings.event_name || ''}
              onChange={(e) => setSettings({ ...settings, event_name: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cfg-date" className="text-xs font-bold uppercase text-accent">
                Event Date
              </label>
              <input
                id="cfg-date"
                type="date"
                disabled={!isAdmin}
                value={settings.event_date || ''}
                onChange={(e) => setSettings({ ...settings, event_date: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="cfg-venue" className="text-xs font-bold uppercase text-accent">
                Venue
              </label>
              <input
                id="cfg-venue"
                disabled={!isAdmin}
                value={settings.venue_name || ''}
                onChange={(e) => setSettings({ ...settings, venue_name: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
          </div>

          <div className="border-t border-[var(--border-card)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-bold uppercase tracking-wider text-sub">
                Soft Constraint Weights (CP-SAT Scoring)
              </h5>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    handleApplyPreset({ label: 'Default Balanced', weights: DEFAULT_WEIGHTS })
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset Defaults
                </button>
              )}
            </div>

            {isAdmin && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {WEIGHT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="btn-outline rounded-lg px-2.5 py-1 text-[11px]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3 space-y-3">
              {[
                ['family_together', 'Keep Families Together'],
                ['guest_preferences', 'Warm / Zone Preferences'],
                ['stability', 'Minimize Table Changes'],
                ['balance', 'Balance Table Occupancy'],
              ].map(([key, label]) => (
                <div key={key}>
                  <div className="flex justify-between text-xs font-semibold text-main">
                    <label htmlFor={`weight-${key}`}>{label}</label>
                    <span className="text-accent">{settings.weights?.[key] ?? 0}</span>
                  </div>
                  <input
                    id={`weight-${key}`}
                    type="range"
                    min={0}
                    max={200}
                    aria-label={label}
                    disabled={!isAdmin}
                    value={settings.weights?.[key] ?? 0}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        weights: {
                          ...(settings.weights || {}),
                          [key]: Number(e.target.value),
                        },
                      })
                    }
                    className="w-full accent-[var(--accent-gold)]"
                  />
                </div>
              ))}
            </div>
          </div>

          {isAdmin && (
            <button
              type="submit"
              disabled={busy}
              className="btn-gold inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              {busy ? 'Saving...' : 'Save Settings'}
            </button>
          )}
        </div>

        {/* Conflicting Uncles Configurator & Audit */}
        <div className="surface-panel space-y-4 p-5 sm:p-6 text-sm">
          <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
            <ShieldAlert className="h-5 w-5 text-rose-400" />
            Conflict Resolution Pairs (Conflicting Uncles)
          </h4>
          <p className="text-xs text-sub">
            Configured pairs are strictly forbidden from ever sharing the same table.
          </p>

          <div className="space-y-2">
            {(settings.conflict_pairs || []).length === 0 ? (
              <p className="surface-subcard p-3 text-xs text-sub">No conflict pairs configured yet.</p>
            ) : (
              (settings.conflict_pairs || []).map((pair, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs"
                >
                  <span className="text-main">
                    <strong className="text-accent">{guestName(pair[0])}</strong>
                    {'  ✕  '}
                    <strong className="text-accent">{guestName(pair[1])}</strong>
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRemoveConflict(idx)}
                      className="text-rose-400 hover:text-rose-300"
                      aria-label="Remove conflict pair"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <div className="surface-subcard space-y-2.5 p-3 text-xs">
              <p className="font-semibold text-accent">Add Separation Pair</p>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sub" />
                <input
                  type="search"
                  value={guestSearch}
                  onChange={(e) => setGuestSearch(e.target.value)}
                  placeholder="Filter guest dropdowns by name or family..."
                  aria-label="Filter conflict guest dropdowns"
                  className="w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] py-1.5 pl-8 pr-2.5 text-main placeholder:text-sub"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <select
                  aria-label="Select Guest A"
                  value={guestA}
                  onChange={(e) => setGuestA(e.target.value)}
                  className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-2 text-main"
                >
                  <option value="">Select Guest A</option>
                  {selectableGuests.map((g) => (
                    <option key={g.guest_id} value={g.guest_id}>
                      {g.full_name} ({g.family_id})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Select Guest B"
                  value={guestB}
                  onChange={(e) => setGuestB(e.target.value)}
                  className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-2 text-main"
                >
                  <option value="">Select Guest B</option>
                  {selectableGuests.map((g) => (
                    <option key={g.guest_id} value={g.guest_id}>
                      {g.full_name} ({g.family_id})
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={busy || !guestA || !guestB}
                onClick={handleAddConflict}
                className="btn-gold inline-flex items-center gap-1 rounded-lg px-3 py-1.5 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add &amp; Save Pair
              </button>
            </div>
          )}

          {/* Audit log */}
          <div className="border-t border-[var(--border-card)] pt-4">
            <p className="text-xs font-bold uppercase tracking-wider text-accent">
              Recent Admin Audit Log ({auditLogs.length})
            </p>
            <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto text-xs">
              {auditLogs.length === 0 ? (
                <p className="text-sub">No admin changes recorded yet.</p>
              ) : (
                auditLogs.slice(0, 12).map((log) => (
                  <div key={log.audit_id || log.SK} className="surface-subcard px-3 py-2">
                    <span className="font-semibold text-main">{log.action}</span>{' '}
                    <span className="text-sub">by {log.actor}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
