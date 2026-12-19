import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarCheck2,
  Check,
  CheckCircle2,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner } from '../components/StatusFeedback';
import { getFamilyDisplayName } from '../utils/seatingRules';

export function RsvpPage({
  guests,
  families = [],
  tables = [],
  isAdmin,
  onNavigate,
  onFocusTable,
  onRefresh,
}) {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [rsvpSearch, setRsvpSearch] = useState('');
  const [autoRecalculate, setAutoRecalculate] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const [lastChanges, setLastChanges] = useState([]);
  const [latePlacement, setLatePlacement] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [lateGuest, setLateGuest] = useState({
    full_name: '',
    age: 34,
    family_id: families[0]?.family_id || 'FAM-KAPOOR',
    relationship: 'friend',
    rsvp_status: 'confirmed',
    dietary_preferences: 'vegetarian',
    wheelchair_required: false,
    is_grandparent: false,
  });

  useEffect(() => {
    if (families.length > 0 && !families.some((f) => f.family_id === lateGuest.family_id)) {
      setLateGuest((prev) => ({ ...prev, family_id: families[0].family_id }));
    }
  }, [families, lateGuest.family_id]);

  const filtered = useMemo(() => {
    const q = rsvpSearch.trim().toLowerCase();
    return guests.filter((g) => {
      if (statusFilter !== 'all' && g.rsvp_status !== statusFilter) return false;
      if (q) {
        const famName = getFamilyDisplayName(families, g.family_id);
        const hay = `${g.full_name} ${g.family_id} ${famName} ${g.guest_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [guests, families, statusFilter, rsvpSearch]);

  const handleRsvpChange = async (guest, nextStatus) => {
    setBusyId(guest.guest_id);
    setBusyAction(nextStatus);
    setFeedback(null);
    try {
      const res = await api.updateRsvp({
        guest_id: guest.guest_id,
        rsvp_status: nextStatus,
        recalculate: autoRecalculate,
      });
      const score = res.seating_result?.score?.normalized_score;
      const changes = res.changed_assignments || [];
      setLastChanges(changes);
      setFeedback({
        type: 'success',
        message: `${guest.full_name} updated to '${nextStatus}'.${
          autoRecalculate && score
            ? ` Seating recalculated (Quality ${score}/100, ${changes.length} table change(s)).`
            : ''
        }`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusyId(null);
      setBusyAction('');
    }
  };

  const handleAddLateGuest = async (e) => {
    e.preventDefault();
    setBusyId('late-guest');
    setBusyAction('add');
    setFeedback(null);
    setLatePlacement(null);
    try {
      const created = await api.createGuest(lateGuest);
      let assignedInfo = null;
      let seatingRes = null;

      if (autoRecalculate) {
        seatingRes = await api.generateSeating({
          save_plan: true,
          trigger: `late_guest:${created.guest_id}`,
        });
        setLastChanges(seatingRes.changed_assignments || []);
        assignedInfo = (seatingRes.assignments || []).find(
          (a) => a.guest_id === created.guest_id
        );
      }

      const freshGuest = await api.getGuest(created.guest_id).catch(() => created);
      const tableId = assignedInfo?.table_id || freshGuest.assigned_table_id || null;
      const seatNum = assignedInfo?.seat_number || freshGuest.assigned_seat_number || null;
      const tableObj = tables.find((t) => t.table_id === tableId);
      const famName = getFamilyDisplayName(families, created.family_id);
      const sameFamilyAtTable = tableId
        ? guests.filter(
            (g) => g.family_id === created.family_id && g.assigned_table_id === tableId
          )
        : [];

      setLatePlacement({
        guest: { ...created, ...freshGuest },
        familyName: famName,
        tableId,
        tableName: tableObj?.table_name || assignedInfo?.table_name || tableId,
        tableNumber: tableObj?.table_number || assignedInfo?.table_number,
        zone: tableObj?.temperature_zone || 'moderate',
        wheelchairAccessible: Boolean(tableObj?.wheelchair_accessible),
        seatNumber: seatNum,
        coSeatedFamily: sameFamilyAtTable.map((m) => m.full_name),
      });

      setFeedback({
        type: 'success',
        message: tableId
          ? `Added ${created.full_name} (${famName}) and seated at ${tableObj?.table_name || tableId} (Seat #${seatNum}).`
          : `Added ${created.full_name} (${famName}). Toggle Auto-Recalculate or open Seating Planner to assign a seat.`,
      });
      setLateGuest((prev) => ({ ...prev, full_name: '' }));
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusyId(null);
      setBusyAction('');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">RSVP &amp; Late Change Hub</h3>
          <p className="text-sm text-sub">
            Every RSVP confirmation, cancellation, or late entry safely recalculates seating while keeping all hard rules intact.
          </p>
        </div>

        <label htmlFor="rsvp-auto-recalc" className="surface-panel inline-flex cursor-pointer items-center gap-2 px-3.5 py-2 text-xs font-semibold text-accent">
          <input
            id="rsvp-auto-recalc"
            name="rsvp_auto_recalc"
            type="checkbox"
            checked={autoRecalculate}
            onChange={(e) => setAutoRecalculate(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-gold)]"
          />
          <RefreshCw className="h-3.5 w-3.5" />
          Auto-Recalculate Seating on Change
        </label>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {/* Detailed Last-Minute Guest Placement Confirmation Card (#6) */}
      {latePlacement && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                Last-Minute Guest Confirmed &amp; Placed
              </p>
              <h4 className="font-display text-2xl font-bold text-main">
                {latePlacement.guest.full_name}
              </h4>
              <p className="text-xs text-sub">
                Joined Family: <strong className="text-main">{latePlacement.familyName}</strong> ({latePlacement.guest.family_id}) ·{' '}
                Role: <span className="capitalize">{latePlacement.guest.relationship}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLatePlacement(null)}
              className="rounded-lg p-1 text-sub hover:text-main"
              aria-label="Close placement card"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <div className="surface-subcard p-3">
              <p className="text-sub">Assigned Table</p>
              <p className="mt-0.5 text-sm font-bold text-accent">
                {latePlacement.tableId
                  ? `T${latePlacement.tableNumber || ''} · ${latePlacement.tableName}`
                  : 'Pending Seat Assignment'}
              </p>
            </div>
            <div className="surface-subcard p-3">
              <p className="text-sub">Seat &amp; Zone</p>
              <p className="mt-0.5 text-sm font-bold text-main">
                {latePlacement.seatNumber ? `Seat #${latePlacement.seatNumber}` : '-'} ·{' '}
                <span className="capitalize">{latePlacement.zone}</span>
                {latePlacement.wheelchairAccessible ? ' · Accessible' : ''}
              </p>
            </div>
            <div className="surface-subcard p-3">
              <p className="text-sub">Sitting With Family Members</p>
              <p className="mt-0.5 font-semibold text-main">
                {latePlacement.coSeatedFamily.length > 0
                  ? `${latePlacement.coSeatedFamily.slice(0, 3).join(', ')}${
                      latePlacement.coSeatedFamily.length > 3 ? '...' : ''
                    }`
                  : 'First family member at this table'}
              </p>
            </div>
          </div>

          {latePlacement.tableId && (
            <div className="mt-3 flex flex-wrap gap-2">
              {onNavigate && onFocusTable && (
                <button
                  type="button"
                  onClick={() => {
                    onFocusTable(latePlacement.tableId);
                    onNavigate('floorplan');
                  }}
                  className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
                >
                  <MapPin className="h-3.5 w-3.5 text-accent" />
                  Inspect Table on Floor Plan
                </button>
              )}
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('planner')}
                  className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
                >
                  Adjust in Seating Planner
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {lastChanges.length > 0 && (
        <div className="surface-panel p-4">
          <h4 className="font-display text-xl font-bold text-accent">
            Guests Who Changed Tables ({lastChanges.length})
          </h4>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {lastChanges.map((c) => (
              <div key={c.guest_id} className="surface-subcard p-2.5 text-xs">
                <p className="font-semibold text-main">{c.full_name}</p>
                <p className="text-accent">
                  {c.from_table_id} → {c.to_table_id} (Seat #{c.seat_number})
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Pending & All Guests RSVP Queue */}
        <div className="surface-card p-4 sm:p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-card)] pb-3">
            <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
              <CalendarCheck2 className="h-5 w-5 text-accent" />
              RSVP Status Queue ({filtered.length})
            </h4>

            <div className="flex flex-wrap gap-1.5 text-xs">
              {['pending', 'confirmed', 'cancelled', 'all'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-lg px-3 py-1.5 font-semibold capitalize transition ${
                    statusFilter === st
                      ? 'bg-[var(--accent-gold)] text-[var(--accent-gold-ink)]'
                      : 'bg-[var(--bg-card-alt)] text-sub hover:text-main'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
            <input
              id="rsvp-search-input"
              name="rsvp_search_input"
              type="search"
              value={rsvpSearch}
              onChange={(e) => setRsvpSearch(e.target.value)}
              placeholder="Search RSVP list by guest or family..."
              aria-label="Search RSVP list"
              className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-main placeholder:text-sub"
            />
          </div>

          <div className="mt-3 max-h-[500px] divide-y divide-[var(--border-card)] overflow-y-auto pr-1">
            {filtered.slice(0, 100).map((g) => {
              const isRowBusy = busyId === g.guest_id;
              return (
                <div
                  key={g.guest_id}
                  className="flex flex-col justify-between gap-2.5 py-3 text-sm sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-main">{g.full_name}</p>
                    <p className="text-xs text-sub">
                      {getFamilyDisplayName(families, g.family_id)} · {g.relationship} · Current:{' '}
                      <strong className="capitalize text-main">{g.rsvp_status}</strong>
                      {g.assigned_table_id
                        ? ` · Seated at ${g.assigned_table_id} (Seat #${g.assigned_seat_number || '?'})`
                        : ''}
                    </p>
                  </div>

                  {isAdmin && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busyId) || g.rsvp_status === 'confirmed'}
                        onClick={() => handleRsvpChange(g, 'confirmed')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-45"
                      >
                        {isRowBusy && busyAction === 'confirmed' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        {isRowBusy && busyAction === 'confirmed' ? 'Confirming...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId) || g.rsvp_status === 'cancelled'}
                        onClick={() => handleRsvpChange(g, 'cancelled')}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-45"
                      >
                        {isRowBusy && busyAction === 'cancelled' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="h-3.5 w-3.5" />
                        )}
                        {isRowBusy && busyAction === 'cancelled' ? 'Cancelling...' : 'Cancel'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && (
              <p className="py-8 text-center text-xs text-sub">No guests match this RSVP filter.</p>
            )}
          </div>
        </div>

        {/* Add Late Guest Card (#6) */}
        <div className="surface-panel p-5">
          <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
            <UserPlus className="h-5 w-5 text-accent" />
            Add Last-Minute Guest
          </h4>
          <p className="mt-1 text-xs text-sub">
            Choose their Family Group &amp; needs — we will place them at the best eligible table with family and show their exact Seat #.
          </p>
          {!isAdmin && (
            <div className="mt-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-300">
              Read-only staff view: Only Wedding Admins can add late guests or change RSVP status.
            </div>
          )}

          <form onSubmit={handleAddLateGuest} className="mt-4 space-y-3 text-xs">
            <div>
              <label htmlFor="late-name" className="font-semibold text-accent">
                Full Name
              </label>
              <input
                id="late-name"
                required
                value={lateGuest.full_name}
                onChange={(e) => setLateGuest({ ...lateGuest, full_name: e.target.value })}
                placeholder="e.g. Rohan Malhotra"
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="late-family" className="font-semibold text-accent">
                  Joins Family Group
                </label>
                {families.length > 0 ? (
                  <select
                    id="late-family"
                    value={lateGuest.family_id}
                    onChange={(e) => setLateGuest({ ...lateGuest, family_id: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  >
                    {families.map((f) => (
                      <option key={f.family_id} value={f.family_id}>
                        {f.family_name} ({f.member_count ?? 0})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="late-family"
                    value={lateGuest.family_id}
                    onChange={(e) => setLateGuest({ ...lateGuest, family_id: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  />
                )}
              </div>

              <div>
                <label htmlFor="late-age" className="font-semibold text-accent">
                  Age
                </label>
                <input
                  id="late-age"
                  type="number"
                  min={0}
                  max={120}
                  value={lateGuest.age}
                  onChange={(e) => setLateGuest({ ...lateGuest, age: Number(e.target.value) })}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                />
              </div>

              <div>
                <label htmlFor="late-rel" className="font-semibold text-accent">
                  Relationship
                </label>
                <select
                  id="late-rel"
                  value={lateGuest.relationship}
                  onChange={(e) =>
                    setLateGuest({
                      ...lateGuest,
                      relationship: e.target.value,
                      is_grandparent: ['grandfather', 'grandmother', 'grandparent'].includes(
                        e.target.value
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="friend">Friend</option>
                  <option value="cousin">Cousin</option>
                  <option value="sibling">Sibling</option>
                  <option value="parent">Parent</option>
                  <option value="uncle">Uncle</option>
                  <option value="aunt">Aunt</option>
                  <option value="grandfather">Grandfather (Warm Zone)</option>
                  <option value="grandmother">Grandmother (Warm Zone)</option>
                </select>
              </div>

              <div>
                <label htmlFor="late-diet" className="font-semibold text-accent">
                  Dietary
                </label>
                <select
                  id="late-diet"
                  value={lateGuest.dietary_preferences}
                  onChange={(e) =>
                    setLateGuest({ ...lateGuest, dietary_preferences: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="vegetarian">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="vegan">Vegan</option>
                  <option value="non_vegetarian">Non-Vegetarian</option>
                  <option value="gluten_free">Gluten Free</option>
                </select>
              </div>
            </div>

            <div className="surface-subcard space-y-2 p-3">
              <label htmlFor="late-wheelchair" className="flex cursor-pointer items-center gap-2">
                <input
                  id="late-wheelchair"
                  name="late_wheelchair"
                  type="checkbox"
                  checked={lateGuest.wheelchair_required}
                  onChange={(e) =>
                    setLateGuest({ ...lateGuest, wheelchair_required: e.target.checked })
                  }
                  className="h-4 w-4 accent-[var(--accent-gold)]"
                />
                <span>Wheelchair Accessible Table Required</span>
              </label>
              <label htmlFor="late-grandparent" className="flex cursor-pointer items-center gap-2">
                <input
                  id="late-grandparent"
                  name="late_grandparent"
                  type="checkbox"
                  checked={lateGuest.is_grandparent}
                  onChange={(e) =>
                    setLateGuest({
                      ...lateGuest,
                      is_grandparent: e.target.checked,
                      relationship: e.target.checked ? 'grandfather' : 'friend',
                    })
                  }
                  className="h-4 w-4 accent-[var(--accent-gold)]"
                />
                <span>Grandparent (Warm Comfort Zone Required)</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={!isAdmin || Boolean(busyId)}
              className="btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs disabled:opacity-50"
            >
              {busyId === 'late-guest' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busyId === 'late-guest' ? 'Adding & Assigning Seat...' : 'Add Late Guest & Assign Seat'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
