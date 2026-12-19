import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Modal } from './StatusFeedback';

const STAT_META = {
  total: {
    title: 'Total Invited Guests',
    empty: 'No invited guests found.',
    filter: () => true,
  },
  confirmed: {
    title: 'Confirmed Guests',
    empty: 'No confirmed guests yet.',
    filter: (g) => g.rsvp_status === 'confirmed',
  },
  pending: {
    title: 'Pending RSVPs',
    empty: 'No pending RSVPs.',
    filter: (g) => g.rsvp_status !== 'confirmed' && g.rsvp_status !== 'cancelled',
  },
  cancelled: {
    title: 'Declined / Cancelled Guests',
    empty: 'No declined or cancelled guests.',
    filter: (g) => g.rsvp_status === 'cancelled',
  },
  checked_in: {
    title: 'Actual Arrivals (Checked In)',
    empty: 'No guests have checked in yet.',
    filter: (g) => g.checkin_status === 'checked_in',
  },
  no_show: {
    title: 'No-Show Guests',
    empty: 'No guests marked as no-show.',
    filter: (g) => g.checkin_status === 'no_show',
  },
  walk_in: {
    title: 'Walk-Ins & Extra Guests',
    empty: 'No walk-in or extra family guests registered.',
    filter: (g) => Boolean(g.is_walk_in || g.is_extra_guest),
  },
  seated: {
    title: 'Seated Guests (Occupied Seats)',
    empty: 'No guests are currently assigned to seats.',
    filter: (g) => Boolean(g.assigned_table_id),
  },
  wheelchair: {
    title: 'Wheelchair Guests (Accessible Seating)',
    empty: 'No active wheelchair-requiring guests.',
    filter: (g) => Boolean(g.wheelchair_required) && g.rsvp_status !== 'cancelled',
  },
  warm_zone: {
    title: 'Grandparents & Warm-Zone Guests',
    empty: 'No active grandparents or warm-zone priority guests.',
    filter: (g) => {
      if (g.rsvp_status === 'cancelled') return false;
      const rel = String(g.relationship || '').toLowerCase();
      return Boolean(
        g.is_grandparent ||
          g.warm_zone_required ||
          rel === 'grandfather' ||
          rel === 'grandmother' ||
          rel === 'grandparent'
      );
    },
  },
};

function rsvpBadgeClass(status) {
  if (status === 'confirmed') return 'bg-emerald-500/15 text-emerald-400';
  if (status === 'cancelled') return 'bg-rose-500/15 text-rose-400';
  return 'bg-amber-500/15 text-amber-400';
}

export function StatGuestsModal({ category, onClose, guests = [], families = [], onNavigate }) {
  const [query, setQuery] = useState('');
  const meta = category ? STAT_META[category] : null;

  const familyMap = useMemo(() => {
    const map = {};
    families.forEach((f) => {
      map[f.family_id] = f.family_name || f.family_id;
    });
    return map;
  }, [families]);

  const matchingGuests = useMemo(() => {
    if (!meta) return [];
    const base = guests.filter(meta.filter);
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((g) => {
      const fam = familyMap[g.family_id] || g.family_id || '';
      return `${g.full_name} ${fam} ${g.relationship || ''} ${g.phone || ''} ${g.email || ''} ${g.assigned_table_id || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [guests, meta, query, familyMap]);

  if (!meta) return null;

  const totalCount = guests.filter(meta.filter).length;

  return (
    <Modal
      open={Boolean(category)}
      title={`${meta.title} (${totalCount})`}
      onClose={() => {
        setQuery('');
        onClose();
      }}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, family, table, phone..."
              aria-label="Filter category guests"
              className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-main placeholder:text-sub"
            />
          </div>
          <span className="text-xs font-semibold text-sub">
            Showing {matchingGuests.length} of {totalCount}
          </span>
        </div>

        <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
          {matchingGuests.length === 0 ? (
            <p className="surface-subcard p-4 text-center text-xs text-sub">
              {query.trim() ? 'No guests match your search.' : meta.empty}
            </p>
          ) : (
            matchingGuests.map((g) => {
              const famName = familyMap[g.family_id] || g.family_id || 'General';
              const checkinLabel =
                g.checkin_status === 'checked_in'
                  ? 'Checked In'
                  : g.checkin_status === 'no_show'
                    ? 'No-Show'
                    : 'Not Arrived';
              return (
                <div
                  key={g.guest_id}
                  className="surface-subcard flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-main">
                      {g.full_name}
                      {g.age !== undefined && g.age !== null && g.age !== '' && (
                        <span className="ml-1.5 font-normal text-sub">({g.age} yrs)</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-sub">
                      {famName}
                      {g.relationship ? ` · ${g.relationship}` : ''}
                      {g.phone ? ` · ${g.phone}` : ''}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px] font-semibold">
                      <span className={`rounded px-1.5 py-0.5 uppercase ${rsvpBadgeClass(g.rsvp_status)}`}>
                        {g.rsvp_status || 'pending'}
                      </span>
                      <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 text-sub">
                        {checkinLabel}
                      </span>
                      {g.wheelchair_required && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-400">
                          Wheelchair
                        </span>
                      )}
                      {g.is_grandparent && (
                        <span className="rounded bg-[var(--badge-soft)] px-1.5 py-0.5 text-accent">
                          Grandparent
                        </span>
                      )}
                      {g.is_walk_in && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                          Walk-In
                        </span>
                      )}
                      {g.is_extra_guest && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                          Extra Member
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right">
                    <p className="font-semibold text-accent">
                      {g.assigned_table_id
                        ? `${g.assigned_table_id}${g.assigned_seat_number ? ` · Seat ${g.assigned_seat_number}` : ''}`
                        : 'Unassigned'}
                    </p>
                    <p className="text-[11px] text-sub">{g.guest_id}</p>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border-card)] pt-3">
          {onNavigate && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                onClose();
                onNavigate('guests');
              }}
              className="btn-outline rounded-xl px-3.5 py-2 text-xs"
            >
              Open Guests Tab
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setQuery('');
              onClose();
            }}
            className="btn-gold rounded-xl px-4 py-2 text-xs"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
