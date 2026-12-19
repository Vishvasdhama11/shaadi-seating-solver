import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner } from './StatusFeedback';

function generateStrongPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$!%&*';
  const all = upper + lower + digits + symbols;
  const pick = (charset) => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return charset[arr[0] % charset.length];
  };
  const chars = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(symbols),
    pick(symbols),
  ];
  while (chars.length < 12) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function StaffManagementCard({ isAdmin }) {
  const [staffList, setStaffList] = useState([]);
  const [provider, setProvider] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [copiedCreds, setCopiedCreds] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const loadStaff = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const data = await api.listStaff();
      setStaffList(Array.isArray(data?.staff) ? data.staff : []);
      if (data?.provider) setProvider(data.provider);
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load staff accounts.' });
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadStaff();
  }, [loadStaff]);

  if (!isAdmin) {
    return null;
  }

  const handleGenerate = () => {
    setPassword(generateStrongPassword());
    setShowPassword(true);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setCreatedCredentials(null);
    try {
      const created = await api.createStaff({
        name: name.trim(),
        email: email.trim(),
        password,
      });
      setCreatedCredentials({
        email: created?.email || email.trim().toLowerCase(),
        password,
      });
      setFeedback({
        type: 'success',
        message: `Staff account created for ${created?.email || email.trim()} in ${
          created?.source === 'cognito' ? 'Amazon Cognito' : 'local demo mode'
        }.`,
      });
      setName('');
      setEmail('');
      setPassword('');
      setShowPassword(false);
      await loadStaff();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Could not create staff account.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (staffMember) => {
    const targetId = staffMember.username || staffMember.email;
    setBusy(true);
    setFeedback(null);
    try {
      await api.deleteStaff(targetId);
      setConfirmDeleteId(null);
      setFeedback({
        type: 'success',
        message: `Deleted staff account ${staffMember.email}.`,
      });
      await loadStaff();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Could not delete staff account.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!createdCredentials || !navigator.clipboard) return;
    const text = `Shaadi Seating Solver Staff Login\nEmail: ${createdCredentials.email}\nPassword: ${createdCredentials.password}`;
    await navigator.clipboard.writeText(text);
    setCopiedCreds(true);
    window.setTimeout(() => setCopiedCreds(false), 2000);
  };

  return (
    <section
      aria-label="Event Staff Access Management"
      className="surface-panel space-y-5 p-5 sm:p-6 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
            <Users className="h-5 w-5 text-accent" />
            Event Staff Accounts ({provider === 'aws_cognito' ? 'Amazon Cognito' : 'Staff Access'})
          </h4>
          <p className="mt-0.5 text-xs text-sub">
            Staff cannot self-signup. Create &amp; remove gate staff IDs here—staff can log in via
            Cognito and reset forgotten passwords anytime from the Sign In page using email OTP.
          </p>
        </div>
        <button
          type="button"
          onClick={loadStaff}
          disabled={loading || busy}
          className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-accent ${loading ? 'animate-spin' : ''}`} />
          Refresh Staff
        </button>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {createdCredentials && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs">
          <div>
            <p className="font-bold text-emerald-400">Share Credentials with Staff Member</p>
            <p className="mt-1 text-main">
              Email: <strong>{createdCredentials.email}</strong> &nbsp;·&nbsp; Password:{' '}
              <code className="rounded bg-black/20 px-1.5 py-0.5 font-mono">
                {createdCredentials.password}
              </code>
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyCredentials}
            className="btn-outline inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
          >
            {copiedCreds ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedCreds ? 'Copied!' : 'Copy Login'}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Create Staff Form */}
        <form onSubmit={handleCreate} className="surface-subcard space-y-3 p-4">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-accent">
            <UserPlus className="h-4 w-4" />
            Create New Staff ID
          </p>

          <div>
            <label htmlFor="staff-name" className="text-xs font-semibold text-sub">
              Full Name
            </label>
            <input
              id="staff-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Rohan Verma (Gate Staff)"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-xs text-main"
            />
          </div>

          <div>
            <label htmlFor="staff-email" className="text-xs font-semibold text-sub">
              Staff Email (for Cognito Login &amp; Password Reset OTP)
            </label>
            <input
              id="staff-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff.member@gmail.com"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-xs text-main"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="staff-password" className="text-xs font-semibold text-sub">
                Initial Password
              </label>
              <button
                type="button"
                onClick={handleGenerate}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
              >
                <KeyRound className="h-3 w-3" />
                Generate Strong Password
              </button>
            </div>
            <div className="relative mt-1">
              <input
                id="staff-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 10 chars (A-Z, a-z, 0-9, symbol)"
                className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-3 pr-9 text-xs text-main"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-sub hover:text-main"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-sub">
              AWS Cognito requires 10+ chars with uppercase, lowercase, number, and symbol (e.g.{' '}
              <code>@</code>, <code>#</code>, <code>!</code>).
            </p>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="btn-gold inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs disabled:opacity-60"
          >
            <UserPlus className="h-3.5 w-3.5" />
            {busy ? 'Creating...' : 'Create Staff Account'}
          </button>
        </form>

        {/* Active Staff List */}
        <div className="surface-subcard space-y-3 p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-accent">
              Registered Staff Accounts ({staffList.length})
            </p>
            {provider && (
              <span className="rounded-full border border-[var(--border-card)] px-2 py-0.5 text-[10px] font-semibold uppercase text-sub">
                {provider === 'aws_cognito' ? 'AWS Cognito' : 'Local Mode'}
              </span>
            )}
          </div>

          {loading ? (
            <p className="py-4 text-xs text-sub">Loading staff accounts...</p>
          ) : staffList.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--border-card)] p-4 text-xs text-sub">
              No staff accounts listed yet. Create a staff account on the left to grant gate check-in
              and QR scanning access.
            </p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {staffList.map((member) => {
                const rowId = member.username || member.email;
                const confirming = confirmDeleteId === rowId;
                return (
                  <div
                    key={rowId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-main">{member.name}</p>
                      <p className="truncate text-sub">{member.email}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-400">
                          {member.status || 'CONFIRMED'}
                        </span>
                        <span className="text-sub">Role: staff</span>
                      </div>
                    </div>

                    {confirming ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDelete(member)}
                          className="rounded-lg bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="btn-outline rounded-lg px-2 py-1 text-[11px]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(rowId)}
                        aria-label={`Delete staff ${member.email}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 px-2.5 py-1 text-[11px] font-semibold text-rose-400 hover:bg-rose-500/15 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
