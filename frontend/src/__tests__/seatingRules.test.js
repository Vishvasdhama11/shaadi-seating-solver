import { describe, expect, it } from 'vitest';
import { evaluateTableEligibility, matchesGuestQuery } from '../utils/seatingRules';

describe('evaluateTableEligibility hard constraints', () => {
  const warmWcTable = {
    table_id: 'T1',
    table_name: 'Mandap Warm',
    capacity: 4,
    temperature_zone: 'warm',
    wheelchair_accessible: true,
    is_available: true,
  };
  const modTable = {
    table_id: 'T2',
    table_name: 'Garden Table',
    capacity: 4,
    temperature_zone: 'moderate',
    wheelchair_accessible: false,
    is_available: true,
  };

  it('blocks grandparents from non-warm tables', () => {
    const gp = { guest_id: 'GP1', full_name: 'Dada Ji', relationship: 'grandfather', rsvp_status: 'confirmed' };
    const res = evaluateTableEligibility({ guest: gp, table: modTable, tableGuests: [] });
    expect(res.eligible).toBe(false);
    expect(res.code).toBe('WARM_REQUIRED');
  });

  it('blocks wheelchair users from non-accessible tables', () => {
    const wc = { guest_id: 'W1', full_name: 'Guest W', wheelchair_required: true, rsvp_status: 'confirmed' };
    const res = evaluateTableEligibility({ guest: wc, table: modTable, tableGuests: [] });
    expect(res.eligible).toBe(false);
    expect(res.code).toBe('WHEELCHAIR_REQUIRED');
  });

  it('blocks conflicting guests from sharing a table', () => {
    const g1 = { guest_id: 'U1', full_name: 'Uncle A', rsvp_status: 'confirmed' };
    const g2 = { guest_id: 'U2', full_name: 'Uncle B', rsvp_status: 'confirmed' };
    const res = evaluateTableEligibility({
      guest: g1,
      table: warmWcTable,
      tableGuests: [g2],
      conflictPairs: [['U1', 'U2']],
    });
    expect(res.eligible).toBe(false);
    expect(res.code).toBe('CONFLICT_PAIR');
  });

  it('blocks children without an accompanying adult or designated guardian', () => {
    const childNoGuard = { guest_id: 'C1', full_name: 'Aarav Jr', age: 7, guest_type: 'child', rsvp_status: 'confirmed' };
    expect(evaluateTableEligibility({ guest: childNoGuard, table: warmWcTable, tableGuests: [] }).code).toBe(
      'CHILD_WITH_GUARDIAN'
    );

    const adult = { guest_id: 'A1', full_name: 'Parent A', age: 35, guest_type: 'adult', rsvp_status: 'confirmed' };
    const otherAdult = { guest_id: 'A2', full_name: 'Other Adult', age: 36, guest_type: 'adult', rsvp_status: 'confirmed' };
    const childWithGuard = { ...childNoGuard, guardian_guest_id: 'A1' };

    expect(evaluateTableEligibility({ guest: childWithGuard, table: warmWcTable, tableGuests: [otherAdult] }).code).toBe(
      'CHILD_WITH_GUARDIAN'
    );
    expect(evaluateTableEligibility({ guest: childWithGuard, table: warmWcTable, tableGuests: [adult] }).eligible).toBe(
      true
    );
  });

  it('blocks cancelled guests and full tables with swap hint', () => {
    const cancelled = { guest_id: 'X1', full_name: 'Gone', rsvp_status: 'cancelled' };
    expect(evaluateTableEligibility({ guest: cancelled, table: warmWcTable, tableGuests: [] }).code).toBe(
      'CANCELLED_GUEST'
    );

    const fullGuests = [1, 2, 3, 4].map((i) => ({ guest_id: `G${i}`, age: 30, guest_type: 'adult' }));
    const res = evaluateTableEligibility({
      guest: { guest_id: 'G5', full_name: 'New Guest', age: 30, rsvp_status: 'confirmed' },
      table: warmWcTable,
      tableGuests: fullGuests,
    });
    expect(res.eligible).toBe(false);
    expect(res.code).toBe('TABLE_FULL');
    expect(res.canSwap).toBe(true);
  });

  it('matches guests by Pass ID (#token), SSS2 QR token, and guest ID', () => {
    const guest = {
      guest_id: 'GST-77',
      qr_pass_id: '48B3ED610ABA',
      full_name: 'Rohan Kapoor',
      family_id: 'FAM-KAPOOR',
      relationship: 'cousin',
    };
    expect(matchesGuestQuery(guest, '#48B3ED610ABA', 'Kapoor Family')).toBe(true);
    expect(matchesGuestQuery(guest, '48b3ed610aba', 'Kapoor Family')).toBe(true);
    expect(matchesGuestQuery(guest, 'PASS #48B3ED610ABA', 'Kapoor Family')).toBe(true);
    expect(matchesGuestQuery(guest, 'SSS2.GST-77.deadbeef.cafebabe1234', 'Kapoor Family')).toBe(true);
    expect(matchesGuestQuery(guest, '#NOTFOUND999', 'Kapoor Family')).toBe(false);
  });
});
