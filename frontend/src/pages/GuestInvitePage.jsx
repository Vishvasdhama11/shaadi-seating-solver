import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Loader2,
  MapPin,
  Plus,
  Share2,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner } from '../components/StatusFeedback';
import { QrPassCard } from '../components/QrPassCard';

export function GuestInvitePage({ initialToken = '', onExitGuestPortal }) {
  const [tokenInput, setTokenInput] = useState(initialToken);
  const [activeToken, setActiveToken] = useState(initialToken);
  const [inviteData, setInviteData] = useState(null);
  const [loading, setLoading] = useState(Boolean(initialToken));
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [expectedAdults, setExpectedAdults] = useState(1);
  const [expectedChildren, setExpectedChildren] = useState(0);
  const [memberDrafts, setMemberDrafts] = useState({});
  const [newMembers, setNewMembers] = useState([]);
  const [newMemberForm, setNewMemberForm] = useState({
    full_name: '',
    guest_type: 'adult',
    age: 30,
    relationship: 'family',
    dietary_preferences: 'vegetarian',
    wheelchair_required: false,
  });

  const loadInvite = useCallback(async (tok) => {
    if (!tok) return;
    setLoading(true);
    setFeedback(null);
    try {
      const data = await api.getPublicInvite(tok);
      setInviteData(data);
      setActiveToken(tok);
      setExpectedAdults(data.family?.expected_adults ?? 1);
      setExpectedChildren(data.family?.expected_children ?? 0);
      const drafts = {};
      for (const m of data.members || []) {
        drafts[m.guest_id] = {
          rsvp_status: m.rsvp_status,
          dietary_preferences: m.dietary_preferences || 'vegetarian',
          wheelchair_required: Boolean(m.wheelchair_required),
          warm_seating_preference: Boolean(m.warm_seating_preference),
        };
      }
      setMemberDrafts(drafts);
      setNewMembers([]);
    } catch (err) {
      setInviteData(null);
      setFeedback({ type: 'error', message: err.message || 'Invalid or expired invitation link.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialToken) {
      loadInvite(initialToken);
    }
  }, [initialToken, loadInvite]);

  const handleOpenToken = (e) => {
    e.preventDefault();
    if (!tokenInput.trim()) {
      setFeedback({ type: 'warning', message: 'Please paste your invitation token before continuing.' });
      return;
    }
    loadInvite(tokenInput.trim());
  };

  const handleAddNewMemberRow = () => {
    if (!newMemberForm.full_name.trim() || newMemberForm.full_name.trim().length < 2) {
      setFeedback({ type: 'warning', message: 'Enter a full name (min 2 characters) before adding.' });
      return;
    }
    if (newMembers.length >= 5) {
      setFeedback({ type: 'warning', message: 'Up to 5 extra family members can be added per update.' });
      return;
    }
    setNewMembers((prev) => [...prev, { ...newMemberForm, full_name: newMemberForm.full_name.trim() }]);
    setNewMemberForm({
      full_name: '',
      guest_type: 'adult',
      age: 30,
      relationship: 'family',
      dietary_preferences: 'vegetarian',
      wheelchair_required: false,
    });
  };

  const handleSubmitRsvp = async (overallStatus = null) => {
    if (!activeToken) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const memberUpdates = Object.entries(memberDrafts).map(([guest_id, draft]) => ({
        guest_id,
        ...draft,
        rsvp_status: overallStatus || draft.rsvp_status,
      }));
      const res = await api.submitPublicInviteRsvp({
        token: activeToken,
        overall_status: overallStatus,
        expected_adults: Number(expectedAdults),
        expected_children: Number(expectedChildren),
        member_updates: memberUpdates,
        new_members: newMembers,
      });
      setInviteData((prev) => ({
        ...prev,
        family: res.family,
        members: res.members,
      }));
      const nextDrafts = {};
      for (const m of res.members || []) {
        nextDrafts[m.guest_id] = {
          rsvp_status: m.rsvp_status,
          dietary_preferences: m.dietary_preferences || 'vegetarian',
          wheelchair_required: Boolean(m.wheelchair_required),
          warm_seating_preference: Boolean(m.warm_seating_preference),
        };
      }
      setMemberDrafts(nextDrafts);
      setNewMembers([]);
      setFeedback({
        type: res.replan_warning ? 'warning' : 'success',
        message: res.replan_warning || 'Your RSVP and digital seat passes have been updated!',
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const members = inviteData?.members || [];
  const confirmedMembers = members.filter((m) => m.rsvp_status === 'confirmed');
  const shareUrl =
    typeof window !== 'undefined' && activeToken
      ? `${window.location.origin}/?invite=${encodeURIComponent(activeToken)}`
      : '';

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] [background-image:var(--bg-canvas-glow)] px-4 py-8 text-main">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-accent" />
            <span className="text-xs font-bold uppercase tracking-[0.2em] text-accent">
              Shaadi Seating Solver · Digital Guest Invitation
            </span>
          </div>
          {onExitGuestPortal && (
            <button
              type="button"
              onClick={onExitGuestPortal}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-accent" />
              Back to Coordinator Login
            </button>
          )}
        </div>

        {/* Token Lookup Box if no token yet */}
        {!inviteData && !loading && (
          <div className="surface-panel p-6 sm:p-8">
            <h2 className="font-display text-3xl font-bold text-main">
              Open Your Family Wedding Invitation
            </h2>
            <p className="mt-1 text-sm text-sub">
              Paste the secure invitation token shared by the wedding host on WhatsApp to confirm your RSVP and view your digital QR seat pass.
            </p>
            <form onSubmit={handleOpenToken} className="mt-5 flex flex-col gap-3 sm:flex-row">
              <input
                id="invite-token-input"
                name="invite_token"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste invitation token..."
                className="flex-1 rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-4 py-2.5 text-sm text-main"
              />
              <button type="submit" className="btn-gold rounded-xl px-6 py-2.5 text-sm">
                View Invitation
              </button>
            </form>
          </div>
        )}

        {feedback && (
          <AlertBanner
            type={feedback.type}
            message={feedback.message}
            onClose={() => setFeedback(null)}
          />
        )}

        {loading && <LoadingSpinner label="Verifying your secure family invitation..." />}

        {inviteData && (
          <>
            {/* Luxury Invitation Header */}
            <div className="surface-panel relative overflow-hidden p-6 sm:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.22em] text-accent">
                    Cordially Invited
                  </p>
                  <h1 className="mt-2 font-display text-4xl font-bold text-main sm:text-5xl">
                    {inviteData.event?.event_name}
                  </h1>
                  <p className="mt-2 text-lg font-semibold text-accent">
                    {inviteData.family?.family_name}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-4 text-xs text-sub">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="h-4 w-4 text-accent" />
                      {inviteData.event?.event_date}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="h-4 w-4 text-accent" />
                      {inviteData.event?.venue_name}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(
                      `Our family invitation for ${inviteData.event?.event_name}: ${shareUrl}`
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
                  >
                    <Share2 className="h-3.5 w-3.5 text-emerald-400" />
                    Share on WhatsApp
                  </a>
                </div>
              </div>

              {/* Quick Confirm / Decline */}
              <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--border-card)] pt-5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSubmitRsvp('confirmed')}
                  className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  Confirm Whole Family
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSubmitRsvp('cancelled')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-400 hover:bg-rose-500/25"
                >
                  <X className="h-4 w-4" />
                  Decline Invitation
                </button>
              </div>
            </div>

            {/* Adults & Children Count + Member Preferences */}
            <div className="surface-card space-y-5 p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
                    <Users className="h-5 w-5 text-accent" />
                    Manage Attendance &amp; Guests
                  </h3>
                  <p className="text-xs text-sub">
                    Specify adults and children attending, update dietary/accessibility needs, or add a family member.
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <label htmlFor="invite-expected-adults" className="flex items-center gap-1.5">
                    <span className="font-semibold text-sub">Adults:</span>
                    <input
                      id="invite-expected-adults"
                      name="expected_adults"
                      type="number"
                      min={0}
                      max={30}
                      value={expectedAdults}
                      onChange={(e) => setExpectedAdults(e.target.value)}
                      className="w-16 rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2 py-1 text-center font-bold text-main"
                    />
                  </label>
                  <label htmlFor="invite-expected-children" className="flex items-center gap-1.5">
                    <span className="font-semibold text-sub">Children:</span>
                    <input
                      id="invite-expected-children"
                      name="expected_children"
                      type="number"
                      min={0}
                      max={30}
                      value={expectedChildren}
                      onChange={(e) => setExpectedChildren(e.target.value)}
                      className="w-16 rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2 py-1 text-center font-bold text-main"
                    />
                  </label>
                </div>
              </div>

              <div className="divide-y divide-[var(--border-card)]">
                {members.map((m) => {
                  const draft = memberDrafts[m.guest_id] || {};
                  return (
                    <div
                      key={m.guest_id}
                      className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-center"
                    >
                      <div>
                        <p className="font-semibold text-main">
                          {m.full_name}{' '}
                          <span className="ml-1.5 rounded-full bg-[var(--bg-card-alt)] px-2 py-0.5 text-[10px] capitalize text-sub">
                            {m.guest_type} · {m.relationship}
                          </span>
                        </p>
                        {m.table_number && (
                          <p className="mt-0.5 text-xs text-accent">
                            Assigned: Table {m.table_number} · Seat #{m.seat_number} · {m.section_name}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <select
                          id={`invite-rsvp-${m.guest_id}`}
                          name={`rsvp_status_${m.guest_id}`}
                          aria-label={`RSVP status for ${m.full_name}`}
                          value={draft.rsvp_status || 'pending'}
                          onChange={(e) =>
                            setMemberDrafts((prev) => ({
                              ...prev,
                              [m.guest_id]: { ...draft, rsvp_status: e.target.value },
                            }))
                          }
                          className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                        >
                          <option value="confirmed">Attending (Confirmed)</option>
                          <option value="pending">Undecided (Pending)</option>
                          <option value="cancelled">Unable to Attend (Declined)</option>
                        </select>

                        <select
                          id={`invite-diet-${m.guest_id}`}
                          name={`dietary_${m.guest_id}`}
                          aria-label={`Dietary preference for ${m.full_name}`}
                          value={draft.dietary_preferences || 'vegetarian'}
                          onChange={(e) =>
                            setMemberDrafts((prev) => ({
                              ...prev,
                              [m.guest_id]: { ...draft, dietary_preferences: e.target.value },
                            }))
                          }
                          className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-input)] px-2.5 py-1.5 text-main"
                        >
                          <option value="vegetarian">Vegetarian</option>
                          <option value="jain">Jain</option>
                          <option value="vegan">Vegan</option>
                          <option value="non_vegetarian">Non-Vegetarian</option>
                          <option value="gluten_free">Gluten Free</option>
                        </select>

                        <label
                          htmlFor={`invite-wheelchair-${m.guest_id}`}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--bg-card-alt)] px-2.5 py-1.5"
                        >
                          <input
                            id={`invite-wheelchair-${m.guest_id}`}
                            name={`wheelchair_${m.guest_id}`}
                            type="checkbox"
                            checked={Boolean(draft.wheelchair_required)}
                            onChange={(e) =>
                              setMemberDrafts((prev) => ({
                                ...prev,
                                [m.guest_id]: { ...draft, wheelchair_required: e.target.checked },
                              }))
                            }
                            className="accent-[var(--accent-gold)]"
                          />
                          <span>Wheelchair</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add extra adult/child */}
              <div className="surface-subcard space-y-3 p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-accent">
                  Add Additional Adult or Child to Your RSVP
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-5 text-xs">
                  <input
                    id="invite-new-member-name"
                    name="new_member_full_name"
                    placeholder="Full name"
                    value={newMemberForm.full_name}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, full_name: e.target.value })}
                    className="sm:col-span-2 rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  />
                  <select
                    id="invite-new-member-type"
                    name="new_member_guest_type"
                    aria-label="New guest type"
                    value={newMemberForm.guest_type}
                    onChange={(e) =>
                      setNewMemberForm({
                        ...newMemberForm,
                        guest_type: e.target.value,
                        age: e.target.value === 'child' ? 8 : 30,
                      })
                    }
                    className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  >
                    <option value="adult">Adult</option>
                    <option value="child">Child (Guardian Seated)</option>
                  </select>
                  <select
                    id="invite-new-member-diet"
                    name="new_member_dietary"
                    aria-label="New guest dietary preference"
                    value={newMemberForm.dietary_preferences}
                    onChange={(e) =>
                      setNewMemberForm({ ...newMemberForm, dietary_preferences: e.target.value })
                    }
                    className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                  >
                    <option value="vegetarian">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="vegan">Vegan</option>
                    <option value="non_vegetarian">Non-Vegetarian</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleAddNewMemberRow}
                    className="btn-outline inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2"
                  >
                    <Plus className="h-3.5 w-3.5 text-accent" /> Add
                  </button>
                </div>

                {newMembers.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {newMembers.map((nm, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between rounded-lg bg-[var(--bg-card)] px-3 py-2 text-xs"
                      >
                        <span>
                          <strong>{nm.full_name}</strong> ({nm.guest_type}, {nm.dietary_preferences})
                        </span>
                        <button
                          type="button"
                          onClick={() => setNewMembers((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-rose-400 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSubmitRsvp(null)}
                  className="btn-gold inline-flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Save RSVP &amp; Update Seat Passes
                </button>
              </div>
            </div>

            {/* Digital QR Seat Passes */}
            {confirmedMembers.length > 0 && (
              <div className="space-y-3">
                <h3 className="font-display text-2xl font-bold text-main">
                  Your Digital QR Seat Passes ({confirmedMembers.length})
                </h3>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {confirmedMembers.map((m) => (
                    <QrPassCard
                      key={m.guest_id}
                      compact
                      passData={{
                        ...m,
                        family_name: inviteData.family?.family_name,
                        pass_id: m.guest_id,
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
