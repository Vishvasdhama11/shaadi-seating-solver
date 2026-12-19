import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OverviewPage } from '../pages/OverviewPage';

const SAMPLE_DASHBOARD = {
  event: {
    event_name: 'Kapoor & Verma Royal Shaadi',
    event_date: '2026-12-20',
    venue_name: 'Grand Durbar Ballroom',
    is_demo_data: true,
  },
  stats: {
    total_invited_guests: 4,
    confirmed_guests: 2,
    pending_rsvps: 1,
    cancelled_rsvps: 1,
    actual_arrivals: 1,
    no_show_guests: 1,
    walk_in_guests: 1,
    extra_guests: 0,
    occupied_seats: 2,
    available_seats: 8,
    total_capacity: 10,
    wheelchair_accessible_seats: 4,
    wheelchair_guest_count: 1,
    warm_zone_seats: 4,
    grandparent_count: 1,
  },
  table_utilization: [],
  family_distribution: [],
  notifications: [],
  audit_logs: [],
  workflows: [],
};

const SAMPLE_FAMILIES = [
  { family_id: 'FAM-KAPOOR', family_name: 'Kapoor Family' },
  { family_id: 'FAM-VERMA', family_name: 'Verma Family' },
];

const SAMPLE_GUESTS = [
  {
    guest_id: 'GST-1',
    full_name: 'Dada Harishchandra Kapoor',
    family_id: 'FAM-KAPOOR',
    relationship: 'grandfather',
    rsvp_status: 'confirmed',
    checkin_status: 'checked_in',
    wheelchair_required: true,
    is_grandparent: true,
    assigned_table_id: 'TBL-01',
    assigned_seat_number: 1,
  },
  {
    guest_id: 'GST-2',
    full_name: 'Riya Verma',
    family_id: 'FAM-VERMA',
    relationship: 'cousin',
    rsvp_status: 'pending',
    checkin_status: 'not_arrived',
    wheelchair_required: false,
    is_grandparent: false,
    assigned_table_id: null,
  },
  {
    guest_id: 'GST-3',
    full_name: 'Vikram Mehta',
    family_id: 'FAM-VERMA',
    relationship: 'friend',
    rsvp_status: 'cancelled',
    checkin_status: 'no_show',
    wheelchair_required: false,
    is_grandparent: false,
    assigned_table_id: null,
  },
  {
    guest_id: 'GST-4',
    full_name: 'Kabir Walkin',
    family_id: 'FAM-KAPOOR',
    relationship: 'friend',
    rsvp_status: 'confirmed',
    checkin_status: 'not_arrived',
    is_walk_in: true,
    assigned_table_id: 'TBL-02',
    assigned_seat_number: 3,
  },
];

describe('OverviewPage Demo Removal & Clickable KPI User Drill-Down', () => {
  it('removes demo banner and simulator card while letting Admin & Staff click KPI cards to inspect users', () => {
    render(
      <OverviewPage
        dashboard={SAMPLE_DASHBOARD}
        guests={SAMPLE_GUESTS}
        families={SAMPLE_FAMILIES}
        isAdmin={false}
        onNavigate={vi.fn()}
        loading={false}
      />
    );

    expect(screen.queryByText(/DEMO DATA ACTIVE/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/HACKATHON LIVE SCENARIO SIMULATOR/i)).not.toBeInTheDocument();

    // Staff clicks Pending RSVPs
    fireEvent.click(screen.getByRole('button', { name: /Pending RSVPs/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Riya Verma')).toBeInTheDocument();
    expect(screen.queryByText('Dada Harishchandra Kapoor')).not.toBeInTheDocument();

    // Close and click Actual Arrivals (Checked In)
    fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Actual Arrivals \(Checked In\)/i }));
    expect(screen.getByText('Dada Harishchandra Kapoor')).toBeInTheDocument();
    expect(screen.queryByText('Riya Verma')).not.toBeInTheDocument();

    // Close and click Total Invited Guests (all 4 shown)
    fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Total Invited Guests/i }));
    expect(screen.getByText('Dada Harishchandra Kapoor')).toBeInTheDocument();
    expect(screen.getByText('Riya Verma')).toBeInTheDocument();
    expect(screen.getByText('Vikram Mehta')).toBeInTheDocument();
    expect(screen.getByText('Kabir Walkin')).toBeInTheDocument();
  });
});
