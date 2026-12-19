import React, { useEffect, useState } from 'react';
import { Download, FileText, Printer } from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner } from '../components/StatusFeedback';

export function ReportsPage() {
  const [report, setReport] = useState(null);
  const [tab, setTab] = useState('chart');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadReport = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getReportJson();
      setReport(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport();
  }, []);

  const handleDownload = async (format) => {
    try {
      const blob = await api.downloadReportBlob(format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shaadi-seating-chart.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  if (loading) return <LoadingSpinner label="Generating seating reports..." />;

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">Reports &amp; Exports</h3>
          <p className="text-sm text-sub">
            {report?.event?.event_name} · {report?.event?.event_date} · Plan {report?.plan_id || 'Draft'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => handleDownload('csv')}
            className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
          >
            <Download className="h-4 w-4 text-accent" />
            Download CSV
          </button>
          <button
            type="button"
            onClick={() => handleDownload('pdf')}
            className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
          >
            <FileText className="h-4 w-4" />
            Download Printable PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
          >
            <Printer className="h-4 w-4 text-accent" />
            Print View
          </button>
        </div>
      </div>

      {error && <AlertBanner type="error" message={error} />}

      {/* Report tabs */}
      <div className="no-print flex flex-wrap gap-2">
        {[
          ['chart', 'Final Seating Chart'],
          ['family', 'Family-Wise Report'],
          ['occupancy', 'Table Occupancy'],
          ['wheelchair', 'Wheelchair Accessibility'],
          ['unassigned', 'Unassigned Guests'],
        ].map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
              tab === id ? 'btn-gold' : 'btn-outline'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="surface-card overflow-hidden p-4 sm:p-5">
        <div className="mb-4 border-b border-[var(--border-card)] pb-3">
          <h4 className="font-display text-2xl font-bold text-main">
            {report?.event?.event_name} — {report?.event?.event_date}
          </h4>
          <p className="text-xs text-sub">
            Seated: {report?.summary?.seated_guests} · Confirmed: {report?.summary?.confirmed_guests} · Unassigned: {report?.summary?.unassigned_guests}
          </p>
        </div>

        <div className="overflow-x-auto">
          {tab === 'chart' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-card-alt)] font-bold uppercase text-sub">
                <tr>
                  <th className="px-3 py-2.5">Table</th>
                  <th className="px-3 py-2.5">Seat #</th>
                  <th className="px-3 py-2.5">Guest Name</th>
                  <th className="px-3 py-2.5">Family</th>
                  <th className="px-3 py-2.5">Diet</th>
                  <th className="px-3 py-2.5">Zone / Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-card)]">
                {(report?.seating_chart || []).map((row) => (
                  <tr key={row.guest_id} className="hover:bg-[var(--bg-card-alt)]/50">
                    <td className="px-3 py-2 font-semibold text-main">
                      T{row.table_number} · {row.table_name}
                    </td>
                    <td className="px-3 py-2 text-accent">#{row.seat_number}</td>
                    <td className="px-3 py-2 font-semibold text-main">{row.guest_name}</td>
                    <td className="px-3 py-2 text-sub">{row.family_id}</td>
                    <td className="px-3 py-2 capitalize text-sub">{row.dietary_preferences}</td>
                    <td className="px-3 py-2 capitalize text-sub">
                      {row.temperature_zone}
                      {row.is_grandparent ? ' · Grandparent' : ''}
                      {row.wheelchair_required ? ' · Wheelchair' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'family' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-card-alt)] font-bold uppercase text-sub">
                <tr>
                  <th className="px-3 py-2.5">Family</th>
                  <th className="px-3 py-2.5">Seated Members</th>
                  <th className="px-3 py-2.5">Assigned Tables</th>
                  <th className="px-3 py-2.5">Cohesion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-card)]">
                {(report?.family_report || []).map((f) => (
                  <tr key={f.family_id}>
                    <td className="px-3 py-2 font-semibold text-main">{f.family_name}</td>
                    <td className="px-3 py-2 text-sub">{f.seated_members}</td>
                    <td className="px-3 py-2 text-sub">{f.tables_assigned.join(', ') || '-'}</td>
                    <td className="px-3 py-2 text-accent">{f.is_split ? 'Split' : 'Together'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'occupancy' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-card-alt)] font-bold uppercase text-sub">
                <tr>
                  <th className="px-3 py-2.5">Table</th>
                  <th className="px-3 py-2.5">Zone</th>
                  <th className="px-3 py-2.5">Accessible</th>
                  <th className="px-3 py-2.5">Occupied / Cap</th>
                  <th className="px-3 py-2.5">Fill %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-card)]">
                {(report?.table_occupancy_report || []).map((t) => (
                  <tr key={t.table_id}>
                    <td className="px-3 py-2 font-semibold text-main">{t.table_name}</td>
                    <td className="px-3 py-2 capitalize text-sub">{t.temperature_zone}</td>
                    <td className="px-3 py-2 text-sub">{t.wheelchair_accessible ? 'Yes' : 'No'}</td>
                    <td className="px-3 py-2 text-sub">
                      {t.occupied} / {t.capacity}
                    </td>
                    <td className="px-3 py-2 font-semibold text-accent">{t.occupancy_pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'wheelchair' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-card-alt)] font-bold uppercase text-sub">
                <tr>
                  <th className="px-3 py-2.5">Guest Name</th>
                  <th className="px-3 py-2.5">RSVP</th>
                  <th className="px-3 py-2.5">Assigned Table</th>
                  <th className="px-3 py-2.5">Accessible Verified</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-card)]">
                {(report?.wheelchair_report || []).map((w) => (
                  <tr key={w.guest_id}>
                    <td className="px-3 py-2 font-semibold text-main">{w.full_name}</td>
                    <td className="px-3 py-2 capitalize text-sub">{w.rsvp_status}</td>
                    <td className="px-3 py-2 text-sub">{w.table_name || 'Unassigned'}</td>
                    <td className="px-3 py-2 text-emerald-400">
                      {w.accessible_table_verified ? 'Verified Accessible' : 'Pending / Unassigned'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'unassigned' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-card-alt)] font-bold uppercase text-sub">
                <tr>
                  <th className="px-3 py-2.5">Guest</th>
                  <th className="px-3 py-2.5">Family</th>
                  <th className="px-3 py-2.5">RSVP Status</th>
                  <th className="px-3 py-2.5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-card)]">
                {(report?.unassigned_report || []).map((u) => (
                  <tr key={u.guest_id}>
                    <td className="px-3 py-2 font-semibold text-main">{u.full_name}</td>
                    <td className="px-3 py-2 text-sub">{u.family_id}</td>
                    <td className="px-3 py-2 capitalize text-sub">{u.rsvp_status}</td>
                    <td className="px-3 py-2 text-accent">{u.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
