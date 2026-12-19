import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

function buildMockFetch(overrides = {}) {
  return vi.fn((url, options = {}) => {
    if (url.endsWith('/auth/login')) {
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          ok: true,
          data: {
            token: 'dev-token-admin',
            user: { sub: '1', email: 'admin@shaadiseating.local', name: 'Aarav Kapoor', role: 'admin' },
          },
        }),
      });
    }
    if (url.endsWith('/dashboard')) {
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          ok: true,
          data: {
            event: { event_name: 'Kapoor & Verma Royal Shaadi', event_date: '2026-12-20', venue_name: 'Udaipur Palace' },
            stats: {
              total_invited_guests: 400,
              confirmed_guests: 341,
              pending_rsvps: 39,
              cancelled_rsvps: 20,
              seated_guests: 341,
              total_capacity: 450,
              available_seats: 109,
              total_tables: 45,
              occupied_tables: 45,
              wheelchair_accessible_seats: 110,
              warm_zone_seats: 120,
              grandparent_count: 20,
              wheelchair_guest_count: 16,
              family_count: 40,
            },
            notifications: [],
            audit_logs: [],
            workflows: [],
          },
        }),
      });
    }
    if (url.includes('/guests') && (!options.method || options.method === 'GET')) {
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          ok: true,
          data: {
            guests: [
              {
                guest_id: 'GST-0001',
                full_name: 'Dada Harishchandra Kapoor',
                age: 82,
                family_id: 'FAM-KAPOOR',
                relationship: 'grandfather',
                rsvp_status: 'confirmed',
                dietary_preferences: 'jain',
                wheelchair_required: true,
                is_grandparent: true,
                assigned_table_id: 'TBL-01',
                assigned_seat_number: 1,
              },
              {
                guest_id: 'GST-0002',
                full_name: 'Riya Verma',
                age: 28,
                family_id: 'FAM-VERMA',
                relationship: 'cousin',
                rsvp_status: 'pending',
                dietary_preferences: 'vegetarian',
                wheelchair_required: false,
                is_grandparent: false,
                assigned_table_id: null,
                assigned_seat_number: null,
              },
            ],
          },
        }),
      });
    }
    if (url.includes('/tables')) {
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          ok: true,
          data: {
            tables: [
              {
                table_id: 'TBL-01',
                table_number: 1,
                table_name: 'Mandap Table 1',
                capacity: 10,
                occupied_seats: 1,
                empty_seats: 9,
                temperature_zone: 'warm',
                wheelchair_accessible: true,
                x_pos: 120,
                y_pos: 140,
                seated_guests: [
                  {
                    guest_id: 'GST-0001',
                    full_name: 'Dada Harishchandra Kapoor',
                    family_id: 'FAM-KAPOOR',
                    relationship: 'grandfather',
                    assigned_seat_number: 1,
                    is_grandparent: true,
                    wheelchair_required: true,
                  },
                ],
              },
              {
                table_id: 'TBL-40',
                table_number: 40,
                table_name: 'Patio Cold 40',
                capacity: 10,
                occupied_seats: 0,
                empty_seats: 10,
                temperature_zone: 'cold_draft',
                wheelchair_accessible: false,
                x_pos: 300,
                y_pos: 520,
                seated_guests: [],
              },
            ],
          },
        }),
      });
    }
    if (url.endsWith('/seating/manual-update') && overrides.rejectManualMove) {
      return Promise.resolve({
        ok: false,
        status: 409,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          ok: false,
          error: {
            code: 'CONFLICT',
            message: 'Grandparent Dada Harishchandra Kapoor requires a warm-zone table.',
          },
        }),
      });
    }
    return Promise.resolve({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        ok: true,
        data: {
          families: [{ family_id: 'FAM-KAPOOR', family_name: 'Kapoor Family', member_count: 1, members: [] }],
          current_plan: {
            plan_id: 'PLN-TEST-1',
            plan_version: 1,
            score: { normalized_score: 91.5, family_cohesion_pct: 95, preferences_met_pct: 90, stability_pct: 100, balance_pct: 80 },
            validation: { valid: true },
            explanations: ['All grandparents seated in warm zone.'],
            table_occupancy: [],
            assignments: [{ guest_id: 'GST-0001', table_id: 'TBL-01', full_name: 'Dada Harishchandra Kapoor', seat_number: 1 }],
          },
          recent_plans: [],
        },
      }),
    });
  });
}

describe('Shaadi Seating Solver Frontend', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders login screen when unauthenticated and allows role selection', () => {
    render(<App />);
    expect(screen.getByText(/Shaadi Seating Solver/i)).toBeInTheDocument();
    expect(screen.getByText(/Coordinator Sign In/i)).toBeInTheDocument();
    expect(screen.getByText(/Wedding Admin/i)).toBeInTheDocument();
    expect(screen.getByText(/Event Staff/i)).toBeInTheDocument();
  });

  it('authenticates, loads live dashboard stats, supports guest search, and displays validation errors on invalid manual move', async () => {
    vi.stubGlobal('fetch', buildMockFetch({ rejectManualMove: true }));

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Enter Shaadi Seating Dashboard/i }));

    // Verify Overview stats
    await waitFor(() => {
      expect(screen.getByText('400')).toBeInTheDocument();
      expect(screen.getByText('341')).toBeInTheDocument();
    });

    // Navigate to Guests & test search filter
    fireEvent.click(screen.getAllByRole('button', { name: /^Guests$/i })[0]);
    await waitFor(() => {
      expect(screen.getAllByText('Dada Harishchandra Kapoor').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Riya Verma').length).toBeGreaterThan(0);
    });
    const filterInput = screen.getByLabelText(/Filter guests by text/i);
    fireEvent.change(filterInput, { target: { value: 'Riya' } });
    expect(screen.queryByText('Dada Harishchandra Kapoor')).not.toBeInTheDocument();
    expect(screen.getAllByText('Riya Verma').length).toBeGreaterThan(0);

    // Navigate to Floor Plan, select Table 1, verify seated guest appears in modal
    fireEvent.click(screen.getAllByRole('button', { name: /^Floor Plan$/i })[0]);
    const t1Btn = await screen.findByRole('button', { name: /Table 1 Mandap Table 1/i });
    fireEvent.pointerDown(t1Btn);
    fireEvent.pointerUp(t1Btn);
    await waitFor(() => {
      expect(screen.getByText(/Members Seated at This Table \(1\)/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Dada Harishchandra Kapoor/i).length).toBeGreaterThan(0);
    });
    // Close Floor Plan modal cleanly before switching tabs
    fireEvent.click(screen.getByRole('button', { name: /Close modal/i }));

    // Navigate to Seating Planner & verify pre-flight constraint guard renders cleanly
    fireEvent.click(screen.getAllByRole('button', { name: /^Seating Planner$/i })[0]);
    await waitFor(() => {
      expect(screen.getByLabelText(/Select Guest/i)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/Select Guest/i), {
      target: { value: 'GST-0001' },
    });
    fireEvent.change(screen.getByLabelText(/Destination Table/i), {
      target: { value: 'TBL-40' },
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Grandparent rule: Dada Harishchandra Kapoor must sit in a Warm-zone table/i)
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Assign \/ Move/i })).toBeDisabled();
    });
  });

  it('supports Guest Invitation Portal and Check-In & QR Desk navigation', async () => {
    vi.stubGlobal('fetch', buildMockFetch());
    render(<App />);

    // Open Guest RSVP & QR Seat Pass Portal from login
    fireEvent.click(screen.getByRole('button', { name: /Open Guest RSVP/i }));
    await waitFor(() => {
      expect(screen.getByText(/Open Your Family Wedding Invitation/i)).toBeInTheDocument();
    });

    // Return to coordinator login & enter dashboard
    fireEvent.click(screen.getByRole('button', { name: /Back to Coordinator Login/i }));
    fireEvent.click(screen.getByRole('button', { name: /Enter Shaadi Seating Dashboard/i }));

    await waitFor(() => {
      expect(screen.getByText('400')).toBeInTheDocument();
    });

    // Navigate to Check-In & QR Desk
    fireEvent.click(screen.getAllByRole('button', { name: /Check-In & QR Desk/i })[0]);
    await waitFor(() => {
      expect(screen.getByText(/Real-Time Gate Check-In & Walk-In Desk/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /QR Scanner & Pass Verify/i })).toBeInTheDocument();
    });
  });
});
