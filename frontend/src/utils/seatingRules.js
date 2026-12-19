export const GRANDPARENT_ROLES = new Set([
  'grandfather',
  'grandmother',
  'grandparent',
  'dada',
  'dadi',
  'nana',
  'nani',
]);

export function isGrandparentGuest(guest) {
  if (!guest) return false;
  if (guest.is_grandparent) return true;
  const rel = String(guest.relationship || '').trim().toLowerCase();
  return GRANDPARENT_ROLES.has(rel);
}

export function getFamilyDisplayName(families, familyId) {
  if (!familyId) return 'General Guests';
  const match = (families || []).find((f) => f.family_id === familyId);
  if (match?.family_name) return match.family_name;
  return familyId.replace(/^FAM-/, '').replaceAll('-', ' ') + ' Family';
}

export function matchesGuestQuery(guest, rawQuery, familyName = '') {
  const raw = String(rawQuery || '').trim().toLowerCase();
  if (!raw) return true;
  const clean = raw.replace(/^pass\s*/i, '').replace(/^#/, '').trim();
  const sss2Parts = raw.startsWith('sss2.') ? raw.split('.') : [];
  const tokenGuestId = sss2Parts.length >= 2 ? sss2Parts[1] : '';
  if (tokenGuestId && String(guest?.guest_id || '').toLowerCase() === tokenGuestId) {
    return true;
  }
  const hay = [
    guest?.full_name,
    guest?.guest_id,
    guest?.qr_pass_id,
    guest?.qr_pass_id ? `#${guest.qr_pass_id}` : '',
    guest?.family_id,
    familyName,
    guest?.relationship,
    guest?.phone,
    guest?.email,
    guest?.assigned_table_id,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return hay.includes(raw) || (clean ? hay.includes(clean) : false);
}

export function evaluateTableEligibility({
  guest,
  table,
  tableGuests = [],
  conflictPairs = [],
}) {
  if (!guest || !table) {
    return { eligible: false, code: 'MISSING_SELECTION', reason: 'Select both a guest and a table.' };
  }
  if (guest.rsvp_status === 'cancelled') {
    return {
      eligible: false,
      code: 'CANCELLED_GUEST',
      reason: 'Cancelled guests cannot be assigned seats. Confirm RSVP first.',
    };
  }
  if (table.is_available === false) {
    return {
      eligible: false,
      code: 'TABLE_UNAVAILABLE',
      reason: `${table.table_name} is marked unavailable.`,
    };
  }
  if (guest.assigned_table_id === table.table_id) {
    return {
      eligible: false,
      code: 'SAME_TABLE',
      reason: `${guest.full_name} is already seated at this table.`,
    };
  }
  if (isGrandparentGuest(guest) && table.temperature_zone !== 'warm') {
    return {
      eligible: false,
      code: 'WARM_REQUIRED',
      reason: `Grandparent rule: ${guest.full_name} must sit in a Warm-zone table (this table is ${table.temperature_zone}).`,
    };
  }
  if (guest.wheelchair_required && !table.wheelchair_accessible) {
    return {
      eligible: false,
      code: 'WHEELCHAIR_REQUIRED',
      reason: `Accessibility rule: ${guest.full_name} requires a wheelchair-accessible table.`,
    };
  }

  const isChild =
    guest.guest_type === 'child' ||
    Boolean(guest.is_child) ||
    (Number.isFinite(Number(guest.age)) && Number(guest.age) < 13);
  if (isChild) {
    const seatedIdsCheck = new Set(tableGuests.map((g) => g.guest_id));
    if (guest.guardian_guest_id && !seatedIdsCheck.has(guest.guardian_guest_id)) {
      return {
        eligible: false,
        code: 'CHILD_WITH_GUARDIAN',
        reason: `Child safety rule: ${guest.full_name} must be seated with their designated guardian.`,
      };
    }
    const hasAdult = tableGuests.some(
      (g) => g.guest_type !== 'child' && !g.is_child && Number(g.age ?? 30) >= 13
    );
    if (!guest.guardian_guest_id && !hasAdult) {
      return {
        eligible: false,
        code: 'CHILD_WITH_GUARDIAN',
        reason: `Child safety rule: ${guest.full_name} requires an accompanying adult at ${table.table_name}.`,
      };
    }
  }

  const seatedIds = new Set(tableGuests.map((g) => g.guest_id));
  for (const pair of conflictPairs || []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const [a, b] = pair;
    if (a === guest.guest_id && seatedIds.has(b)) {
      const other = tableGuests.find((g) => g.guest_id === b);
      return {
        eligible: false,
        code: 'CONFLICT_PAIR',
        reason: `Conflict rule: ${guest.full_name} cannot share a table with ${other?.full_name || b}.`,
      };
    }
    if (b === guest.guest_id && seatedIds.has(a)) {
      const other = tableGuests.find((g) => g.guest_id === a);
      return {
        eligible: false,
        code: 'CONFLICT_PAIR',
        reason: `Conflict rule: ${guest.full_name} cannot share a table with ${other?.full_name || a}.`,
      };
    }
  }

  const cap = Number(table.capacity || 0);
  const occupied = tableGuests.length;
  const freeSeats = Math.max(0, cap - occupied);
  if (freeSeats <= 0) {
    return {
      eligible: false,
      isFull: true,
      canSwap: true,
      freeSeats: 0,
      code: 'TABLE_FULL',
      reason: `${table.table_name} is full (${occupied}/${cap}). Choose "Swap Seat" or unassign a guest first.`,
    };
  }

  return {
    eligible: true,
    isFull: false,
    canSwap: false,
    freeSeats,
    code: 'ELIGIBLE',
    reason: `Valid assignment (${freeSeats} open seat${freeSeats === 1 ? '' : 's'} at ${table.table_name}).`,
  };
}
