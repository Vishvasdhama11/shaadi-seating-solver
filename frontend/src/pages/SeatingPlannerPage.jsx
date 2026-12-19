import React, { useMemo, useState } from 'react';
import {
  Accessibility,
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Eye,
  Flame,
  HelpCircle,
  History,
  Layers,
  Loader2,
  Redo2,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  UserMinus,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner } from '../components/StatusFeedback';
import {
  evaluateTableEligibility,
  getFamilyDisplayName,
  isGrandparentGuest,
} from '../utils/seatingRules';

export function SeatingPlannerPage({
  guests,
  families = [],
  tables,
  conflictPairs = [],
  focusedFamilyId = 'all',
  onFocusFamily,
  seatingData,
  loading,
  isAdmin,
  onRefresh,
}) {
  const [workspaceTab, setWorkspaceTab] = useState('board');
  const [previewResult, setPreviewResult] = useState(null);
  const [alternatives, setAlternatives] = useState([]);
  const [showScoreGuide, setShowScoreGuide] = useState(false);

  // Manual Seat Adjustment controls (#1 & #2)
  const [guestSearch, setGuestSearch] = useState('');
  const [seatStatusFilter, setSeatStatusFilter] = useState('unassigned_first'); // all | unassigned | seated | unassigned_first
  const [sortMode, setSortMode] = useState('unassigned_then_family'); // unassigned_then_family | family | name
  const [moveGuestId, setMoveGuestId] = useState('');
  const [moveTableId, setMoveTableId] = useState('');
  const [swapGuestId, setSwapGuestId] = useState('');

  // Seating Board filters
  const [planSearch, setPlanSearch] = useState('');
  const [zoneFilter, setZoneFilter] = useState('all');
  const [selectedBoardTableId, setSelectedBoardTableId] = useState(null);

  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [conflicts, setConflicts] = useState(null);
  const [dragGuestId, setDragGuestId] = useState(null);
  const [dragOverTableId, setDragOverTableId] = useState(null);

  const currentPlan = seatingData?.current_plan;
  const recentPlans = seatingData?.recent_plans || [];
  const activePlan = previewResult || currentPlan;
  const assignments = useMemo(() => activePlan?.assignments || [], [activePlan]);

  // Build fast assignment map (supports both committed plan and unsaved preview)
  const guestAssignmentMap = useMemo(() => {
    const map = new Map();
    for (const a of assignments) {
      map.set(a.guest_id, a);
    }
    return map;
  }, [assignments]);

  // Build effective guest list enriched with active plan assignment
  const enrichedConfirmedGuests = useMemo(() => {
    return guests
      .filter((g) => g.rsvp_status === 'confirmed')
      .map((g) => {
        const assign = guestAssignmentMap.get(g.guest_id);
        return {
          ...g,
          assigned_table_id: assign ? assign.table_id : null,
          assigned_seat_number: assign ? assign.seat_number : null,
          family_name: getFamilyDisplayName(families, g.family_id),
        };
      });
  }, [guests, guestAssignmentMap, families]);

  const unseatedConfirmed = useMemo(
    () => enrichedConfirmedGuests.filter((g) => !g.assigned_table_id),
    [enrichedConfirmedGuests]
  );

  // Build map of guests per table from active plan
  const guestsByTable = useMemo(() => {
    const map = new Map();
    const gLookup = new Map(enrichedConfirmedGuests.map((g) => [g.guest_id, g]));
    for (const t of tables) {
      map.set(t.table_id, []);
    }
    for (const a of assignments) {
      const list = map.get(a.table_id);
      const guestObj = gLookup.get(a.guest_id) || a;
      if (list) list.push({ ...guestObj, seat_number: a.seat_number });
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.seat_number || 999) - (b.seat_number || 999));
    }
    return map;
  }, [tables, assignments, enrichedConfirmedGuests]);

  // Filtered + Sorted Manual Guest Selector (#2 & #3)
  const filteredManualGuests = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    const list = enrichedConfirmedGuests.filter((g) => {
      if (focusedFamilyId && focusedFamilyId !== 'all' && g.family_id !== focusedFamilyId) {
        return false;
      }
      if (seatStatusFilter === 'unassigned' && g.assigned_table_id) return false;
      if (seatStatusFilter === 'seated' && !g.assigned_table_id) return false;
      if (q) {
        const hay = `${g.full_name} ${g.guest_id} ${g.family_id} ${g.family_name} ${g.assigned_table_id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (seatStatusFilter === 'unassigned_first' || sortMode === 'unassigned_then_family') {
        const aUn = a.assigned_table_id ? 1 : 0;
        const bUn = b.assigned_table_id ? 1 : 0;
        if (aUn !== bUn) return aUn - bUn;
      }
      if (sortMode === 'family' || sortMode === 'unassigned_then_family') {
        const famCmp = (a.family_name || '').localeCompare(b.family_name || '');
        if (famCmp !== 0) return famCmp;
      }
      return (a.full_name || '').localeCompare(b.full_name || '');
    });

    return list;
  }, [enrichedConfirmedGuests, focusedFamilyId, seatStatusFilter, guestSearch, sortMode]);

  const selectedMoveGuest = useMemo(
    () => enrichedConfirmedGuests.find((g) => g.guest_id === moveGuestId) || null,
    [enrichedConfirmedGuests, moveGuestId]
  );

  const selectedTargetTable = useMemo(
    () => tables.find((t) => t.table_id === moveTableId) || null,
    [tables, moveTableId]
  );

  // Annotate every table with live eligibility for the chosen guest (#1)
  const annotatedTables = useMemo(() => {
    return tables
      .map((t) => {
        const tGuests = guestsByTable.get(t.table_id) || [];
        const freeSeats = Math.max(0, Number(t.capacity || 0) - tGuests.length);
        const check = selectedMoveGuest
          ? evaluateTableEligibility({
              guest: selectedMoveGuest,
              table: t,
              tableGuests: tGuests,
              conflictPairs,
            })
          : {
              eligible: t.is_available !== false && freeSeats > 0,
              freeSeats,
              isFull: freeSeats <= 0,
              canSwap: freeSeats <= 0,
              reason: freeSeats > 0 ? `${freeSeats} free seats` : 'Table full',
            };
        return { table: t, tGuests, freeSeats, check };
      })
      .sort((a, b) => {
        if (a.check.eligible !== b.check.eligible) return a.check.eligible ? -1 : 1;
        if (a.freeSeats !== b.freeSeats) return b.freeSeats - a.freeSeats;
        return Number(a.table.table_number || 0) - Number(b.table.table_number || 0);
      });
  }, [tables, guestsByTable, selectedMoveGuest, conflictPairs]);

  const targetCompatibility = useMemo(() => {
    if (!selectedMoveGuest || !selectedTargetTable) return null;
    const tGuests = guestsByTable.get(selectedTargetTable.table_id) || [];
    return evaluateTableEligibility({
      guest: selectedMoveGuest,
      table: selectedTargetTable,
      tableGuests: tGuests,
      conflictPairs,
    });
  }, [selectedMoveGuest, selectedTargetTable, guestsByTable, conflictPairs]);

  // Candidate guests to swap with if selectedTargetTable is 100% full
  const swapCandidates = useMemo(() => {
    if (!selectedMoveGuest || !selectedTargetTable || !targetCompatibility?.isFull) return [];
    const tGuests = guestsByTable.get(selectedTargetTable.table_id) || [];
    const originTable = selectedMoveGuest.assigned_table_id
      ? tables.find((t) => t.table_id === selectedMoveGuest.assigned_table_id)
      : null;
    const originGuestsWithoutMover = originTable
      ? (guestsByTable.get(originTable.table_id) || []).filter(
          (g) => g.guest_id !== selectedMoveGuest.guest_id
        )
      : [];

    return tGuests.filter((candidate) => {
      if (!originTable) return true;
      // Ensure candidate is allowed on mover's old table
      const fakeOriginCheck = evaluateTableEligibility({
        guest: { ...candidate, assigned_table_id: selectedTargetTable.table_id },
        table: { ...originTable, capacity: Number(originTable.capacity) + 1 },
        tableGuests: originGuestsWithoutMover,
        conflictPairs,
      });
      return fakeOriginCheck.eligible;
    });
  }, [selectedMoveGuest, selectedTargetTable, targetCompatibility, guestsByTable, tables, conflictPairs]);

  const changedGuests = useMemo(() => {
    if (!previewResult || !currentPlan) return [];
    const prevMap = new Map(
      (currentPlan.assignments || []).map((a) => [a.guest_id, a.table_id])
    );
    return (previewResult.assignments || []).filter((a) => {
      const oldTid = prevMap.get(a.guest_id);
      return oldTid && oldTid !== a.table_id;
    });
  }, [previewResult, currentPlan]);

  const filteredTablesForBoard = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    return tables.filter((t) => {
      if (zoneFilter !== 'all' && t.temperature_zone !== zoneFilter) return false;
      const members = guestsByTable.get(t.table_id) || [];
      if (focusedFamilyId && focusedFamilyId !== 'all') {
        if (!members.some((m) => m.family_id === focusedFamilyId)) return false;
      }
      if (!q) return true;
      if (`${t.table_name} ${t.table_id} T${t.table_number}`.toLowerCase().includes(q)) return true;
      return members.some((m) =>
        `${m.full_name} ${m.family_id} ${m.family_name}`.toLowerCase().includes(q)
      );
    });
  }, [tables, guestsByTable, planSearch, zoneFilter, focusedFamilyId]);

  if (loading && !seatingData) {
    return <LoadingSpinner label="Loading seating planner and constraint state..." />;
  }

  const handleRunOptimizer = async (savePlan) => {
    setBusy(true);
    setFeedback(null);
    setConflicts(null);
    try {
      const expectedVersion = savePlan ? currentPlan?.plan_version : undefined;
      const res = await api.generateSeating({
        save_plan: savePlan,
        trigger: savePlan ? 'planner_save' : 'planner_preview',
        expected_version: expectedVersion,
      });
      if (savePlan) {
        setPreviewResult(null);
        setAlternatives([]);
        setFeedback({
          type: 'success',
          message: `Seating plan ${res.plan_id} validated and saved (Quality ${res.score?.normalized_score}/100).`,
        });
        await onRefresh();
      } else {
        setPreviewResult(res);
        setFeedback({
          type: 'info',
          message: `Preview ready in ${res.solve_time_ms}ms (Quality ${res.score?.normalized_score}/100). Review changes and click "Save Validated Plan" to publish.`,
        });
      }
    } catch (err) {
      setConflicts(err.details || null);
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleValidatePlan = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.validateSeating({ assignments });
      setFeedback({
        type: res.valid ? 'success' : 'error',
        message: res.valid
          ? `All mandatory wedding rules passed across ${assignments.length} seated guests.`
          : `Found ${res.violation_count} rule issue(s): ${res.violations?.[0]?.message}`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateAlternatives = async () => {
    setBusy(true);
    setFeedback(null);
    setConflicts(null);
    try {
      const res = await api.generateAlternatives({});
      const alts = res.alternatives || [];
      setAlternatives(alts);
      if (alts[0]?.feasible) {
        setPreviewResult(alts[0]);
      }
      setWorkspaceTab('compare');
      setFeedback({
        type: 'info',
        message: `Generated ${alts.length} layout options. Select one below to preview or save.`,
      });
    } catch (err) {
      setConflicts(err.details || null);
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleCommitPreview = async () => {
    if (!previewResult) return;
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await api.generateSeating({
        commit_plan: previewResult,
        expected_version: currentPlan?.plan_version,
      });
      setPreviewResult(null);
      setAlternatives([]);
      setWorkspaceTab('board');
      setFeedback({
        type: 'success',
        message: `Published selected layout as active plan ${saved.plan_id}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleManualMove = async (e) => {
    e.preventDefault();
    if (!moveGuestId || !moveTableId) return;
    if (targetCompatibility && !targetCompatibility.eligible && !targetCompatibility.isFull) {
      setFeedback({ type: 'warning', message: targetCompatibility.reason });
      return;
    }

    const isSwap = Boolean(targetCompatibility?.isFull && swapGuestId);
    if (targetCompatibility?.isFull && !swapGuestId) {
      setFeedback({
        type: 'warning',
        message: 'Target table is full. Pick a guest to swap seats with below, or choose a table with open seats.',
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const prevAssignment = (currentPlan?.assignments || []).find((a) => a.guest_id === moveGuestId);
      const payload = isSwap
        ? {
            action: 'swap',
            guest_id: moveGuestId,
            swap_guest_id: swapGuestId,
            save_plan: true,
            expected_version: currentPlan?.plan_version,
          }
        : {
            action: 'move',
            guest_id: moveGuestId,
            table_id: moveTableId,
            save_plan: true,
            expected_version: currentPlan?.plan_version,
          };

      const res = await api.manualUpdateSeating(payload);
      if (!isSwap && prevAssignment) {
        setUndoStack((prev) => [
          ...prev,
          { guest_id: moveGuestId, from_table_id: prevAssignment.table_id, to_table_id: moveTableId },
        ]);
        setRedoStack([]);
      }
      setPreviewResult(null);
      setSwapGuestId('');
      setFeedback({
        type: 'success',
        message: res?.explanations?.[0] || `${selectedMoveGuest?.full_name || 'Guest'} assigned cleanly.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleUnassignGuest = async (guestId, guestName) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.manualUpdateSeating({
        action: 'unassign',
        guest_id: guestId,
        save_plan: true,
        expected_version: currentPlan?.plan_version,
      });
      setPreviewResult(null);
      setFeedback({
        type: 'info',
        message: `${guestName} removed from seat and moved to Unassigned Queue.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDropGuestOnTable = async (targetTable) => {
    if (!isAdmin || !dragGuestId || !targetTable) return;
    const guestObj = enrichedConfirmedGuests.find((g) => g.guest_id === dragGuestId);
    setDragGuestId(null);
    setDragOverTableId(null);
    if (!guestObj || guestObj.assigned_table_id === targetTable.table_id) return;

    const tGuests = guestsByTable.get(targetTable.table_id) || [];
    const check = evaluateTableEligibility({
      guest: guestObj,
      table: targetTable,
      tableGuests: tGuests,
      conflictPairs,
    });
    if (!check.eligible) {
      setFeedback({ type: 'warning', message: check.reason });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const prevTid = guestObj.assigned_table_id;
      await api.manualUpdateSeating({
        action: 'move',
        guest_id: guestObj.guest_id,
        table_id: targetTable.table_id,
        save_plan: true,
        expected_version: currentPlan?.plan_version,
      });
      if (prevTid) {
        setUndoStack((prev) => [
          ...prev,
          { guest_id: guestObj.guest_id, from_table_id: prevTid, to_table_id: targetTable.table_id },
        ]);
        setRedoStack([]);
      }
      setPreviewResult(null);
      setFeedback({
        type: 'success',
        message: `Moved ${guestObj.full_name} to T${targetTable.table_number} · ${targetTable.table_name}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setBusy(true);
    try {
      await api.manualUpdateSeating({
        action: 'move',
        guest_id: last.guest_id,
        table_id: last.from_table_id,
        save_plan: true,
      });
      setUndoStack((prev) => prev.slice(0, -1));
      setRedoStack((prev) => [...prev, last]);
      setFeedback({ type: 'info', message: `Undid manual move for ${last.guest_id}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleRedo = async () => {
    if (redoStack.length === 0) return;
    const item = redoStack[redoStack.length - 1];
    setBusy(true);
    try {
      await api.manualUpdateSeating({
        action: 'move',
        guest_id: item.guest_id,
        table_id: item.to_table_id,
        save_plan: true,
      });
      setRedoStack((prev) => prev.slice(0, -1));
      setUndoStack((prev) => [...prev, item]);
      setFeedback({ type: 'info', message: `Redid manual move for ${item.guest_id}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleRestorePlan = async (planId) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.restoreSeatingPlan({
        plan_id: planId,
        expected_version: currentPlan?.plan_version,
      });
      setPreviewResult(null);
      setFeedback({
        type: 'success',
        message: `Restored plan ${planId} as ${res.plan?.plan_id}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const grandparentCount = enrichedConfirmedGuests.filter((g) => isGrandparentGuest(g)).length;
  const wheelchairCount = enrichedConfirmedGuests.filter((g) => g.wheelchair_required).length;

  return (
    <div className="space-y-6">
      {/* Header & Main Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">
            Wedding Seating Planner
          </h3>
          <p className="text-sm text-sub">
            Automatically assign every confirmed guest while respecting warm zones, wheelchairs, families, and seating conflicts — or fine-tune manually.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {activePlan && (
            <button
              type="button"
              disabled={busy}
              onClick={handleValidatePlan}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Check Rules
            </button>
          )}
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={handleGenerateAlternatives}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-50"
              >
                <Layers className="h-4 w-4 text-accent" />
                Compare 3 Options
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleRunOptimizer(false)}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-50"
              >
                <Eye className="h-4 w-4 text-accent" />
                Preview Auto-Seat
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => (previewResult ? handleCommitPreview() : handleRunOptimizer(true))}
                className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : previewResult ? (
                  <Save className="h-4 w-4" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {busy ? 'Arranging...' : previewResult ? 'Save This Seating' : 'Auto-Seat & Save'}
              </button>
            </>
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

      {unseatedConfirmed.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
          <div className="flex items-center gap-2.5 text-main">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>{unseatedConfirmed.length}</strong> confirmed guest(s) currently have no seat
              assigned ({unseatedConfirmed.slice(0, 3).map((g) => g.full_name).join(', ')}
              {unseatedConfirmed.length > 3 ? '...' : ''}). Assign them below or run Auto-Seat.
            </span>
          </div>
          {isAdmin && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRunOptimizer(true)}
              className="btn-gold rounded-xl px-3.5 py-1.5 text-xs"
            >
              Auto-Seat All Remaining
            </button>
          )}
        </div>
      )}

      {conflicts && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-5 text-sm text-main">
          <h4 className="font-display text-xl font-bold text-rose-400">
            Cannot Satisfy All Hard Rules (Previous Valid Plan Preserved)
          </h4>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-sub">
            {(conflicts.conflicts || []).map((c, idx) => (
              <li key={idx}>{c.message}</li>
            ))}
          </ul>
          {conflicts.suggestions?.length > 0 && (
            <div className="surface-subcard mt-3 p-3 text-xs">
              <p className="font-bold text-accent">How To Resolve:</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-sub">
                {conflicts.suggestions.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Clear, Plain-English Summary Strip (#5) */}
      {activePlan && (
        <div className="surface-card p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="surface-subcard p-3.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-sub">
                Confirmed Guests Seated
              </p>
              <p className="mt-1 font-display text-3xl font-bold text-main">
                {assignments.length} <span className="text-base font-normal text-sub">/ {enrichedConfirmedGuests.length}</span>
              </p>
              <p className="mt-1 text-xs text-emerald-400">
                {unseatedConfirmed.length === 0
                  ? 'Every confirmed guest has a seat'
                  : `${unseatedConfirmed.length} awaiting seat`}
              </p>
            </div>

            <div className="surface-subcard p-3.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-sub">
                Safety &amp; Comfort Rules
              </p>
              <p className="mt-1 text-sm font-bold text-emerald-400">
                All Hard Rules Protected
              </p>
              <p className="mt-1 text-xs text-sub">
                {grandparentCount} Grandparents Warm · {wheelchairCount} Wheelchair Safe · {(conflictPairs || []).length} Conflict Pairs Apart
              </p>
            </div>

            <div className="surface-subcard p-3.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-sub">
                Families Kept Together
              </p>
              <p className="mt-1 font-display text-3xl font-bold text-accent">
                {activePlan.score?.family_cohesion_pct ?? '-'}%
              </p>
              <p className="mt-1 text-xs text-sub">
                {activePlan.score?.stability_pct ?? 100}% kept same seat as previous plan
              </p>
            </div>

            <div className="surface-subcard p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-sub">
                  Overall Plan Quality
                </p>
                <button
                  type="button"
                  onClick={() => setShowScoreGuide((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  How scored?
                  {showScoreGuide ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              </div>
              <p className="mt-1 font-display text-3xl font-bold text-main">
                {activePlan.score?.normalized_score ?? '-'} <span className="text-base font-normal text-sub">/ 100</span>
              </p>
              <p className="mt-1 truncate text-xs text-sub">
                {previewResult ? 'Unsaved Preview' : `Saved Plan ${activePlan.plan_id}`}
              </p>
            </div>
          </div>

          {showScoreGuide && activePlan.score && (
            <div className="surface-subcard mt-4 space-y-2 p-4 text-xs">
              <p className="font-bold text-accent">
                How the Plan Quality Score ({activePlan.score.normalized_score}/100) is calculated:
              </p>
              <p className="text-sub">
                Hard rules (table capacity, grandparents in warm tables, wheelchair seating, and separating conflicting uncles) are <strong>never</strong> broken. The 0–100 score measures how well optional comfort goals were met:
              </p>
              <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
                <div><strong className="text-main">Family Together:</strong> {activePlan.score.family_cohesion_pct}%</div>
                <div><strong className="text-main">Zone Match:</strong> {activePlan.score.preferences_met_pct}%</div>
                <div><strong className="text-main">Minimal Moves:</strong> {activePlan.score.stability_pct}%</div>
                <div><strong className="text-main">Table Balance:</strong> {activePlan.score.balance_pct}%</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Clean Sub-Navigation Tabs (#5) */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'board', label: 'Seating Board & Manual Assign' },
          { id: 'unassigned', label: `Unassigned Queue (${unseatedConfirmed.length})` },
          { id: 'compare', label: `Compare Options (${alternatives.length || 3})` },
          { id: 'history', label: `Version History (${recentPlans.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setWorkspaceTab(t.id)}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
              workspaceTab === t.id ? 'btn-gold' : 'btn-outline'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Compare Preview Diff */}
      {previewResult && (
        <div className="surface-panel p-4">
          <h4 className="font-display text-xl font-bold text-main">
            Preview Diff: {changedGuests.length} Guest Table Change(s)
          </h4>
          {changedGuests.length === 0 ? (
            <p className="mt-1 text-xs text-sub">
              Zero table changes needed compared to the current saved plan.
            </p>
          ) : (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {changedGuests.slice(0, 12).map((c) => (
                <div key={c.guest_id} className="surface-subcard p-2.5 text-xs">
                  <p className="font-semibold text-main">{c.full_name}</p>
                  <p className="text-accent">
                    {c.previous_table_id} → {c.table_id} (Seat #{c.seat_number})
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 1: SEATING BOARD + ENHANCED MANUAL SEAT ASSIGNMENT (#1, #2, #3) */}
      {workspaceTab === 'board' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left 4 cols: Manual Seat Assignment Panel (#1 & #2) */}
          <div className="surface-panel space-y-4 p-5 xl:col-span-4">
            <div>
              <h4 className="font-display text-2xl font-bold text-main">
                Manual Seat Assignment
              </h4>
              <p className="mt-0.5 text-xs text-sub">
                Search guests, sort by family or seat status, assign an open seat, swap seats, or unassign.
              </p>
            </div>

            {/* Guest Search + Filters (#2 & #3) */}
            <div className="space-y-2.5 text-xs">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sub" />
                <input
                  type="search"
                  value={guestSearch}
                  onChange={(e) => setGuestSearch(e.target.value)}
                  placeholder="Search guest by name, ID, family..."
                  aria-label="Search guest for manual assignment"
                  className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-8 pr-3 text-main placeholder:text-sub"
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="manual-family-filter" className="text-[11px] font-semibold text-sub">
                    Family Group
                  </label>
                  <select
                    id="manual-family-filter"
                    value={focusedFamilyId}
                    onChange={(e) => onFocusFamily?.(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                  >
                    <option value="all">All Families ({families.length})</option>
                    {families.map((f) => (
                      <option key={f.family_id} value={f.family_id}>
                        {f.family_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="manual-sort-mode" className="text-[11px] font-semibold text-sub">
                    Sort Guests By
                  </label>
                  <select
                    id="manual-sort-mode"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                  >
                    <option value="unassigned_then_family">Unassigned First, Then Family</option>
                    <option value="family">Family Name A–Z</option>
                    <option value="name">Guest Name A–Z</option>
                  </select>
                </div>
              </div>

              {/* Seat Status Filter Pills (#2) */}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {[
                  ['unassigned_first', 'Unassigned First'],
                  ['unassigned', `Unassigned (${unseatedConfirmed.length})`],
                  ['seated', 'Seated Only'],
                  ['all', 'All'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSeatStatusFilter(id)}
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      seatStatusFilter === id
                        ? 'bg-[var(--accent-gold)] text-[var(--accent-gold-ink)]'
                        : 'bg-[var(--bg-card-alt)] text-sub hover:text-main'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={handleManualMove} className="space-y-3 border-t border-[var(--border-card)] pt-3 text-xs">
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="move-guest" className="font-semibold text-accent">
                    Select Guest ({filteredManualGuests.length})
                  </label>
                  {selectedMoveGuest?.assigned_table_id && isAdmin && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleUnassignGuest(selectedMoveGuest.guest_id, selectedMoveGuest.full_name)
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400 hover:underline"
                    >
                      <UserMinus className="h-3 w-3" />
                      Remove Seat
                    </button>
                  )}
                </div>
                <select
                  id="move-guest"
                  value={moveGuestId}
                  onChange={(e) => {
                    setMoveGuestId(e.target.value);
                    setSwapGuestId('');
                  }}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="">-- Choose confirmed guest --</option>
                  {filteredManualGuests.map((g) => (
                    <option key={g.guest_id} value={g.guest_id}>
                      {g.assigned_table_id
                        ? `[${g.assigned_table_id} #${g.assigned_seat_number || '?'}] `
                        : '[UNASSIGNED] '}
                      {g.full_name} · {g.family_name}
                      {isGrandparentGuest(g) ? ' (GP/Warm)' : ''}
                      {g.wheelchair_required ? ' (Wheelchair)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {selectedMoveGuest && (
                <div className="surface-subcard p-2.5 text-[11px] text-sub">
                  <p className="font-semibold text-main">
                    {selectedMoveGuest.full_name} · {selectedMoveGuest.family_name}
                  </p>
                  <p className="mt-0.5">
                    Current Seat:{' '}
                    <strong className="text-accent">
                      {selectedMoveGuest.assigned_table_id
                        ? `${selectedMoveGuest.assigned_table_id} (Seat #${selectedMoveGuest.assigned_seat_number})`
                        : 'Not Seated'}
                    </strong>
                    {isGrandparentGuest(selectedMoveGuest) && ' · Needs Warm Table'}
                    {selectedMoveGuest.wheelchair_required && ' · Needs Wheelchair Access'}
                  </p>
                </div>
              )}

              <div>
                <label htmlFor="move-table" className="font-semibold text-accent">
                  Destination Table (Open &amp; Eligible First)
                </label>
                <select
                  id="move-table"
                  value={moveTableId}
                  onChange={(e) => {
                    setMoveTableId(e.target.value);
                    setSwapGuestId('');
                  }}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="">-- Choose destination table --</option>
                  {annotatedTables.map(({ table, freeSeats, check }) => (
                    <option key={table.table_id} value={table.table_id}>
                      {check.eligible ? '✓ ' : check.isFull ? '⇄ FULL · ' : '✕ BLOCKED · '}
                      T{table.table_number} ({table.table_name}) — {freeSeats}/{table.capacity} free · {table.temperature_zone}
                      {table.wheelchair_accessible ? ' · Accessible' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Pre-flight Rule Status Indicator (Prevents Blind 409 Errors!) */}
              {targetCompatibility && (
                <div
                  className={`rounded-xl border p-2.5 text-[11px] ${
                    targetCompatibility.eligible
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : targetCompatibility.isFull
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  }`}
                >
                  {targetCompatibility.reason}
                </div>
              )}

              {/* Optional Seat Swap when Destination Table is Full (#1) */}
              {targetCompatibility?.isFull && (
                <div>
                  <label htmlFor="swap-guest" className="font-semibold text-accent">
                    Swap Seat With Guest At {selectedTargetTable?.table_name}
                  </label>
                  <select
                    id="swap-guest"
                    value={swapGuestId}
                    onChange={(e) => setSwapGuestId(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  >
                    <option value="">-- Choose guest to swap with --</option>
                    {swapCandidates.map((cand) => (
                      <option key={cand.guest_id} value={cand.guest_id}>
                        #{cand.seat_number} {cand.full_name} ({getFamilyDisplayName(families, cand.family_id)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="submit"
                  disabled={
                    !isAdmin ||
                    busy ||
                    !moveGuestId ||
                    !moveTableId ||
                    (targetCompatibility && !targetCompatibility.eligible && !(targetCompatibility.isFull && swapGuestId))
                  }
                  className="btn-gold inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 disabled:opacity-45"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  {targetCompatibility?.isFull && swapGuestId ? 'Swap Seats & Save' : 'Assign / Move'}
                </button>
                <button
                  type="button"
                  disabled={!isAdmin || busy || undoStack.length === 0}
                  onClick={handleUndo}
                  className="btn-outline inline-flex items-center gap-1 rounded-xl px-2.5 py-2 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Undo
                </button>
                <button
                  type="button"
                  disabled={!isAdmin || busy || redoStack.length === 0}
                  onClick={handleRedo}
                  className="btn-outline inline-flex items-center gap-1 rounded-xl px-2.5 py-2 disabled:opacity-40"
                >
                  <Redo2 className="h-3.5 w-3.5" />
                  Redo
                </button>
              </div>
            </form>
          </div>

          {/* Right 8 cols: Interactive Table-by-Table Seating Board */}
          <div className="surface-card p-5 xl:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-card)] pb-3">
              <div>
                <h4 className="font-display text-2xl font-bold text-main">
                  Tables &amp; Seated Guests ({filteredTablesForBoard.length} Tables)
                </h4>
                <p className="text-xs text-sub">
                  Click any guest to select them for move, or remove someone from their seat cleanly.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sub" />
                  <input
                    type="search"
                    value={planSearch}
                    onChange={(e) => setPlanSearch(e.target.value)}
                    placeholder="Find guest or table..."
                    aria-label="Filter assigned seating"
                    className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-1.5 pl-8 pr-3 text-main placeholder:text-sub"
                  />
                </div>
                <select
                  value={zoneFilter}
                  onChange={(e) => setZoneFilter(e.target.value)}
                  aria-label="Filter tables by zone"
                  className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-1.5 text-main"
                >
                  <option value="all">All Zones</option>
                  <option value="warm">Warm Zone</option>
                  <option value="moderate">Moderate Zone</option>
                  <option value="cold_draft">Cold Draft</option>
                </select>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredTablesForBoard.map((t) => {
                const members = guestsByTable.get(t.table_id) || [];
                const cap = Number(t.capacity || 0);
                const free = Math.max(0, cap - members.length);
                const isSelected = selectedBoardTableId === t.table_id;

                  const draggedGuestObj = dragGuestId
                    ? enrichedConfirmedGuests.find((g) => g.guest_id === dragGuestId)
                    : null;
                  const dragCheck =
                    draggedGuestObj && dragOverTableId === t.table_id
                      ? evaluateTableEligibility({
                          guest: draggedGuestObj,
                          table: t,
                          tableGuests: members,
                          conflictPairs,
                        })
                      : null;

                  return (
                  <div
                    key={t.table_id}
                    onDragOver={(e) => {
                      if (!isAdmin || !dragGuestId) return;
                      e.preventDefault();
                      if (dragOverTableId !== t.table_id) setDragOverTableId(t.table_id);
                    }}
                    onDragLeave={() => {
                      if (dragOverTableId === t.table_id) setDragOverTableId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropGuestOnTable(t);
                    }}
                    className={`surface-subcard p-3.5 text-xs transition ${
                      dragCheck
                        ? dragCheck.eligible
                          ? 'ring-2 ring-emerald-500 bg-emerald-500/10'
                          : 'ring-2 ring-rose-500 bg-rose-500/10'
                        : isSelected
                          ? 'ring-2 ring-[var(--accent-gold)]'
                          : ''
                    }`}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedBoardTableId(isSelected ? null : t.table_id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedBoardTableId(isSelected ? null : t.table_id);
                        }
                      }}
                      className="flex cursor-pointer items-center justify-between border-b border-[var(--border-card)] pb-2"
                    >
                      <div>
                        <span className="font-bold text-main">
                          T{t.table_number} · {t.table_name}
                        </span>
                        <span className="ml-2 text-[11px] text-sub">
                          {members.length}/{cap} ({free} free)
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {t.temperature_zone === 'warm' && (
                          <Flame className="h-3.5 w-3.5 text-amber-400" title="Warm Zone" />
                        )}
                        {t.wheelchair_accessible && (
                          <Accessibility className="h-3.5 w-3.5 text-emerald-400" title="Wheelchair Accessible" />
                        )}
                        <span className="rounded bg-[var(--badge-soft)] px-2 py-0.5 capitalize text-accent">
                          {t.temperature_zone}
                        </span>
                      </div>
                    </div>

                    <ul className="mt-2 max-h-44 space-y-1.5 overflow-y-auto pr-1">
                      {members.length === 0 ? (
                        <li className="py-2 italic text-sub">Empty table — {free} open seats</li>
                      ) : (
                        members.map((m) => (
                          <li
                            key={m.guest_id}
                            draggable={isAdmin}
                            onDragStart={() => setDragGuestId(m.guest_id)}
                            onDragEnd={() => {
                              setDragGuestId(null);
                              setDragOverTableId(null);
                            }}
                            className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 ${
                              isAdmin ? 'cursor-grab active:cursor-grabbing' : ''
                            } ${
                              moveGuestId === m.guest_id
                                ? 'bg-[var(--badge-soft)] ring-1 ring-[var(--accent-gold)]'
                                : 'hover:bg-black/10'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setMoveGuestId(m.guest_id);
                                setMoveTableId('');
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="font-semibold text-main">
                                #{m.seat_number} {m.full_name}
                              </span>
                              <span className="ml-1.5 text-[11px] text-sub">
                                · {getFamilyDisplayName(families, m.family_id)}
                              </span>
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleUnassignGuest(m.guest_id, m.full_name)}
                                title="Remove from seat"
                                aria-label={`Remove ${m.full_name} from seat`}
                                className="rounded p-1 text-sub hover:bg-rose-500/15 hover:text-rose-400"
                              >
                                <UserMinus className="h-3 w-3" />
                              </button>
                            )}
                          </li>
                        ))
                      )}
                    </ul>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: UNASSIGNED QUEUE */}
      {workspaceTab === 'unassigned' && (
        <div className="surface-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-card)] pb-3">
            <div>
              <h4 className="font-display text-2xl font-bold text-main">
                Unassigned Confirmed Guests ({unseatedConfirmed.length})
              </h4>
              <p className="text-xs text-sub">
                Select any unassigned confirmed guest to quickly seat them in Manual Seat Assignment or click Auto-Seat.
              </p>
            </div>
            {isAdmin && unseatedConfirmed.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleRunOptimizer(true)}
                className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Auto-Seat All
              </button>
            )}
          </div>

          {unseatedConfirmed.length === 0 ? (
            <div className="py-10 text-center text-sm text-emerald-400">
              All {enrichedConfirmedGuests.length} confirmed guests are currently seated!
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {unseatedConfirmed.map((g) => (
                <div key={g.guest_id} className="surface-subcard flex items-center justify-between p-3 text-xs">
                  <div>
                    <p className="font-semibold text-main">{g.full_name}</p>
                    <p className="text-sub">
                      {g.family_name} · {g.relationship}
                      {isGrandparentGuest(g) ? ' · Needs Warm' : ''}
                      {g.wheelchair_required ? ' · Wheelchair' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMoveGuestId(g.guest_id);
                      setSeatStatusFilter('unassigned');
                      setWorkspaceTab('board');
                    }}
                    className="btn-outline rounded-lg px-2.5 py-1.5 text-accent"
                  >
                    Assign Seat
                  </button>
                </div>
              ))}
            </div>
          )}

          {(activePlan?.unassigned_guests || []).filter((u) => u.rsvp_status !== 'confirmed').length > 0 && (
            <p className="mt-4 text-xs text-sub">
              Note: {activePlan.unassigned_guests.filter((u) => u.rsvp_status !== 'confirmed').length} pending/cancelled invitees are excluded from seating until confirmed.
            </p>
          )}
        </div>
      )}

      {/* TAB 3: COMPARE 3 STRATEGIES */}
      {workspaceTab === 'compare' && (
        <div className="surface-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="font-display text-2xl font-bold text-main">
                Compare 3 Seating Layout Strategies
              </h4>
              <p className="text-xs text-sub">
                Each strategy keeps 100% of hard safety rules intact while prioritizing either Family Cohesion, Minimal Table Moves, or Comfort &amp; Balance.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                disabled={busy}
                onClick={handleGenerateAlternatives}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
              >
                <Layers className="h-3.5 w-3.5 text-accent" />
                Regenerate Options
              </button>
            )}
          </div>

          {alternatives.length === 0 ? (
            <p className="mt-4 text-xs text-sub">
              Click &quot;Compare 3 Options&quot; above to generate Family-First, Minimal-Moves, and Comfort-Balanced alternatives side by side.
            </p>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {alternatives.map((alt) => {
                const selected = previewResult?.strategy_id === alt.strategy_id;
                return (
                  <button
                    key={alt.strategy_id}
                    type="button"
                    onClick={() => setPreviewResult(alt)}
                    className={`rounded-xl border p-4 text-left transition ${
                      selected
                        ? 'border-[var(--accent-gold)] bg-[var(--badge-soft)]'
                        : 'border-[var(--border-card)] bg-[var(--bg-card-alt)] hover:border-[var(--accent-gold)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-main">{alt.strategy_label}</span>
                      <span className="rounded-full bg-[var(--accent-gold)] px-2 py-0.5 text-xs font-bold text-[var(--accent-gold-ink)]">
                        {alt.score?.normalized_score}/100
                      </span>
                    </div>
                    <p className="mt-2 text-xs text-sub">
                      Families Together: {alt.score?.family_cohesion_pct}% · Minimal Moves: {alt.score?.stability_pct}% · Balance: {alt.score?.balance_pct}%
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: VERSION HISTORY */}
      {workspaceTab === 'history' && (
        <div className="surface-panel p-5">
          <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
            <History className="h-5 w-5 text-accent" />
            Saved Seating Plan History ({recentPlans.length})
          </h4>
          <p className="mt-1 text-xs text-sub">
            Restore any previous validated seating snapshot with one click.
          </p>
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {recentPlans.map((p) => {
              const isCurrent = p.plan_id === currentPlan?.plan_id;
              return (
                <div key={p.plan_id} className="surface-subcard flex items-center justify-between gap-2 p-3 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-mono font-bold text-accent">
                      {p.plan_id} {isCurrent ? '(Active)' : ''}
                    </p>
                    <p className="truncate text-sub">
                      {p.trigger} · Quality: {p.score?.normalized_score ?? '-'}/100
                    </p>
                  </div>
                  {isAdmin && !isCurrent && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRestorePlan(p.plan_id)}
                      className="btn-outline shrink-0 rounded-lg px-2.5 py-1"
                    >
                      Restore
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
