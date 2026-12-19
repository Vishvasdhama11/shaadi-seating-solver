import React, { useState } from 'react';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Mail } from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner } from './StatusFeedback';

export function ForgotPasswordPanel({ isCognito, onBack, onSuccess }) {
  const [step, setStep] = useState('request'); // 'request' | 'confirm'
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const handleRequestCode = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const res = await api.forgotPassword({ email: email.trim() });
      const dest = res?.delivery?.Destination;
      const demoCode = res?.local_demo_code;
      setInfo(
        demoCode
          ? `Local demo verification code: ${demoCode}. Enter it below to reset password.`
          : `AWS Cognito sent a 6-digit verification code${dest ? ` to ${dest}` : ''}. Check your inbox (and spam folder).`
      );
      setStep('confirm');
    } catch (err) {
      setError(err.message || 'Unable to send password reset code.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReset = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation password do not match.');
      return;
    }
    setBusy(true);
    try {
      await api.confirmForgotPassword({
        email: email.trim(),
        code: code.trim(),
        new_password: newPassword,
      });
      onSuccess(
        `Password updated for ${email.trim()} via ${
          isCognito ? 'Amazon Cognito' : 'local auth'
        }. You can sign in now.`
      );
    } catch (err) {
      setError(err.message || 'Could not confirm password reset.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-accent">
          <KeyRound className="h-3.5 w-3.5" />
          Reset Password ({isCognito ? 'Amazon Cognito' : 'Local Mode'})
        </p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-xs font-semibold text-sub hover:text-main"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sign In
        </button>
      </div>

      {error && <AlertBanner type="error" title="Reset Failed" message={error} />}
      {info && <AlertBanner type="info" message={info} />}

      {step === 'request' ? (
        <form onSubmit={handleRequestCode} className="space-y-4">
          <div>
            <label
              htmlFor="reset-email"
              className="block text-xs font-semibold uppercase tracking-wider text-sub"
            >
              Staff / Coordinator Email
            </label>
            <input
              id="reset-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff.member@gmail.com"
              className="mt-1.5 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-4 py-2.5 text-sm text-main placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-sub">
              Enter the email registered by your wedding admin. AWS Cognito will send a 6-digit
              password reset OTP to this email.
            </p>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="btn-gold flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm disabled:opacity-60"
          >
            <Mail className="h-4 w-4" />
            {busy ? 'Sending Code...' : 'Send Reset Code via AWS Cognito'}
          </button>

          <button
            type="button"
            onClick={() => {
              setError('');
              setStep('confirm');
            }}
            className="w-full text-center text-xs font-semibold text-accent hover:underline"
          >
            Already have a verification code? Enter it here
          </button>
        </form>
      ) : (
        <form onSubmit={handleConfirmReset} className="space-y-3.5">
          <div>
            <label
              htmlFor="confirm-reset-email"
              className="block text-xs font-semibold uppercase tracking-wider text-sub"
            >
              Email
            </label>
            <input
              id="confirm-reset-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff.member@gmail.com"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
            />
          </div>

          <div>
            <label
              htmlFor="reset-code"
              className="block text-xs font-semibold uppercase tracking-wider text-sub"
            >
              6-Digit Verification Code
            </label>
            <input
              id="reset-code"
              type="text"
              inputMode="numeric"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. 482910"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
            />
          </div>

          <div>
            <label
              htmlFor="reset-new-password"
              className="block text-xs font-semibold uppercase tracking-wider text-sub"
            >
              New Password
            </label>
            <div className="relative mt-1">
              <input
                id="reset-new-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 10 chars (A-Z, a-z, 0-9, symbol)"
                className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-3.5 pr-9 text-sm text-main"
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
          </div>

          <div>
            <label
              htmlFor="reset-confirm-password"
              className="block text-xs font-semibold uppercase tracking-wider text-sub"
            >
              Confirm New Password
            </label>
            <input
              id="reset-confirm-password"
              type={showPassword ? 'text' : 'password'}
              required
              minLength={10}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3.5 py-2 text-sm text-main"
            />
            <p className="mt-1 text-[11px] text-sub">
              Must be 10+ chars with uppercase, lowercase, number, and symbol.
            </p>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="btn-gold flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm disabled:opacity-60"
          >
            <CheckCircle2 className="h-4 w-4" />
            {busy ? 'Updating Password...' : 'Reset Password via AWS Cognito'}
          </button>

          <button
            type="button"
            onClick={() => {
              setError('');
              setStep('request');
            }}
            className="w-full text-center text-xs font-semibold text-accent hover:underline"
          >
            Resend verification code
          </button>
        </form>
      )}
    </div>
  );
}
