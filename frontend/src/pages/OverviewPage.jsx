import React, { useState } from 'react';
import {
  Accessibility,
  AlertCircle,
  AlertTriangle,
  Armchair,
  Bot,
  CheckCircle2,
  Clock,
  Loader2,
  PlayCircle,
  RotateCcw,
  Send,
  Sparkles,
  Table2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  XCircle,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner, StatCard } from '../components/StatusFeedback';

function DonutChart({ segments, centerLabel, centerSub }) {
  const total = segments.reduce((acc, s) => acc + (s.value || 0), 0);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative h-36 w-36 shrink-0">
        <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="var(--bg-card-alt)"
            strokeWidth="16"
          />
          {total > 0 &&
            segments.map((seg) => {
              const dash = (seg.value / total) * circumference;
              const currentOffset = offset;
              offset += dash;
              if (seg.value <= 0) return null;
              return (
                <circle
                  key={seg.label}
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke={seg.stroke}
                  strokeWidth="16"
                  strokeDasharray={`${dash} ${circumference - dash}`}
                  strokeDashoffset={-currentOffset}
                />
              );
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-display text-2xl font-bold text-main">{centerLabel}</span>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-sub">
            {centerSub}
          </span>
        </div>
      </div>

      <div className="flex-1 space-y-2 w-full">
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <div key={seg.label} className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: seg.stroke }}
                />
                <span className="text-main">{seg.label}</span>
              </div>
              <span className="font-semibold text-sub">
                {seg.value} ({pct}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function OverviewPage({
  dashboard,
  guests = [],
  families = [],
  focusedFamilyId = 'all',
  onFocusFamily,
  loading,
  isAdmin = true,
  onNavigate,
  onQuickOptimize,
  onRefresh,
  optimizing,
}) {
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoBanner, setDemoBanner] = useState(null);
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiReply, setAiReply] = useState(null);

  if (loading && !dashboard) {
    return <LoadingSpinner label="Loading live wedding statistics..." />;
  }

  const focusedFamily =
    focusedFamilyId && focusedFamilyId !== 'all'
      ? families.find((f) => f.family_id === focusedFamilyId) || {
          family_id: focusedFamilyId,
          family_name: focusedFamilyId.replace('FAM-', '').replaceAll('-', ' ') + ' Family',
          members: guests.filter((g) => g.family_id === focusedFamilyId),
        }
      : null;

  const stats = dashboard?.stats || {};
  const plan = dashboard?.current_plan_summary;
  const workflows = dashboard?.workflows || [];
  const auditLogs = dashboard?.audit_logs || [];
  const tableUtil = dashboard?.table_utilization || [];
  const familyDist = dashboard?.family_distribution || [];

  const totalInvited = stats.total_invited_guests || 0;
  const confirmed = stats.confirmed_guests || 0;
  const pending = stats.pending_rsvps || 0;
  const cancelled = stats.cancelled_rsvps || 0;
  const actualArrivals = stats.actual_arrivals || 0;
  const noShows = stats.no_show_guests || 0;
  const walkIns = stats.walk_in_guests || 0;
  const extraGuests = stats.extra_guests || 0;
  const occupiedSeats = stats.occupied_seats ?? stats.seated_guests ?? 0;
  const totalCap = stats.total_capacity || 0;
  const utilPct = stats.capacity_utilization_pct ?? (totalCap > 0 ? Math.round((occupiedSeats / totalCap) * 100) : 0);

  const pct = (n) => (totalInvited > 0 ? Math.round((n / totalInvited) * 100) : 0);

  const handleRunDemoScenario = async (scenario) => {
    setDemoBusy(true);
    setDemoBanner(null);
    try {
      const res = await api.runDemoScenario({ scenario });
      setDemoBanner({ type: 'success', message: res.summary });
      await onRefresh?.();
    } catch (err) {
      setDemoBanner({ type: 'error', message: err.message });
    } finally {
      setDemoBusy(false);
    }
  };

  const handleAskAi = async (mode = 'chat', customQ = null) => {
    const q = (customQ ?? aiQuestion).trim() || 'Summarize attendance and seating health.';
    setAiLoading(true);
    try {
      const res = await api.askAiAssistant({ question: q, mode });
      setAiReply(res);
    } catch (err) {
      setDemoBanner({ type: 'error', message: err.message });
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Demo Mode Indicator */}
      {dashboard?.event?.is_demo_data && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--badge-soft)] px-4 py-2.5 text-xs">
          <span className="font-semibold text-accent">
            DEMO DATA ACTIVE · Simulated 400-Guest Indian Wedding Dataset (Kapoor &amp; Verma Royal Shaadi)
          </span>
          <span className="text-sub">
            {stats.pending_capacity_requests || 0} pending capacity approval(s)
          </span>
        </div>
      )}

      {/* Hero Banner */}
      <div className="surface-panel flex flex-col justify-between gap-4 p-5 sm:p-6 md:flex-row md:items-center">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            Live Operations Command Center
          </p>
          <h3 className="mt-1 font-display text-2xl font-bold text-main sm:text-3xl">
            {dashboard?.event?.venue_name || 'Grand Durbar Ballroom'}
          </h3>
          <p className="mt-1 text-xs text-sub sm:text-sm">
            Event Date: {dashboard?.event?.event_date || '2026-12-20'} ·{' '}
            {stats.family_count || 0} Family Groups · {stats.grandparent_count || 0} Grandparents Protected ·{' '}
            {utilPct}% Hall Utilization
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('checkin')}
            className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs sm:text-sm"
          >
            <UserCheck className="h-4 w-4 text-emerald-400" />
            Gate Check-In
          </button>
          <button
            type="button"
            onClick={() => onNavigate('guests')}
            className="btn-outline rounded-xl px-4 py-2.5 text-xs sm:text-sm"
          >
            Manage Guests
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={optimizing}
              onClick={onQuickOptimize}
              className="btn-gold inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs shadow-sm disabled:opacity-60 sm:text-sm"
            >
              {optimizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {optimizing ? 'Solving CP-SAT...' : 'Run Auto-Seating'}
            </button>
          )}
        </div>
      </div>

      {demoBanner && (
        <AlertBanner
          type={demoBanner.type}
          message={demoBanner.message}
          onClose={() => setDemoBanner(null)}
        />
      )}

      {/* Capacity Alert Banner if pending requests exist */}
      {(stats.pending_capacity_requests || 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-500/10 p-4 text-xs">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="font-bold text-amber-300">
                Capacity Alert: {stats.pending_capacity_requests} Walk-In Overflow Request(s) Pending Admin Approval
              </p>
              <p className="text-sub">
                Tables are never silently overbooked. Review alternative tables or approve extra chairs in Gate Check-In.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('checkin')}
            className="btn-gold rounded-xl px-4 py-2 text-xs"
          >
            Review Capacity Approvals
          </button>
        </div>
      )}

      {/* Hackathon Demo Scenario Bar */}
      {isAdmin && (
        <div className="surface-card flex flex-col justify-between gap-3 p-4 lg:flex-row lg:items-center">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-accent">
              Hackathon Live Scenario Simulator (Demo Mode)
            </p>
            <p className="text-xs text-sub">
              Demonstrate a 400-guest wedding with declines, no-shows, unexpected walk-ins, and real-time capacity protection.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              disabled={demoBusy}
              onClick={() => handleRunDemoScenario('wedding_day_400')}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-2"
            >
              {demoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlayCircle className="h-3.5 w-3.5 text-emerald-400" />}
              Simulate 400-Guest Wedding Day
            </button>
            <button
              type="button"
              disabled={demoBusy}
              onClick={() => handleRunDemoScenario('capacity_crunch_demo')}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-2"
            >
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              Trigger Capacity Alert Demo
            </button>
            <button
              type="button"
              disabled={demoBusy}
              onClick={() => handleRunDemoScenario('reset_400')}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-2"
            >
              <RotateCcw className="h-3.5 w-3.5 text-accent" />
              Reset 400-Guest Demo
            </button>
          </div>
        </div>
      )}

      {/* Persistent Family Focus Bar (kept across Overview <-> Guests <-> Families <-> Planner) */}
      <div className="surface-card flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-accent">
            Family Quick Focus (Synced Across Tabs)
          </p>
          {focusedFamily ? (
            <p className="mt-0.5 text-sm text-main">
              Viewing <strong className="text-accent">{focusedFamily.family_name}</strong> —{' '}
              {(focusedFamily.members || guests.filter((g) => g.family_id === focusedFamily.family_id)).length} member(s),{' '}
              {
                (focusedFamily.members || guests.filter((g) => g.family_id === focusedFamily.family_id)).filter(
                  (m) => m.assigned_table_id
                ).length
              }{' '}
              seated
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-sub">
              Pick any family below to track its members continuously across Overview, Guests, Families, and Seating Planner.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="overview-family-select" className="sr-only">
            Focused family filter
          </label>
          <select
            id="overview-family-select"
            value={focusedFamilyId}
            onChange={(e) => onFocusFamily?.(e.target.value)}
            className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
          >
            <option value="all">All Families ({families.length})</option>
            {families.map((f) => (
              <option key={f.family_id} value={f.family_id}>
                {f.family_name} ({f.member_count ?? f.members?.length ?? 0})
              </option>
            ))}
          </select>
          {focusedFamily && (
            <>
              <button
                type="button"
                onClick={() => onNavigate('guests')}
                className="btn-outline rounded-xl px-3 py-2"
              >
                Open in Guests
              </button>
              <button
                type="button"
                onClick={() => onNavigate('planner')}
                className="btn-outline rounded-xl px-3 py-2"
              >
                Seat in Planner
              </button>
              <button
                type="button"
                onClick={() => onFocusFamily?.('all')}
                className="rounded-xl border border-[var(--border-card)] px-2.5 py-2 text-sub hover:text-main"
              >
                Reset
              </button>
            </>
          )}
        </div>
      </div>

      {/* Dashboard Statistics */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Invited Guests"
          value={totalInvited}
          subtitle={`Seated: ${occupiedSeats} · Adults ${stats.adults_count || 0} / Kids ${stats.children_count || 0}`}
          icon={Users}
        />
        <StatCard
          label="Confirmed Guests"
          value={confirmed}
          subtitle={`${pct(confirmed)}% of invite list`}
          icon={UserCheck}
          accent="emerald"
        />
        <StatCard
          label="Pending RSVPs"
          value={pending}
          subtitle="Awaiting confirmation"
          icon={Clock}
          accent="amber"
        />
        <StatCard
          label="Declined / Cancelled"
          value={cancelled}
          subtitle="Excluded from seating"
          icon={XCircle}
          accent="rose"
        />
        <StatCard
          label="Actual Arrivals (Checked In)"
          value={actualArrivals}
          subtitle={`${stats.awaiting_arrival || 0} confirmed awaiting arrival`}
          icon={CheckCircle2}
          accent="emerald"
        />
        <StatCard
          label="No-Show Guests"
          value={noShows}
          subtitle="Seats reclaimable for walk-ins"
          icon={UserX}
          accent="rose"
        />
        <StatCard
          label="Walk-Ins & Extra Guests"
          value={walkIns}
          subtitle={`${extraGuests} extra family member(s)`}
          icon={UserPlus}
          accent="amber"
        />
        <StatCard
          label="Available / Occupied Seats"
          value={`${stats.available_seats || 0} / ${occupiedSeats}`}
          subtitle={`${utilPct}% of ${totalCap} capacity (${stats.occupied_tables || 0}/${stats.total_tables || 0} tables)`}
          icon={Armchair}
        />
        <StatCard
          label="Wheelchair-Accessible Seats"
          value={stats.wheelchair_accessible_seats || 0}
          subtitle={`${stats.wheelchair_guest_count || 0} wheelchair guests`}
          icon={Accessibility}
          accent="emerald"
        />
        <StatCard
          label="Warm-Zone Seats"
          value={stats.warm_zone_seats || 0}
          subtitle={`${stats.grandparent_count || 0} grandparents need warm zone`}
          icon={Table2}
        />
      </div>

      {/* Charts Row: RSVP & Attendance Donut + Table Capacity Utilization */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="surface-card p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h4 className="font-display text-2xl font-bold text-main">
              RSVP &amp; Live Attendance Analytics
            </h4>
            {plan?.score && (
              <span className="rounded-full bg-[var(--badge-soft)] px-3 py-1 text-xs font-bold text-accent">
                Quality Score: {plan.score.normalized_score}/100
              </span>
            )}
          </div>

          <DonutChart
            centerLabel={`${actualArrivals}`}
            centerSub="Checked In"
            segments={[
              { label: 'Checked In (Arrived)', value: actualArrivals, stroke: '#10b981' },
              { label: 'Confirmed (Awaiting)', value: Math.max(0, confirmed - actualArrivals - noShows), stroke: '#d8b26e' },
              { label: 'No-Shows', value: noShows, stroke: '#f97316' },
              { label: 'Pending RSVP', value: pending, stroke: '#eab308' },
              { label: 'Declined', value: cancelled, stroke: '#f43f5e' },
            ]}
          />
        </div>

        {/* Table Capacity Utilization Chart */}
        <div className="surface-card p-5 sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h4 className="font-display text-2xl font-bold text-main">
              Table Capacity Utilization ({utilPct}%)
            </h4>
            <button
              type="button"
              onClick={() => onNavigate('floorplan')}
              className="btn-outline rounded-xl px-3 py-1.5 text-xs"
            >
              Floor Plan
            </button>
          </div>
          <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
            {tableUtil.slice(0, 10).map((t) => (
              <div key={t.table_id} className="text-xs">
                <div className="flex justify-between mb-1">
                  <span className="font-semibold text-main">
                    T{t.table_number} · {t.table_name}{' '}
                    <span className="text-[10px] text-sub">({t.section_name})</span>
                  </span>
                  <span className="text-sub">
                    {t.occupied}/{t.capacity} ({t.checked_in} in)
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-card-alt)]">
                  <div
                    className={`h-full rounded-full transition-all ${
                      t.utilization_pct >= 100
                        ? 'bg-amber-400'
                        : t.utilization_pct > 0
                          ? 'bg-emerald-500'
                          : 'bg-slate-600'
                    }`}
                    style={{ width: `${Math.min(100, t.utilization_pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Family-Wise Distribution + AI Wedding Assistant + Step Functions */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Family Distribution */}
        <div className="surface-card p-5 sm:p-6">
          <h4 className="font-display text-2xl font-bold text-main">
            Family-Wise Guest Distribution
          </h4>
          <p className="mt-1 text-xs text-sub">Top families by attendance status</p>
          <div className="mt-4 space-y-2.5 max-h-64 overflow-y-auto pr-1">
            {familyDist.map((fam) => (
              <div key={fam.family_id} className="surface-subcard p-2.5 text-xs">
                <div className="flex justify-between font-semibold text-main">
                  <span>{fam.family_name}</span>
                  <span className="text-accent">{fam.invited} invited</span>
                </div>
                <p className="mt-0.5 text-[11px] text-sub">
                  {fam.confirmed} confirmed · {fam.checked_in} arrived · {fam.no_show} no-show · {fam.declined} declined
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* AI Wedding Assistant (Bedrock + Local Rule Guardrail) */}
        <div className="surface-card p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
              <Bot className="h-5 w-5 text-accent" />
              AI Seating Advisor
            </h4>
            <span className="rounded-full bg-[var(--badge-soft)] px-2.5 py-0.5 text-[10px] font-bold text-accent">
              {aiReply?.bedrock_configured ? 'Amazon Bedrock' : 'Constraint Advisor'}
            </span>
          </div>
          <p className="mt-1 text-xs text-sub">
            Explains conflicts, attendance patterns, and safe seating adjustments. Hard rules are never overridden.
          </p>

          <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => handleAskAi('conflicts', 'Explain any current seating conflicts.')}
              className="btn-outline rounded-lg px-2.5 py-1"
            >
              Explain Conflicts
            </button>
            <button
              type="button"
              onClick={() => handleAskAi('patterns', 'Summarize arrival and no-show patterns.')}
              className="btn-outline rounded-lg px-2.5 py-1"
            >
              Attendance Patterns
            </button>
            <button
              type="button"
              onClick={() => handleAskAi('recommendations', 'Recommend safe seating adjustments.')}
              className="btn-outline rounded-lg px-2.5 py-1"
            >
              Seat Adjustments
            </button>
          </div>

          <div className="mt-3 flex gap-2">
            <input
              value={aiQuestion}
              onChange={(e) => setAiQuestion(e.target.value)}
              placeholder="Ask about capacity, families, no-shows..."
              className="flex-1 rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-xs text-main"
            />
            <button
              type="button"
              disabled={aiLoading}
              onClick={() => handleAskAi('chat')}
              className="btn-gold inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs"
            >
              {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            </button>
          </div>

          {aiReply && (
            <div className="surface-subcard mt-3 space-y-2 p-3 text-xs">
              <p className="font-semibold text-main">{aiReply.answer}</p>
              <ul className="list-disc pl-4 space-y-1 text-sub">
                {(aiReply.recommendations || []).slice(0, 3).map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ul>
              <p className="text-[10px] text-accent">{aiReply.guardrail_note}</p>
            </div>
          )}
        </div>

        {/* Step Functions + Audit Trail */}
        <div className="surface-panel p-5 sm:p-6">
          <h4 className="font-display text-2xl font-bold text-main">
            Step Functions &amp; Decisions
          </h4>
          <p className="mt-1 text-xs text-sub">
            State-machine executions and latest seating explanations
          </p>

          <div className="mt-4 space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {plan ? (
              <div className="surface-subcard p-3 text-xs">
                <p className="font-bold uppercase tracking-wider text-accent">
                  Active Plan {plan.plan_id}
                </p>
                <ul className="mt-1.5 space-y-1 text-sub">
                  {(plan.explanations || []).slice(0, 3).map((exp, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-400" />
                      <span className="text-main">{exp}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-main">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>No seating plan generated yet. Click &quot;Run Auto-Seating&quot;.</span>
              </div>
            )}

            {workflows.slice(0, 3).map((wf) => (
              <div key={wf.execution_id} className="surface-subcard p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono font-semibold text-accent">
                    {wf.execution_id}
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      wf.status === 'SUCCEEDED'
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : 'bg-rose-500/20 text-rose-400'
                    }`}
                  >
                    {wf.status}
                  </span>
                </div>
                <p className="mt-1 text-sub">
                  Trigger: {wf.trigger} · {wf.steps?.length || 8} steps
                </p>
              </div>
            ))}

            {auditLogs.slice(0, 3).map((log) => (
              <div key={log.audit_id || log.SK} className="surface-subcard p-2.5 text-xs">
                <p className="font-semibold text-main">{log.action}</p>
                <p className="text-sub">By {log.actor}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
