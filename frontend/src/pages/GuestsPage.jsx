import React, { useMemo, useState } from 'react';
import {
  Accessibility,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit2,
  Eye,
  Flame,
  Loader2,
  Plus,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, ConfirmDialog, Modal } from '../components/StatusFeedback';
import { getFamilyDisplayName, matchesGuestQuery } from '../utils/seatingRules';

const EMPTY_FORM = {
  full_name: '',
  age: 35,
  family_id: 'FAM-KAPOOR',
  relationship: 'cousin',
  rsvp_status: 'confirmed',
  dietary_preferences: 'vegetarian',
  wheelchair_required: false,
  mobility_required: false,
  warm_seating_preference: false,
  is_grandparent: false,
  phone: '',
  special_notes: '',
};

function sanitizeCsvCell(value) {
  const text = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function GuestsPage({
  guests,
  families,
  globalSearch,
  familyFilter = 'all',
  onFamilyFilterChange,
  rsvpFilter = 'all',
  onRsvpFilterChange,
  isAdmin,
  onRefresh,
}) {
  const [localFamilyFilter, setLocalFamilyFilter] = useState('all');
  const [localRsvpFilter, setLocalRsvpFilter] = useState('all');
  const activeFamilyFilter = onFamilyFilterChange ? familyFilter : localFamilyFilter;
  const setFamilyFilter = onFamilyFilterChange || setLocalFamilyFilter;
  const activeRsvpFilter = onRsvpFilterChange ? rsvpFilter : localRsvpFilter;
  const setRsvpFilter = onRsvpFilterChange || setLocalRsvpFilter;
  const [localSearch, setLocalSearch] = useState('');
  const [sortBy, setSortBy] = useState('full_name');
  const [sortDir, setSortDir] = useState('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedIds, setSelectedIds] = useState([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingGuest, setEditingGuest] = useState(null);
  const [detailsGuest, setDetailsGuest] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importError, setImportError] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const searchTerm = (localSearch || globalSearch || '').trim().toLowerCase();

  const filtered = useMemo(() => {
    const list = guests.filter((g) => {
      if (activeFamilyFilter !== 'all' && g.family_id !== activeFamilyFilter) return false;
      if (activeRsvpFilter !== 'all' && g.rsvp_status !== activeRsvpFilter) return false;
      if (searchTerm) {
        const famName = getFamilyDisplayName(families, g.family_id);
        if (!matchesGuestQuery(g, searchTerm, famName)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      const va = a[sortBy] ?? '';
      const vb = b[sortBy] ?? '';
      if (typeof va === 'number' && typeof vb === 'number') {
        return sortDir === 'asc' ? va - vb : vb - va;
      }
      return sortDir === 'asc'
        ? String(va).localeCompare(String(vb))
        : String(vb).localeCompare(String(va));
    });
    return list;
  }, [guests, families, activeFamilyFilter, activeRsvpFilter, searchTerm, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
    setPage(1);
  };

  const toggleSelect = (gid) => {
    setSelectedIds((prev) =>
      prev.includes(gid) ? prev.filter((id) => id !== gid) : [...prev, gid]
    );
  };

  const toggleSelectPage = () => {
    const pageIds = pageRows.map((g) => g.guest_id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...pageIds])]);
    }
  };

  const handleBulkRsvp = async (nextStatus) => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.bulkUpdateGuests({
        guest_ids: selectedIds,
        updates: { rsvp_status: nextStatus },
      });
      setSelectedIds([]);
      setFeedback({
        type: 'success',
        message: `Bulk updated ${res.updated_count} guest(s) to RSVP '${nextStatus}'.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const openCreate = () => {
    setEditingGuest(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (g) => {
    setEditingGuest(g);
    setForm({
      full_name: g.full_name || '',
      age: g.age ?? 35,
      family_id: g.family_id || 'FAM-GENERAL',
      relationship: g.relationship || 'guest',
      rsvp_status: g.rsvp_status || 'pending',
      dietary_preferences: g.dietary_preferences || 'vegetarian',
      wheelchair_required: Boolean(g.wheelchair_required),
      mobility_required: Boolean(g.mobility_required),
      warm_seating_preference: Boolean(g.warm_seating_preference),
      is_grandparent: Boolean(g.is_grandparent),
      phone: g.phone || '',
      special_notes: g.special_notes || '',
    });
    setModalOpen(true);
  };

  const handleSaveGuest = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      if (editingGuest) {
        await api.updateGuest(editingGuest.guest_id, form);
        setFeedback({ type: 'success', message: `Updated ${form.full_name}.` });
      } else {
        await api.createGuest(form);
        setFeedback({ type: 'success', message: `Added ${form.full_name}.` });
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteGuest = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.deleteGuest(deleteTarget.guest_id);
      setSelectedIds((prev) => prev.filter((id) => id !== deleteTarget.guest_id));
      setFeedback({ type: 'success', message: `Deleted ${deleteTarget.full_name}.` });
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCsvFile = (e) => {
    const file = e.target.files?.[0];
    setImportError('');
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      const msg = 'Invalid file type. Please upload a .csv file (Excel .xlsx/.xls must be exported as CSV first).';
      setImportError(msg);
      setFeedback({ type: 'error', message: msg });
      e.target.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      const msg = 'CSV file exceeds the 2 MB maximum limit.';
      setImportError(msg);
      setFeedback({ type: 'error', message: msg });
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result || ''));
    reader.readAsText(file);
  };

  const handleBulkImport = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setImportError('');
    try {
      const res = await api.importGuests({ csv_text: csvText });
      setFeedback({
        type: 'success',
        message: `Imported ${res.created_count} guests (${res.skipped_count} skipped/duplicates).`,
      });
      setImportOpen(false);
      setCsvText('');
      await onRefresh();
    } catch (err) {
      setImportError(err.message);
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'guest_id',
      'full_name',
      'age',
      'family_id',
      'relationship',
      'rsvp_status',
      'dietary_preferences',
      'wheelchair_required',
      'warm_seating_preference',
      'assigned_table_id',
      'assigned_seat_number',
    ];
    const rows = filtered.map((g) => headers.map((h) => sanitizeCsvCell(g[h])).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'shaadi-guests.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const rsvpBadge = (status) =>
    status === 'confirmed'
      ? 'bg-emerald-500/15 text-emerald-400'
      : status === 'cancelled'
        ? 'bg-rose-500/15 text-rose-400'
        : 'bg-amber-500/15 text-amber-400';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">Guest Registry</h3>
          <p className="text-sm text-sub">
            Showing {filtered.length} of {guests.length} guests (supports up to 400+ guests)
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
          >
            <Download className="h-4 w-4 text-accent" />
            Export Safe CSV
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => {
                  setImportError('');
                  setImportOpen(true);
                }}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
              >
                <Upload className="h-4 w-4 text-accent" />
                Bulk CSV Import
              </button>
              <button
                type="button"
                onClick={openCreate}
                className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
              >
                <UserPlus className="h-4 w-4" />
                Add Guest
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

      {/* Filters */}
      <div className="surface-panel grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <input
          type="search"
          value={localSearch}
          onChange={(e) => {
            setLocalSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Filter by name, ID, relationship..."
          aria-label="Filter guests by text"
          className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main placeholder:text-sub lg:col-span-2"
        />
        <select
          value={activeFamilyFilter}
          onChange={(e) => {
            setFamilyFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
          aria-label="Filter by family"
        >
          <option value="all">All Families</option>
          {families.map((f) => (
            <option key={f.family_id} value={f.family_id}>
              {f.family_name} ({f.member_count ?? 0})
            </option>
          ))}
        </select>
        <select
          value={activeRsvpFilter}
          onChange={(e) => {
            setRsvpFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
          aria-label="Filter by RSVP status"
        >
          <option value="all">All RSVP Statuses</option>
          <option value="confirmed">Confirmed</option>
          <option value="pending">Pending</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {/* Bulk action bar */}
      {isAdmin && selectedIds.length > 0 && (
        <div className="surface-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
          <span className="font-semibold text-accent">
            {selectedIds.length} guest(s) selected
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleBulkRsvp('confirmed')}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              Mark Confirmed
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleBulkRsvp('pending')}
              className="rounded-lg bg-amber-600 px-3 py-1.5 font-bold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              Mark Pending
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleBulkRsvp('cancelled')}
              className="rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              Mark Cancelled
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="btn-outline rounded-lg px-3 py-1.5"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Mobile Card List (Phone view) */}
      <div className="space-y-3 md:hidden">
        {pageRows.map((g) => {
          const checked = selectedIds.includes(g.guest_id);
          return (
            <div
              key={g.guest_id}
              className={`surface-card p-4 transition ${
                checked ? 'ring-2 ring-[var(--accent-gold)]' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  {isAdmin && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${g.full_name}`}
                      checked={checked}
                      onChange={() => toggleSelect(g.guest_id)}
                      className="mt-1 h-4 w-4 cursor-pointer accent-[var(--accent-gold)]"
                    />
                  )}
                  <div>
                    <p className="font-semibold text-main">{g.full_name}</p>
                    <p className="text-xs text-sub">
                      {g.guest_id} · {g.family_id} · Age {g.age}
                    </p>
                  </div>
                </div>
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ${rsvpBadge(g.rsvp_status)}`}>
                  {g.rsvp_status}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-card)] pt-2.5 text-xs">
                <span className="font-medium text-accent">
                  {g.assigned_table_id
                    ? `${g.assigned_table_id} · Seat #${g.assigned_seat_number || '-'}`
                    : 'Unassigned'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setDetailsGuest(g)}
                    className="btn-outline rounded-lg px-2.5 py-1 text-xs"
                    aria-label={`View ${g.full_name}`}
                  >
                    View
                  </button>
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEdit(g)}
                        className="btn-outline rounded-lg px-2.5 py-1 text-xs"
                        aria-label={`Edit ${g.full_name}`}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(g)}
                        className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-400"
                        aria-label={`Delete ${g.full_name}`}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Tablet / Desktop Table */}
      <div className="surface-card hidden overflow-hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border-card)] bg-[var(--bg-card-alt)] text-xs font-bold uppercase tracking-wider text-sub">
              <tr>
                {isAdmin && (
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all guests on page"
                      checked={
                        pageRows.length > 0 &&
                        pageRows.every((g) => selectedIds.includes(g.guest_id))
                      }
                      onChange={toggleSelectPage}
                      className="h-4 w-4 cursor-pointer accent-[var(--accent-gold)]"
                    />
                  </th>
                )}
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('full_name')}
                    className="inline-flex items-center gap-1 hover:text-main"
                  >
                    Guest <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('family_id')}
                    className="inline-flex items-center gap-1 hover:text-main"
                  >
                    Family <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('rsvp_status')}
                    className="inline-flex items-center gap-1 hover:text-main"
                  >
                    RSVP <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Needs &amp; Diet</th>
                <th className="px-4 py-3">Seat Assignment</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-card)]">
              {pageRows.map((g) => {
                const checked = selectedIds.includes(g.guest_id);
                return (
                  <tr
                    key={g.guest_id}
                    className={`transition hover:bg-[var(--bg-card-alt)]/70 ${
                      checked ? 'bg-[var(--badge-soft)]' : ''
                    }`}
                  >
                    {isAdmin && (
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${g.full_name}`}
                          checked={checked}
                          onChange={() => toggleSelect(g.guest_id)}
                          className="h-4 w-4 cursor-pointer accent-[var(--accent-gold)]"
                        />
                      </td>
                    )}
                    <td className="px-4 py-3">
                      <p className="font-semibold text-main">{g.full_name}</p>
                      <p className="text-xs text-sub">
                        {g.guest_id} · Age {g.age} · {g.relationship}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-sub">{g.family_id}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${rsvpBadge(
                          g.rsvp_status
                        )}`}
                      >
                        {g.rsvp_status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="rounded bg-[var(--bg-card-alt)] px-2 py-0.5 capitalize text-sub">
                          {g.dietary_preferences}
                        </span>
                        {(g.is_grandparent || g.warm_seating_preference) && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-400">
                            <Flame className="h-3 w-3" /> Warm
                          </span>
                        )}
                        {g.wheelchair_required && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 font-semibold text-sky-400">
                            <Accessibility className="h-3 w-3" /> Access
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold text-accent">
                      {g.assigned_table_id
                        ? `${g.assigned_table_id} · Seat #${g.assigned_seat_number || '-'}`
                        : 'Unassigned'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDetailsGuest(g)}
                          className="rounded-lg p-1.5 text-sub hover:bg-[var(--bg-card-alt)] hover:text-main"
                          aria-label={`View ${g.full_name}`}
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(g)}
                              className="rounded-lg p-1.5 text-sub hover:bg-[var(--bg-card-alt)] hover:text-main"
                              aria-label={`Edit ${g.full_name}`}
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(g)}
                              className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                              aria-label={`Delete ${g.full_name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-sub">
                    No matching guests found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination Bar (shared mobile + desktop) */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-sub">
        <div className="flex items-center gap-2">
          <span>
            Page <strong className="text-main">{safePage}</strong> of{' '}
            <strong className="text-main">{totalPages}</strong> ({filtered.length} matching)
          </span>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            aria-label="Rows per page"
            className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2 py-1 text-main"
          >
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="btn-outline inline-flex items-center gap-1 rounded-lg px-2.5 py-1 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Prev
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="btn-outline inline-flex items-center gap-1 rounded-lg px-2.5 py-1 disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Delete Confirmation Dialog (never blocked by browser confirm) */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Guest"
        message={`Remove ${deleteTarget?.full_name} (${deleteTarget?.guest_id}) permanently from the guest registry?`}
        confirmLabel="Delete Guest"
        danger
        busy={busy}
        onConfirm={confirmDeleteGuest}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Add / Edit Guest Modal */}
      <Modal
        open={modalOpen}
        title={editingGuest ? `Edit ${editingGuest.full_name}` : 'Add Wedding Guest'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSaveGuest} className="space-y-4 text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="guest-name" className="text-xs font-semibold text-accent">
                Full Name
              </label>
              <input
                id="guest-name"
                required
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="guest-age" className="text-xs font-semibold text-accent">
                Age
              </label>
              <input
                id="guest-age"
                type="number"
                min={0}
                max={120}
                required
                value={form.age}
                onChange={(e) => setForm({ ...form, age: Number(e.target.value) })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="guest-family" className="text-xs font-semibold text-accent">
                Family ID
              </label>
              <input
                id="guest-family"
                value={form.family_id}
                onChange={(e) => setForm({ ...form, family_id: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>
            <div>
              <label htmlFor="guest-rel" className="text-xs font-semibold text-accent">
                Relationship
              </label>
              <select
                id="guest-rel"
                value={form.relationship}
                onChange={(e) => setForm({ ...form, relationship: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="grandfather">Grandfather (Dada/Nana)</option>
                <option value="grandmother">Grandmother (Dadi/Nani)</option>
                <option value="uncle">Uncle</option>
                <option value="aunt">Aunt</option>
                <option value="parent">Parent</option>
                <option value="sibling">Sibling</option>
                <option value="cousin">Cousin</option>
                <option value="friend">Friend</option>
              </select>
            </div>
            <div>
              <label htmlFor="guest-rsvp" className="text-xs font-semibold text-accent">
                RSVP Status
              </label>
              <select
                id="guest-rsvp"
                value={form.rsvp_status}
                onChange={(e) => setForm({ ...form, rsvp_status: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              >
                <option value="confirmed">Confirmed</option>
                <option value="pending">Pending</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
            <div>
              <label htmlFor="guest-diet" className="text-xs font-semibold text-accent">
                Dietary Preference
              </label>
              <select
                id="guest-diet"
                value={form.dietary_preferences}
                onChange={(e) => setForm({ ...form, dietary_preferences: e.target.value })}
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

          <div className="surface-subcard grid grid-cols-1 gap-3 p-3 text-xs sm:grid-cols-2">
            {[
              ['wheelchair_required', 'Wheelchair Required'],
              ['mobility_required', 'Mobility Support'],
              ['warm_seating_preference', 'Prefer Warm Seating'],
              ['is_grandparent', 'Grandparent (Hard Warm Rule)'],
            ].map(([field, label]) => (
              <label key={field} className="flex cursor-pointer items-center gap-2">
                <input
                  id={`guest-${field}`}
                  name={field}
                  type="checkbox"
                  checked={form[field]}
                  onChange={(e) => setForm({ ...form, [field]: e.target.checked })}
                  className="h-4 w-4 accent-[var(--accent-gold)]"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div>
            <label htmlFor="guest-phone" className="text-xs font-semibold text-accent">
              WhatsApp / Mobile Number (Optional)
            </label>
            <input
              id="guest-phone"
              name="phone"
              type="tel"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="e.g. 919876543210"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
            />
          </div>

          <div>
            <label htmlFor="guest-notes" className="text-xs font-semibold text-accent">
              Special Notes
            </label>
            <textarea
              id="guest-notes"
              name="special_notes"
              rows={2}
              value={form.special_notes}
              onChange={(e) => setForm({ ...form, special_notes: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
            />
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
              className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs disabled:opacity-60"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {busy ? 'Saving...' : 'Save Guest'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Bulk CSV Import Modal */}
      <Modal
        open={importOpen}
        title="Bulk CSV Guest Import"
        onClose={() => {
          setImportOpen(false);
          setImportError('');
        }}
      >
        <form onSubmit={handleBulkImport} className="space-y-4 text-sm">
          {importError && (
            <AlertBanner
              type="error"
              message={importError}
              onDismiss={() => setImportError('')}
            />
          )}
          <p className="text-xs text-sub">
            Upload a validated <code>.csv</code> file (max 2 MB, max 450 rows) with header{' '}
            <code>full_name, age, family_id, relationship, rsvp_status, dietary_preferences, wheelchair_required, is_grandparent</code>
          </p>
          <input
            id="guest-csv-file"
            name="guest_csv_file"
            type="file"
            accept=".csv,text/csv"
            onChange={handleCsvFile}
            className="text-xs text-main"
          />
          <textarea
            id="guest-csv-text"
            name="guest_csv_text"
            rows={8}
            required
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="full_name,age,family_id,relationship,rsvp_status,dietary_preferences,wheelchair_required,is_grandparent"
            className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] p-3 font-mono text-xs text-main"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="btn-outline rounded-xl px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn-gold rounded-xl px-5 py-2 text-xs disabled:opacity-60"
            >
              {busy ? 'Importing...' : 'Import Guests'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Guest Details Modal */}
      <Modal
        open={Boolean(detailsGuest)}
        title={detailsGuest?.full_name || 'Guest Details'}
        onClose={() => setDetailsGuest(null)}
      >
        {detailsGuest && (
          <div className="space-y-2 text-sm text-sub">
            <p><span className="font-semibold text-accent">Guest ID:</span> <span className="text-main">{detailsGuest.guest_id}</span></p>
            <p><span className="font-semibold text-accent">Family:</span> <span className="text-main">{detailsGuest.family_id}</span></p>
            <p><span className="font-semibold text-accent">Age / Relationship:</span> <span className="text-main">{detailsGuest.age} · {detailsGuest.relationship}</span></p>
            <p><span className="font-semibold text-accent">RSVP:</span> <span className="capitalize text-main">{detailsGuest.rsvp_status}</span></p>
            <p><span className="font-semibold text-accent">Dietary:</span> <span className="capitalize text-main">{detailsGuest.dietary_preferences}</span></p>
            <p><span className="font-semibold text-accent">Wheelchair:</span> <span className="text-main">{detailsGuest.wheelchair_required ? 'Yes (Hard Constraint)' : 'No'}</span></p>
            <p><span className="font-semibold text-accent">Warm Zone Required:</span> <span className="text-main">{detailsGuest.is_grandparent ? 'Yes (Grandparent Hard Rule)' : detailsGuest.warm_seating_preference ? 'Preferred' : 'Standard'}</span></p>
            <p><span className="font-semibold text-accent">Assigned Seat:</span> <span className="text-main">{detailsGuest.assigned_table_id ? `${detailsGuest.assigned_table_id} Seat #${detailsGuest.assigned_seat_number}` : 'Unassigned'}</span></p>
            {detailsGuest.special_notes && (
              <p><span className="font-semibold text-accent">Notes:</span> <span className="text-main">{detailsGuest.special_notes}</span></p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
