import React, { useMemo, useState } from 'react';
import { Accessibility, Edit2, Flame, Plus, Snowflake, Trash2, UserMinus, Users } from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, ConfirmDialog, Modal } from '../components/StatusFeedback';
import { getFamilyDisplayName, isGrandparentGuest } from '../utils/seatingRules';

const EMPTY_TABLE = {
  table_name: '',
  capacity: 10,
  location: 'main_hall',
  temperature_zone: 'moderate',
  wheelchair_accessible: false,
  is_available: true,
};

export function TablesPage({ tables, guests = [], families = [], isAdmin, onRefresh }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [inspectTableId, setInspectTableId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [form, setForm] = useState(EMPTY_TABLE);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const inspectTable = useMemo(
    () => tables.find((t) => t.table_id === inspectTableId) || null,
    [tables, inspectTableId]
  );

  const inspectMembers = useMemo(() => {
    if (!inspectTable) return [];
    if (Array.isArray(inspectTable.seated_guests) && inspectTable.seated_guests.length > 0) {
      return inspectTable.seated_guests;
    }
    return guests
      .filter((g) => g.assigned_table_id === inspectTable.table_id)
      .sort((a, b) => (a.assigned_seat_number || 999) - (b.assigned_seat_number || 999));
  }, [inspectTable, guests]);

  const handleUnassignMember = async (guest) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'unassign',
        guest_id: guest.guest_id,
        save_plan: true,
      });
      setFeedback({ type: 'info', message: `Removed ${guest.full_name} from ${inspectTable?.table_name}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_TABLE, table_name: `Royal Table ${tables.length + 1}` });
    setModalOpen(true);
  };

  const openEdit = (t) => {
    setEditing(t);
    setForm({
      table_name: t.table_name || '',
      capacity: t.capacity ?? 10,
      location: t.location || 'main_hall',
      temperature_zone: t.temperature_zone || 'moderate',
      wheelchair_accessible: Boolean(t.wheelchair_accessible),
      is_available: t.is_available !== false,
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      if (editing) {
        await api.updateTable(editing.table_id, form);
        setFeedback({ type: 'success', message: `Updated ${form.table_name}.` });
      } else {
        await api.createTable(form);
        setFeedback({ type: 'success', message: `Created ${form.table_name}.` });
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRequest = (t) => {
    const occ = t.occupied_seats ?? 0;
    if (occ > 0) {
      setFeedback({
        type: 'warning',
        message: `Cannot delete ${t.table_name} while ${occ} guest(s) are seated here. Reassign guests or mark the table unavailable and run auto-seating first.`,
      });
      return;
    }
    setDeleteTarget(t);
  };

  const confirmDeleteTable = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.deleteTable(deleteTarget.table_id);
      setFeedback({ type: 'success', message: `Deleted ${deleteTarget.table_name}.` });
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">Table Inventory</h3>
          <p className="text-sm text-sub">
            Configure seating capacities, warm vs. cold draft zones, and wheelchair accessibility.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={openCreate}
            className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
          >
            <Plus className="h-4 w-4" />
            Add Table
          </button>
        )}
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {tables.map((t) => {
          const occ = t.occupied_seats ?? 0;
          const cap = t.capacity || 0;
          const pct = cap > 0 ? Math.min(100, Math.round((occ / cap) * 100)) : 0;

          return (
            <div key={t.table_id} className="surface-card flex flex-col justify-between p-5">
              <div>
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-mono text-xs font-bold text-accent">{t.table_id}</p>
                    <h4 className="font-display text-2xl font-bold text-main">
                      {t.table_name}
                    </h4>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      t.is_available !== false
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-rose-500/15 text-rose-400'
                    }`}
                  >
                    {t.is_available !== false ? 'Available' : 'Disabled'}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                  {t.temperature_zone === 'warm' && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-400">
                      <Flame className="h-3.5 w-3.5" /> Warm Zone
                    </span>
                  )}
                  {t.temperature_zone === 'cold_draft' && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2 py-0.5 font-semibold text-sky-400">
                      <Snowflake className="h-3.5 w-3.5" /> Cold Draft
                    </span>
                  )}
                  {t.temperature_zone === 'moderate' && (
                    <span className="rounded-lg bg-[var(--bg-card-alt)] px-2 py-0.5 font-medium text-sub">
                      Moderate
                    </span>
                  )}
                  {t.wheelchair_accessible && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-400">
                      <Accessibility className="h-3.5 w-3.5" /> Accessible
                    </span>
                  )}
                </div>

                <div className="mt-4">
                  <div className="mb-1 flex justify-between text-xs font-semibold text-sub">
                    <span>Occupied: {occ} / {cap}</span>
                    <span>{t.empty_seats ?? cap - occ} open</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-card-alt)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent-gold)] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-nowrap items-center gap-1.5 border-t border-[var(--border-card)] pt-3">
                <button
                  type="button"
                  onClick={() => setInspectTableId(t.table_id)}
                  className="btn-outline inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-xs text-accent whitespace-nowrap"
                >
                  <Users className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Members ({occ})</span>
                </button>
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEdit(t)}
                      className="btn-outline inline-flex shrink-0 items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-xs whitespace-nowrap"
                    >
                      <Edit2 className="h-3.5 w-3.5 text-accent" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRequest(t)}
                      title={occ > 0 ? 'Empty table before deleting' : 'Delete empty table'}
                      aria-label={`Delete ${t.table_name}`}
                      className={`inline-flex shrink-0 items-center justify-center rounded-xl border px-2.5 py-1.5 text-xs font-semibold ${
                        occ > 0
                          ? 'border-[var(--border-card)] text-sub opacity-60 hover:opacity-100'
                          : 'border-rose-500/40 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20'
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Table Members Inspector Modal (#7) */}
      <Modal
        open={Boolean(inspectTable)}
        title={
          inspectTable
            ? `Table T${inspectTable.table_number} — ${inspectTable.table_name}`
            : 'Table Members'
        }
        onClose={() => setInspectTableId(null)}
        maxWidth="max-w-2xl"
      >
        {inspectTable && (
          <div className="space-y-3 text-xs">
            <p className="text-sub">
              Zone: <strong className="capitalize text-main">{inspectTable.temperature_zone}</strong> ·{' '}
              Occupied: <strong className="text-main">{inspectMembers.length}/{inspectTable.capacity}</strong> ·{' '}
              {inspectTable.wheelchair_accessible ? 'Wheelchair Accessible' : 'Standard Access'}
            </p>
            {inspectMembers.length === 0 ? (
              <p className="surface-subcard p-4 text-center text-sub">
                No guests seated at this table yet.
              </p>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {inspectMembers.map((g) => (
                  <div
                    key={g.guest_id}
                    className="surface-subcard flex items-center justify-between gap-2 p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-main">
                        #{g.assigned_seat_number || '-'} {g.full_name}
                      </p>
                      <p className="truncate text-sub">
                        {getFamilyDisplayName(families, g.family_id)} · {g.relationship} · {g.dietary_preferences}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isGrandparentGuest(g) && (
                        <Flame className="h-3.5 w-3.5 text-amber-400" title="Grandparent" />
                      )}
                      {g.wheelchair_required && (
                        <Accessibility className="h-3.5 w-3.5 text-sky-400" title="Wheelchair" />
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleUnassignMember(g)}
                          title="Remove from seat"
                          aria-label={`Remove ${g.full_name} from seat`}
                          className="rounded p-1 text-sub hover:bg-rose-500/15 hover:text-rose-400"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Empty Table"
        message={`Delete ${deleteTarget?.table_name} (${deleteTarget?.table_id}) permanently?`}
        confirmLabel="Delete Table"
        danger
        busy={busy}
        onConfirm={confirmDeleteTable}
        onCancel={() => setDeleteTarget(null)}
      />

      <Modal
        open={modalOpen}
        title={editing ? `Edit ${editing.table_name}` : 'Create Wedding Table'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-4 text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tbl-name" className="text-xs font-semibold text-accent">
                Table Name
              </label>
              <input
                id="tbl-name"
                required
                value={form.table_name}
                onChange={(e) => setForm({ ...form, table_name: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="tbl-cap" className="text-xs font-semibold text-accent">
                Capacity
              </label>
              <input
                id="tbl-cap"
                type="number"
                min={1}
                max={30}
                required
                value={form.capacity}
                onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="tbl-loc" className="text-xs font-semibold text-accent">
                Location
              </label>
              <select
                id="tbl-loc"
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="vip_pavilion">VIP Pavilion</option>
                <option value="stage_front">Stage Front</option>
                <option value="main_hall">Main Hall</option>
                <option value="garden_patio">Garden Patio</option>
                <option value="window_side">Window Side</option>
              </select>
            </div>
            <div>
              <label htmlFor="tbl-zone" className="text-xs font-semibold text-accent">
                Temperature Zone
              </label>
              <select
                id="tbl-zone"
                value={form.temperature_zone}
                onChange={(e) => setForm({ ...form, temperature_zone: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="warm">Warm (Grandparent Safe)</option>
                <option value="moderate">Moderate</option>
                <option value="cold_draft">Cold Draft (Near AC/Doors)</option>
              </select>
            </div>
          </div>

          <div className="surface-subcard space-y-2 p-3 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={form.wheelchair_accessible}
                onChange={(e) => setForm({ ...form, wheelchair_accessible: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-gold)]"
              />
              <span>Wheelchair-Accessible Seating Path</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={form.is_available}
                onChange={(e) => setForm({ ...form, is_available: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-gold)]"
              />
              <span>Table Available for Assignment</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="btn-outline rounded-xl px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn-gold rounded-xl px-5 py-2 text-xs disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Save Table'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
