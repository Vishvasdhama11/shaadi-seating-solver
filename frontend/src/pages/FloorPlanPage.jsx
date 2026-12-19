import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Accessibility,
  ArrowRightLeft,
  Flame,
  LayoutGrid,
  Map as MapIcon,
  Move,
  Snowflake,
  Sparkles,
  UserMinus,
  UserPlus,
  Users,
  Utensils,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, Modal } from '../components/StatusFeedback';
import {
  evaluateTableEligibility,
  getFamilyDisplayName,
  isGrandparentGuest,
} from '../utils/seatingRules';

const LOGICAL_WIDTH = 1220;
const LOGICAL_HEIGHT = 820;

export function FloorPlanPage({
  tables,
  guests = [],
  families = [],
  conflictPairs = [],
  focusedTableId = null,
  onSelectTableFocus,
  isAdmin,
  onRefresh,
}) {
  const containerRef = useRef(null);
  const [dragging, setDragging] = useState(null);
  const [localCoords, setLocalCoords] = useState({});
  const [selectedTableId, setSelectedTableId] = useState(focusedTableId || null);
  const [modalOpen, setModalOpen] = useState(Boolean(focusedTableId));
  const [viewMode, setViewMode] = useState('canvas');
  const [moveGuestId, setMoveGuestId] = useState('');
  const [targetTableId, setTargetTableId] = useState('');
  const [assignGuestId, setAssignGuestId] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    if (focusedTableId) {
      setSelectedTableId(focusedTableId);
      setModalOpen(true);
      onSelectTableFocus?.(null);
    }
  }, [focusedTableId, onSelectTableFocus]);

  const selectedTable = tables.find((t) => t.table_id === selectedTableId) || null;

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

  const eligibleUnseatedOrConfirmed = useMemo(() => {
    if (!selectedTable) return [];
    const seatedAtSelected = selectedTable.seated_guests || [];
    return guests
      .filter((g) => g.rsvp_status === 'confirmed' && g.assigned_table_id !== selectedTable.table_id)
      .map((g) => ({
        guest: g,
        check: evaluateTableEligibility({
          guest: g,
          table: selectedTable,
          tableGuests: seatedAtSelected,
          conflictPairs,
        }),
      }))
      .filter((item) => item.check.eligible)
      .sort((a, b) => {
        const aUn = a.guest.assigned_table_id ? 1 : 0;
        const bUn = b.guest.assigned_table_id ? 1 : 0;
        if (aUn !== bUn) return aUn - bUn;
        return (a.guest.full_name || '').localeCompare(b.guest.full_name || '');
      });
  }, [selectedTable, guests, conflictPairs]);

  const getPos = (t) => {
    const override = localCoords[t.table_id];
    return {
      x: override ? override.x : t.x_pos ?? 120,
      y: override ? override.y : t.y_pos ?? 130,
    };
  };

  const openTableMembers = (t) => {
    setSelectedTableId(t.table_id);
    setMoveGuestId(t.seated_guests?.[0]?.guest_id || '');
    setTargetTableId('');
    setAssignGuestId('');
    setModalOpen(true);
  };

  const clientToLogical = (clientX, clientY, rect) => ({
    x: Math.max(48, Math.min(LOGICAL_WIDTH - 48, Math.round(((clientX - rect.left) / rect.width) * LOGICAL_WIDTH))),
    y: Math.max(105, Math.min(LOGICAL_HEIGHT - 50, Math.round(((clientY - rect.top) / rect.height) * LOGICAL_HEIGHT))),
  });

  const handlePointerDown = (e, t) => {
    if (!isAdmin) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const pos = getPos(t);
    const pt = clientToLogical(e.clientX, e.clientY, rect);
    setDragging({
      tableId: t.table_id,
      startX: pos.x,
      startY: pos.y,
      offsetX: pt.x - pos.x,
      offsetY: pt.y - pos.y,
      moved: false,
    });
  };

  const handlePointerMove = (e) => {
    if (!dragging || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pt = clientToLogical(e.clientX, e.clientY, rect);
    const x = Math.max(48, Math.min(LOGICAL_WIDTH - 48, Math.round(pt.x - dragging.offsetX)));
    const y = Math.max(105, Math.min(LOGICAL_HEIGHT - 50, Math.round(pt.y - dragging.offsetY)));
    const dist = Math.hypot(x - dragging.startX, y - dragging.startY);
    if (dist < 6 && !dragging.moved) return;
    setDragging((prev) => (prev ? { ...prev, moved: true } : null));
    setLocalCoords((prev) => ({
      ...prev,
      [dragging.tableId]: { x, y },
    }));
  };

  const handlePointerUp = async (t) => {
    if (!dragging) {
      if (t) openTableMembers(t);
      return;
    }
    const { tableId: tid, moved } = dragging;
    const coords = localCoords[tid];
    setDragging(null);
    if (!moved) {
      const clickedTable = tables.find((item) => item.table_id === tid) || t;
      if (clickedTable) openTableMembers(clickedTable);
      return;
    }
    if (!coords) return;
    try {
      await api.updateTable(tid, { x_pos: coords.x, y_pos: coords.y });
      setFeedback({ type: 'success', message: `Saved floor position for ${tid}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleMoveGuestOnFloorPlan = async () => {
    if (!moveGuestId || !targetTableId) return;
    const guestObj = guests.find((g) => g.guest_id === moveGuestId);
    const destObj = tables.find((t) => t.table_id === targetTableId);
    const check = evaluateTableEligibility({
      guest: guestObj,
      table: destObj,
      tableGuests: guestsByTableMap.get(targetTableId) || [],
      conflictPairs,
    });
    if (!check.eligible) {
      setFeedback({ type: 'warning', message: check.reason });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.manualUpdateSeating({
        action: 'move',
        guest_id: moveGuestId,
        table_id: targetTableId,
        save_plan: true,
      });
      setFeedback({
        type: 'success',
        message: `Moved ${guestObj?.full_name || moveGuestId} to ${destObj?.table_name || targetTableId} (${res.plan?.plan_id || 'saved'}).`,
      });
      setMoveGuestId('');
      setTargetTableId('');
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignGuestToSelectedTable = async () => {
    if (!selectedTable || !assignGuestId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'move',
        guest_id: assignGuestId,
        table_id: selectedTable.table_id,
        save_plan: true,
      });
      setAssignGuestId('');
      setFeedback({
        type: 'success',
        message: `Assigned guest cleanly to ${selectedTable.table_name}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleUnassignFromTable = async (guest) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'unassign',
        guest_id: guest.guest_id,
        save_plan: true,
      });
      setFeedback({
        type: 'info',
        message: `Removed ${guest.full_name} from ${selectedTable?.table_name}.`,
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
          <h3 className="font-display text-3xl font-bold text-main">Interactive Venue Floor Plan</h3>
          <p className="text-sm text-sub">
            {isAdmin
              ? 'Click any table circle (T1–T45) to view all seated members or move guests; drag tables to rearrange the ballroom.'
              : 'Click any table circle to inspect who is seated there, warm zones, cold drafts, and wheelchair paths.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] p-1 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('canvas')}
              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold ${
                viewMode === 'canvas' ? 'bg-[var(--badge-soft)] text-accent' : 'text-sub'
              }`}
            >
              <MapIcon className="h-3.5 w-3.5" />
              Map View
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold ${
                viewMode === 'grid' ? 'bg-[var(--badge-soft)] text-accent' : 'text-sub'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Zone Grid
            </button>
          </div>
        </div>
      </div>

      {/* Visual Color Legend */}
      <div className="surface-panel flex flex-wrap items-center gap-4 px-4 py-2.5 text-xs">
        <span className="font-bold uppercase tracking-wider text-accent">Legend:</span>
        <span className="inline-flex items-center gap-1 text-amber-400">
          <Flame className="h-3.5 w-3.5" /> Warm Zone (Grandparents Safe)
        </span>
        <span className="inline-flex items-center gap-1 text-main">
          <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent-gold)]" /> Moderate Zone
        </span>
        <span className="inline-flex items-center gap-1 text-sky-400">
          <Snowflake className="h-3.5 w-3.5" /> Cold Draft Zone
        </span>
        <span className="inline-flex items-center gap-1 text-emerald-400">
          <Accessibility className="h-3.5 w-3.5" /> Wheelchair Accessible
        </span>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {viewMode === 'canvas' ? (
        <div className="surface-card overflow-x-auto p-3 sm:p-4">
          <div
            ref={containerRef}
            onPointerMove={handlePointerMove}
            onPointerUp={() => handlePointerUp(null)}
            onPointerLeave={() => {
              if (dragging) handlePointerUp(null);
            }}
            className="relative aspect-[1220/820] w-full min-w-[700px] select-none overflow-hidden rounded-xl border border-[var(--border-card)] bg-[#0f131a]"
          >
            {/* Warm Pavilion Zone */}
            <div
              style={{ left: '1.8%', top: '8.5%', width: '96.4%', height: '26.2%' }}
              className="absolute rounded-2xl border border-amber-400/35 bg-amber-500/5"
            >
              <span className="pointer-events-none absolute right-3 top-1.5 rounded bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                Warm Comfort Zone (Tables 1–12 · Grandparents Safe)
              </span>
            </div>

            {/* Wheelchair Accessible Corridor */}
            <div
              style={{ left: '1.2%', top: '10%', bottom: '2.4%', width: '2.1%' }}
              className="absolute rounded-full border border-dashed border-emerald-400/40 bg-emerald-500/5"
            />
            <div
              style={{ left: '5%', right: '5%', top: '35.8%', height: '2.7%' }}
              className="absolute flex items-center justify-center rounded-full border border-dashed border-emerald-400/30 bg-emerald-500/5"
            >
              <span className="text-[10px] font-semibold uppercase tracking-widest text-emerald-300/80">
                Wheelchair-Accessible Main Corridor
              </span>
            </div>

            {/* Moderate Main Hall Zone */}
            <div
              style={{ left: '1.8%', top: '39.5%', width: '96.4%', height: '37.8%' }}
              className="absolute rounded-2xl border border-slate-400/20 bg-slate-500/5"
            >
              <span className="pointer-events-none absolute right-3 -top-2.5 z-10 rounded border border-slate-500/40 bg-[#0f131a] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
                Moderate Main Hall (Tables 13–36)
              </span>
            </div>

            {/* Cold Draft Perimeter */}
            <div
              style={{ left: '1.8%', top: '78.5%', width: '96.4%', height: '19%' }}
              className="absolute rounded-2xl border border-sky-400/30 bg-sky-500/5"
            >
              <span className="pointer-events-none absolute right-3 top-1.5 rounded bg-sky-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-300">
                Cold Draft Zone (Tables 37–45 · Patio &amp; AC Perimeter)
              </span>
            </div>

            {/* Stage / Mandap */}
            <div className="absolute left-1/2 top-2 -translate-x-1/2 rounded-xl border border-amber-300/50 bg-amber-400/15 px-6 py-1.5 text-center sm:px-10">
              <p className="flex items-center justify-center gap-2 font-display text-sm font-bold text-amber-200 sm:text-base">
                <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                ROYAL MANDAP &amp; STAGE
              </p>
            </div>

            {/* Entrance / Exit & Food Area */}
            <div className="absolute right-4 top-2 rounded-xl border border-emerald-400/40 bg-emerald-950/75 px-3 py-1.5 text-[10px] font-bold text-emerald-200 sm:text-xs">
              MAIN ENTRANCE / EXIT
            </div>
            <div className="absolute left-4 top-2 flex items-center gap-1.5 rounded-xl border border-amber-300/30 bg-slate-900 px-3 py-1.5 text-[10px] font-bold text-amber-200 sm:text-xs">
              <Utensils className="h-3.5 w-3.5 text-amber-300" />
              BANQUET &amp; CHAAT
            </div>

            {/* Scaled Responsive Tables — zero clipping at any desktop width! */}
            {tables.map((t) => {
              const pos = getPos(t);
              const occ = t.occupied_seats ?? 0;
              const cap = t.capacity || 0;
              const isWarm = t.temperature_zone === 'warm';
              const isCold = t.temperature_zone === 'cold_draft';
              const isSelected = selectedTableId === t.table_id;

              const borderColor = isWarm
                ? 'border-amber-400 bg-amber-950/90'
                : isCold
                  ? 'border-sky-400 bg-sky-950/90'
                  : 'border-amber-200/60 bg-slate-800/95';

              return (
                <button
                  key={t.table_id}
                  type="button"
                  aria-label={`Table ${t.table_number} ${t.table_name} ${occ} of ${cap} occupied. Click to inspect members`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    handlePointerDown(e, t);
                  }}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    handlePointerUp(t);
                  }}
                  style={{
                    left: `${(pos.x / LOGICAL_WIDTH) * 100}%`,
                    top: `${(pos.y / LOGICAL_HEIGHT) * 100}%`,
                  }}
                  className={`absolute flex aspect-square w-[6.6%] min-w-[46px] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 p-1 text-center shadow-lg transition-shadow hover:ring-2 hover:ring-amber-300 ${borderColor} ${
                    isSelected ? 'ring-4 ring-amber-300' : ''
                  } ${isAdmin ? 'cursor-pointer active:cursor-grabbing' : 'cursor-pointer'}`}
                >
                  <div className="flex items-center gap-0.5 text-[10px] font-bold leading-none text-amber-200">
                    <span>T{t.table_number}</span>
                    {t.wheelchair_accessible && <Accessibility className="h-2.5 w-2.5 text-emerald-300" />}
                    {isWarm && <Flame className="h-2.5 w-2.5 text-amber-300" />}
                    {isCold && <Snowflake className="h-2.5 w-2.5 text-sky-300" />}
                  </div>
                  <p className="mt-0.5 text-[11px] font-bold leading-none text-white">
                    {occ}/{cap}
                  </p>
                  <p className="text-[9px] leading-none text-slate-300">{cap - occ} free</p>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        /* Phone & Tablet Friendly Zone Grid View */
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {tables.map((t) => {
            const occ = t.occupied_seats ?? 0;
            const cap = t.capacity || 0;
            const isSelected = selectedTableId === t.table_id;
            return (
              <button
                key={t.table_id}
                type="button"
                onClick={() => openTableMembers(t)}
                className={`surface-card p-3.5 text-left transition ${
                  isSelected ? 'ring-2 ring-[var(--accent-gold)]' : 'hover:border-[var(--accent-gold)]'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-bold text-accent">
                  <span>T{t.table_number}</span>
                  <span>
                    {occ}/{cap}
                  </span>
                </div>
                <p className="mt-1 truncate text-xs font-semibold text-main">{t.table_name}</p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-sub">
                  <span className="capitalize">{t.temperature_zone}</span>
                  {t.wheelchair_accessible && <Accessibility className="h-3.5 w-3.5 text-emerald-400" />}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Selected Table Members Modal (#7 — Instant Clear List When Clicking Any Table!) */}
      <Modal
        open={modalOpen && Boolean(selectedTable)}
        title={
          selectedTable
            ? `Table T${selectedTable.table_number} — ${selectedTable.table_name}`
            : 'Table Members'
        }
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-3xl"
      >
        {selectedTable && (
          <div className="space-y-4 text-xs">
            <div className="surface-subcard flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <p className="font-semibold text-main">
                  Zone: <span className="capitalize text-accent">{selectedTable.temperature_zone}</span> ·{' '}
                  Occupancy: <strong className="text-main">{selectedTable.occupied_seats ?? 0}/{selectedTable.capacity}</strong> ({selectedTable.empty_seats ?? 0} free) ·{' '}
                  {selectedTable.wheelchair_accessible ? 'Wheelchair Accessible' : 'Standard Access'}
                </p>
                {isAdmin && viewMode === 'canvas' && (
                  <p className="mt-0.5 text-[11px] text-sub">
                    Tip: You can also drag table circles directly on the floor plan canvas to move them.
                  </p>
                )}
              </div>
              {isAdmin && viewMode === 'canvas' && (
                <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--badge-soft)] px-2.5 py-1 font-semibold text-accent">
                  <Move className="h-3 w-3" />
                  Draggable
                </span>
              )}
            </div>

            {/* List of All Seated Members (#7) */}
            <div>
              <h5 className="mb-2 flex items-center gap-1.5 font-bold uppercase tracking-wider text-accent">
                <Users className="h-3.5 w-3.5" />
                Members Seated at This Table ({selectedTable.seated_guests?.length || 0})
              </h5>

              {selectedTable.seated_guests?.length ? (
                <div className="grid max-h-[300px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {selectedTable.seated_guests.map((g) => (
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
                      <div className="flex shrink-0 items-center gap-1">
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
                            onClick={() => handleUnassignFromTable(g)}
                            title="Unassign from table"
                            aria-label={`Unassign ${g.full_name}`}
                            className="rounded p-1 text-sub hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <UserMinus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="surface-subcard p-4 text-center text-sub">
                  No guests are currently seated at {selectedTable.table_name}.
                </p>
              )}
            </div>

            {isAdmin && (
              <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-card)] pt-3 sm:grid-cols-2">
                {/* Seat an unassigned/confirmed guest onto this table */}
                <div className="surface-subcard space-y-2 p-3">
                  <p className="flex items-center gap-1.5 font-bold text-accent">
                    <UserPlus className="h-3.5 w-3.5" />
                    Seat Compatible Guest Here
                  </p>
                  <select
                    aria-label="Choose compatible guest to add to table"
                    value={assignGuestId}
                    onChange={(e) => setAssignGuestId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                  >
                    <option value="">
                      {selectedTable.empty_seats > 0
                        ? `-- Choose guest (${eligibleUnseatedOrConfirmed.length} eligible) --`
                        : '-- Table is full --'}
                    </option>
                    {eligibleUnseatedOrConfirmed.map(({ guest }) => (
                      <option key={guest.guest_id} value={guest.guest_id}>
                        {guest.assigned_table_id ? `[${guest.assigned_table_id}] ` : '[UNASSIGNED] '}
                        {guest.full_name} ({getFamilyDisplayName(families, guest.family_id)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !assignGuestId || (selectedTable.empty_seats ?? 0) <= 0}
                    onClick={handleAssignGuestToSelectedTable}
                    className="btn-gold w-full rounded-lg py-1.5 disabled:opacity-45"
                  >
                    Seat Guest at T{selectedTable.table_number}
                  </button>
                </div>

                {/* Move a member out to another table */}
                <div className="surface-subcard space-y-2 p-3">
                  <p className="flex items-center gap-1.5 font-bold text-accent">
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    Move Member to Another Table
                  </p>
                  <select
                    aria-label="Select member to move"
                    value={moveGuestId}
                    onChange={(e) => setMoveGuestId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                  >
                    <option value="">-- Select member --</option>
                    {(selectedTable.seated_guests || []).map((g) => (
                      <option key={g.guest_id} value={g.guest_id}>
                        #{g.assigned_seat_number} {g.full_name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Destination table"
                    value={targetTableId}
                    onChange={(e) => setTargetTableId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                  >
                    <option value="">-- Choose destination table --</option>
                    {tables
                      .filter((t) => t.table_id !== selectedTable.table_id)
                      .map((t) => (
                        <option key={t.table_id} value={t.table_id}>
                          T{t.table_number} · {t.table_name} ({t.empty_seats ?? t.capacity - (t.occupied_seats ?? 0)} free · {t.temperature_zone})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !moveGuestId || !targetTableId}
                    onClick={handleMoveGuestOnFloorPlan}
                    className="btn-outline w-full rounded-lg py-1.5 disabled:opacity-45"
                  >
                    Validate &amp; Move Member
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
