import React, { useMemo, useState } from 'react';
import {
  Accessibility,
  Check,
  Copy,
  ExternalLink,
  Flame,
  HeartHandshake,
  Plus,
  Search,
  Share2,
  Sparkles,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, Modal } from '../components/StatusFeedback';
import {
  evaluateTableEligibility,
  getFamilyDisplayName,
  isGrandparentGuest,
} from '../utils/seatingRules';

export function FamiliesPage({
  families,
  guests = [],
  tables = [],
  conflictPairs = [],
  focusedFamilyId = 'all',
  onFocusFamily,
  onNavigate,
  isAdmin,
  onRefresh,
}) {
  const [familySearch, setFamilySearch] = useState('');
  const [sideFilter, setSideFilter] = useState('all');

  // Edit Preferences Modal
  const [prefModalOpen, setPrefModalOpen] = useState(false);
  const [selectedFamily, setSelectedFamily] = useState(null);
  const [form, setForm] = useState({
    family_name: '',
    side: 'both',
    keep_together: true,
    preferred_zone: 'any',
    allow_split_exception: false,
    admin_notes: '',
  });

  // Arrange Family Members & Seats Modal (#4)
  const [manageFamilyId, setManageFamilyId] = useState(null);
  const [addMemberGuestId, setAddMemberGuestId] = useState('');
  const [memberTargetTable, setMemberTargetTable] = useState({});

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [copiedFamId, setCopiedFamId] = useState(null);

  const buildInviteUrl = (fam) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
    return `${origin}/?invite=${encodeURIComponent(fam.rsvp_token || '')}`;
  };

  const handleCopyInviteLink = async (fam) => {
    if (!fam.rsvp_token) {
      setFeedback({ type: 'warning', message: 'Save family preferences once to generate an invitation token.' });
      return;
    }
    try {
      await navigator.clipboard.writeText(buildInviteUrl(fam));
      setCopiedFamId(fam.family_id);
      setTimeout(() => setCopiedFamId(null), 2000);
    } catch {
      setFeedback({ type: 'info', message: `Invite Link: ${buildInviteUrl(fam)}` });
    }
  };

  const filteredFamilies = useMemo(() => {
    const q = familySearch.trim().toLowerCase();
    return families.filter((f) => {
      if (focusedFamilyId && focusedFamilyId !== 'all' && f.family_id !== focusedFamilyId) {
        return false;
      }
      if (sideFilter !== 'all' && f.side !== sideFilter) return false;
      if (q) {
        const hay = `${f.family_name} ${f.family_id} ${f.preferred_zone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [families, focusedFamilyId, sideFilter, familySearch]);

  const manageFamily = useMemo(
    () => families.find((f) => f.family_id === manageFamilyId) || null,
    [families, manageFamilyId]
  );

  const manageFamilyMembers = useMemo(() => {
    if (!manageFamily) return [];
    const live = guests.filter((g) => g.family_id === manageFamily.family_id);
    return live.length > 0 ? live : manageFamily.members || [];
  }, [manageFamily, guests]);

  const candidateExternalGuests = useMemo(() => {
    if (!manageFamily) return [];
    return guests
      .filter((g) => g.family_id !== manageFamily.family_id)
      .sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
  }, [manageFamily, guests]);

  const guestsByTableMap = useMemo(() => {
    const map = new Map();
    for (const t of tables) map.set(t.table_id, []);
    for (const g of guests) {
      if (g.assigned_table_id && map.has(g.assigned_table_id)) {
        map.get(g.assigned_table_id).push(g);
      }
    }
    return map;
  }, [tables, guests]);

  const openNew = () => {
    setSelectedFamily(null);
    setForm({
      family_name: '',
      side: 'both',
      keep_together: true,
      preferred_zone: 'any',
      allow_split_exception: false,
      admin_notes: '',
    });
    setPrefModalOpen(true);
  };

  const openEdit = (fam) => {
    setSelectedFamily(fam);
    setForm({
      family_name: fam.family_name || '',
      side: fam.side || 'both',
      keep_together: fam.keep_together !== false,
      preferred_zone: fam.preferred_zone || 'any',
      allow_split_exception: Boolean(fam.allow_split_exception),
      admin_notes: fam.admin_notes || '',
    });
    setPrefModalOpen(true);
  };

  const handleSavePreferences = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      if (selectedFamily) {
        await api.updateFamily(selectedFamily.family_id, form);
      } else {
        await api.createFamily(form);
      }
      setFeedback({ type: 'success', message: `Saved ${form.family_name}.` });
      setPrefModalOpen(false);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleUnassignMemberSeat = async (member) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'unassign',
        guest_id: member.guest_id,
        save_plan: true,
      });
      setFeedback({
        type: 'info',
        message: `Removed ${member.full_name} from ${member.assigned_table_id} seat.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleMoveMemberSeat = async (member, tableId) => {
    if (!tableId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'move',
        guest_id: member.guest_id,
        table_id: tableId,
        save_plan: true,
      });
      setMemberTargetTable((prev) => ({ ...prev, [member.guest_id]: '' }));
      setFeedback({
        type: 'success',
        message: `Assigned ${member.full_name} to ${tableId}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleAddMemberToFamily = async () => {
    if (!manageFamily || !addMemberGuestId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateGuest(addMemberGuestId, { family_id: manageFamily.family_id });
      setAddMemberGuestId('');
      setFeedback({
        type: 'success',
        message: `Added guest to ${manageFamily.family_name}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveFromFamily = async (member) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateGuest(member.guest_id, { family_id: 'FAM-GENERAL' });
      setFeedback({
        type: 'info',
        message: `Moved ${member.full_name} out of ${manageFamily?.family_name} to General Guests.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">Family Groups &amp; Seat Arrange</h3>
          <p className="text-sm text-sub">
            Keep family clusters seated together, add/remove family members, or unassign/move seats directly.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {focusedFamilyId !== 'all' && (
            <button
              type="button"
              onClick={() => onFocusFamily?.('all')}
              className="btn-outline rounded-xl px-3.5 py-2 text-xs"
            >
              Show All Families
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={openNew}
              className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
            >
              <Plus className="h-4 w-4" />
              Create Family Group
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {/* Search & Filter Bar */}
      <div className="surface-panel grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
        <div className="relative sm:col-span-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
          <input
            type="search"
            value={familySearch}
            onChange={(e) => setFamilySearch(e.target.value)}
            placeholder="Search family by name, ID, or preferred zone..."
            aria-label="Search families"
            className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-sm text-main placeholder:text-sub"
          />
        </div>
        <select
          value={sideFilter}
          onChange={(e) => setSideFilter(e.target.value)}
          aria-label="Filter by wedding side"
          className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
        >
          <option value="all">All Sides ({families.length})</option>
          <option value="bride">Bride Side</option>
          <option value="groom">Groom Side</option>
          <option value="both">Both / Friends</option>
        </select>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredFamilies.map((fam) => {
          const members =
            guests.length > 0
              ? guests.filter((g) => g.family_id === fam.family_id)
              : fam.members || [];
          const assignedTables = [...new Set(members.map((m) => m.assigned_table_id).filter(Boolean))];
          const seatedCount = members.filter((m) => m.assigned_table_id).length;

          return (
            <div key={fam.family_id} className="surface-card flex flex-col justify-between p-5">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-accent">
                      {fam.family_id} · {fam.side} side
                    </p>
                    <h4 className="font-display text-2xl font-bold text-main">
                      {fam.family_name}
                    </h4>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--badge-soft)] px-2.5 py-1 text-xs font-bold text-accent">
                    <Users className="h-3.5 w-3.5" />
                    {members.length}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                  <span className="rounded-lg bg-[var(--bg-card-alt)] px-2 py-0.5 font-medium text-sub">
                    {fam.keep_together ? 'Keep Together (Soft)' : 'Flexible'}
                  </span>
                  <span className="rounded-lg bg-[var(--bg-card-alt)] px-2 py-0.5 font-medium capitalize text-sub">
                    Zone: {fam.preferred_zone || 'any'}
                  </span>
                  {fam.allow_split_exception && (
                    <span className="rounded-lg bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-400">
                      Split Approved
                    </span>
                  )}
                </div>

                <p className="mt-3 text-xs font-semibold text-emerald-400">
                  {assignedTables.length > 0
                    ? `Seated (${seatedCount}/${members.length}): ${assignedTables.join(', ')}`
                    : `Unseated (${members.length} members)`}
                </p>

                <div className="mt-3 max-h-32 space-y-1.5 overflow-y-auto border-t border-[var(--border-card)] pt-2 text-xs">
                  {members.slice(0, 6).map((m) => (
                    <div key={m.guest_id} className="flex items-center justify-between gap-2">
                      <span className="truncate text-main">{m.full_name}</span>
                      <span className="shrink-0 font-semibold text-sub">
                        {m.assigned_table_id
                          ? `${m.assigned_table_id} #${m.assigned_seat_number || '?'}`
                          : m.rsvp_status}
                      </span>
                    </div>
                  ))}
                  {members.length > 6 && (
                    <p className="text-[11px] italic text-sub">
                      +{members.length - 6} more — click Arrange Seats to view all
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-[var(--border-card)] pt-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onFocusFamily?.(fam.family_id);
                      setManageFamilyId(fam.family_id);
                    }}
                    className="btn-gold inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {isAdmin ? 'Arrange Members & Seats' : 'View Members & Seats'}
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => openEdit(fam)}
                      className="btn-outline inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-xs"
                      title="Edit Preferences"
                    >
                      <HeartHandshake className="h-3.5 w-3.5 text-accent" />
                      Prefs
                    </button>
                  )}
                </div>

                {fam.rsvp_token && (
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => handleCopyInviteLink(fam)}
                      className="btn-outline inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2.5 py-1.5"
                    >
                      {copiedFamId === fam.family_id ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 text-accent" />
                      )}
                      {copiedFamId === fam.family_id ? 'Copied Link' : 'Invite Link'}
                    </button>
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(
                        `Namaste ${fam.family_name}! You are warmly invited to our wedding. Confirm your RSVP and download your QR Seat Pass here: ${buildInviteUrl(fam)}`
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-outline inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5"
                    >
                      <Share2 className="h-3 w-3 text-emerald-400" />
                      WhatsApp
                    </a>
                    <a
                      href={`/?invite=${encodeURIComponent(fam.rsvp_token)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-outline inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5"
                      title="Open Guest Invitation Portal"
                    >
                      <ExternalLink className="h-3 w-3 text-accent" />
                    </a>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Manage Members & Direct Seat Removal / Reassignment Modal (#4) */}
      <Modal
        open={Boolean(manageFamily)}
        title={manageFamily ? `${manageFamily.family_name} — Members & Seating` : 'Family Seating'}
        onClose={() => setManageFamilyId(null)}
        maxWidth="max-w-3xl"
      >
        {manageFamily && (
          <div className="space-y-4 text-xs">
            <div className="surface-subcard flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <p className="font-semibold text-main">
                  {manageFamilyMembers.length} member(s) · Zone Preference: {manageFamily.preferred_zone || 'any'}
                </p>
                <p className="text-sub">
                  Unassign any member from their current seat or move them directly to another compatible table.
                </p>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => {
                    onFocusFamily?.(manageFamily.family_id);
                    setManageFamilyId(null);
                    onNavigate('planner');
                  }}
                  className="btn-outline rounded-lg px-3 py-1.5 text-accent"
                >
                  Open in Seating Planner
                </button>
              )}
            </div>

            {isAdmin && (
              <div className="surface-subcard flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                <select
                  value={addMemberGuestId}
                  onChange={(e) => setAddMemberGuestId(e.target.value)}
                  aria-label="Select existing guest to add to family"
                  className="flex-1 rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="">+ Add an existing guest to {manageFamily.family_name}...</option>
                  {candidateExternalGuests.map((g) => (
                    <option key={g.guest_id} value={g.guest_id}>
                      {g.full_name} (currently {getFamilyDisplayName(families, g.family_id)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !addMemberGuestId}
                  onClick={handleAddMemberToFamily}
                  className="btn-gold inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 disabled:opacity-50"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Add to Family
                </button>
              </div>
            )}

            <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {manageFamilyMembers.map((member) => {
                const eligibleTables = tables
                  .map((t) => ({
                    table: t,
                    check: evaluateTableEligibility({
                      guest: member,
                      table: t,
                      tableGuests: guestsByTableMap.get(t.table_id) || [],
                      conflictPairs,
                    }),
                  }))
                  .filter((item) => item.check.eligible);

                return (
                  <div
                    key={member.guest_id}
                    className="surface-subcard flex flex-col justify-between gap-2.5 p-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-main">{member.full_name}</span>
                        {isGrandparentGuest(member) && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                            <Flame className="h-3 w-3" /> Warm
                          </span>
                        )}
                        {member.wheelchair_required && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">
                            <Accessibility className="h-3 w-3" /> Wheelchair
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-sub">
                        {member.relationship} · Age {member.age} · RSVP:{' '}
                        <strong className="capitalize text-main">{member.rsvp_status}</strong> · Seat:{' '}
                        <strong className="text-accent">
                          {member.assigned_table_id
                            ? `${member.assigned_table_id} (Seat #${member.assigned_seat_number || '?'})`
                            : 'Unassigned'}
                        </strong>
                      </p>
                    </div>

                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {member.rsvp_status === 'confirmed' && (
                          <select
                            aria-label={`Assign table for ${member.full_name}`}
                            disabled={busy}
                            value={memberTargetTable[member.guest_id] || ''}
                            onChange={(e) => handleMoveMemberSeat(member, e.target.value)}
                            className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                          >
                            <option value="">
                              {member.assigned_table_id ? 'Move to table...' : 'Assign to table...'}
                            </option>
                            {eligibleTables.map(({ table, check }) => (
                              <option key={table.table_id} value={table.table_id}>
                                T{table.table_number} · {table.table_name} ({check.freeSeats} free)
                              </option>
                            ))}
                          </select>
                        )}
                        {member.assigned_table_id && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleUnassignMemberSeat(member)}
                            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            Unassign Seat
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRemoveFromFamily(member)}
                          title="Move out of this family"
                          aria-label={`Remove ${member.full_name} from family`}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Modal>

      {/* Edit Family Preferences Modal */}
      <Modal
        open={prefModalOpen}
        title={selectedFamily ? `Edit ${selectedFamily.family_name}` : 'Create Family Group'}
        onClose={() => setPrefModalOpen(false)}
      >
        <form onSubmit={handleSavePreferences} className="space-y-4 text-sm">
          <div>
            <label htmlFor="fam-name" className="text-xs font-semibold text-accent">
              Family Name
            </label>
            <input
              id="fam-name"
              required
              value={form.family_name}
              onChange={(e) => setForm({ ...form, family_name: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="fam-side" className="text-xs font-semibold text-accent">
                Wedding Side
              </label>
              <select
                id="fam-side"
                value={form.side}
                onChange={(e) => setForm({ ...form, side: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="bride">Bride Side</option>
                <option value="groom">Groom Side</option>
                <option value="both">Both / Friends</option>
              </select>
            </div>
            <div>
              <label htmlFor="fam-zone" className="text-xs font-semibold text-accent">
                Preferred Zone
              </label>
              <select
                id="fam-zone"
                value={form.preferred_zone}
                onChange={(e) => setForm({ ...form, preferred_zone: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="any">Any Zone</option>
                <option value="warm">Warm Zone</option>
                <option value="stage_front">Stage Front</option>
                <option value="vip_pavilion">VIP Pavilion</option>
                <option value="main_hall">Main Hall</option>
                <option value="garden_patio">Garden Patio</option>
              </select>
            </div>
          </div>

          <div className="surface-subcard space-y-2 p-3 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={form.keep_together}
                onChange={(e) => setForm({ ...form, keep_together: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-gold)]"
              />
              <span>Keep family members together whenever possible</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={form.allow_split_exception}
                onChange={(e) => setForm({ ...form, allow_split_exception: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-gold)]"
              />
              <span>Admin approved split exception (for families larger than table capacity)</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPrefModalOpen(false)}
              className="btn-outline rounded-xl px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn-gold rounded-xl px-5 py-2 text-xs disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Save Family'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
