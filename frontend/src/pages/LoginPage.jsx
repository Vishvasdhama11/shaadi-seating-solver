import React, { useState } from 'react';
import { KeyRound, Lock, QrCode, ShieldCheck, Sparkles, UserCheck } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { AlertBanner } from '../components/StatusFeedback';
import { ForgotPasswordPanel } from '../components/ForgotPasswordPanel';

export function LoginPage({ onOpenGuestPortal }) {
  const { login, loading, authError, authMode, cognitoConfigured } = useAuth();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('admin');
  const [error, setError] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [resetMessage, setResetMessage] = useState('');

  const isCognito = authMode === 'cognito' && cognitoConfigured;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const resolvedEmail =
        email.trim() ||
        (role === 'admin' ? 'admin@shaadiseating.local' : 'staff@shaadiseating.local');
      await login({
        email: resolvedEmail,
        role,
        name: role === 'admin' ? 'Aarav Kapoor (Admin)' : 'Meera Sharma (Event Staff)',
      });
    } catch (err) {
      setError(err.message || 'Authentication failed.');
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] [background-image:var(--bg-canvas-glow)] px-4 py-10">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-2xl md:grid-cols-5">
        {/* Brand column (below form on mobile so Sign In CTA is above the fold) */}
        <div className="order-2 flex flex-col justify-between border-t border-[var(--border-card)] bg-[var(--bg-sidebar)] p-5 sm:p-8 md:order-1 md:col-span-2 md:border-r md:border-t-0">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--badge-soft)] px-3 py-1 text-xs font-semibold text-accent">
              <Sparkles className="h-3.5 w-3.5" />
              AWS Winter Hacks
            </div>
            <h1 className="mt-5 font-display text-4xl font-bold leading-tight text-main">
              Shaadi Seating Solver
            </h1>
            <p className="mt-2 text-sm font-medium text-accent">
              Smart Guests. Smarter Seating. Stress-Free Weddings.
            </p>
            <p className="mt-4 text-xs leading-relaxed text-sub">
              Seat 400 guests at a winter wedding. Give grandparents warm tables away from cold
              draughts, reserve wheelchair seating, and keep conflicting uncles apart—powered by
              OR-Tools CP-SAT, AWS Lambda, DynamoDB &amp; Step Functions.
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5 text-[11px] font-semibold text-sub">
              <span className="rounded-md border border-[var(--border-card)] bg-[var(--bg-card)] px-2 py-0.5">
                Amplify
              </span>
              <span className="rounded-md border border-[var(--border-card)] bg-[var(--bg-card)] px-2 py-0.5">
                Step Functions
              </span>
              <span className="rounded-md border border-[var(--border-card)] bg-[var(--bg-card)] px-2 py-0.5">
                Lambda
              </span>
              <span className="rounded-md border border-[var(--border-card)] bg-[var(--bg-card)] px-2 py-0.5">
                DynamoDB
              </span>
            </div>
          </div>

          <div className="mt-8 space-y-2.5 border-t border-[var(--border-card)] pt-5 text-xs text-sub">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-accent" />
              <span>Amazon Cognito RBAC Protected</span>
            </div>
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-accent" />
              <span>Zero passwords stored in DynamoDB</span>
            </div>
          </div>
        </div>

        {/* Form column */}
        <div className="order-1 p-5 sm:p-8 md:order-2 md:col-span-3">
          <h2 className="font-display text-3xl font-bold text-main">Coordinator Sign In</h2>
          <p className="mt-1 text-sm text-sub">
            Authenticate to manage up to 400 guests, constraints, and live RSVP replanning.
          </p>

          {(error || authError) && !resetMode && (
            <div className="mt-4">
              <AlertBanner type="error" title="Sign In Error" message={error || authError} />
            </div>
          )}

          {resetMessage && !resetMode && (
            <div className="mt-4">
              <AlertBanner
                type="success"
                title="Password Updated"
                message={resetMessage}
                onClose={() => setResetMessage('')}
              />
            </div>
          )}

          {resetMode ? (
            <ForgotPasswordPanel
              isCognito={isCognito}
              onBack={() => setResetMode(false)}
              onSuccess={(msg) => {
                setResetMessage(msg);
                setResetMode(false);
              }}
            />
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-5">
              {isCognito ? (
                <div className="surface-subcard space-y-2 p-4 text-xs">
                  <p className="font-bold uppercase tracking-wider text-accent">
                    Amazon Cognito Hosted Authentication
                  </p>
                  <p className="leading-relaxed text-sub">
                    Sign in with your personal <strong className="text-main">Admin</strong> or{' '}
                    <strong className="text-main">Event Staff</strong> email &amp; password on the
                    secure Amazon Cognito screen. Your role permissions are assigned automatically from
                    your Cognito group.
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label
                      htmlFor="login-email"
                      className="block text-xs font-semibold uppercase tracking-wider text-sub"
                    >
                      Coordinator Email
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        role === 'admin'
                          ? 'Enter your admin email (optional in local mode)'
                          : 'Enter your staff email (optional in local mode)'
                      }
                      className="mt-1.5 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-4 py-2.5 text-sm text-main placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-semibold uppercase tracking-wider text-sub">
                      Access Role (Cognito Group)
                    </span>
                    <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setRole('admin')}
                        className={`rounded-xl border p-3.5 text-left transition-all ${
                          role === 'admin'
                            ? 'border-[var(--accent-gold)] bg-[var(--badge-soft)] text-main'
                            : 'border-[var(--border-card)] bg-[var(--bg-card-alt)] text-sub hover:text-main'
                        }`}
                      >
                        <p className="text-sm font-bold text-main">Wedding Admin</p>
                        <p className="mt-0.5 text-xs text-sub">
                          Full CRUD, Optimizer, Settings
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRole('staff')}
                        className={`rounded-xl border p-3.5 text-left transition-all ${
                          role === 'staff'
                            ? 'border-[var(--accent-gold)] bg-[var(--badge-soft)] text-main'
                            : 'border-[var(--border-card)] bg-[var(--bg-card-alt)] text-sub hover:text-main'
                        }`}
                      >
                        <p className="text-sm font-bold text-main">Event Staff</p>
                        <p className="mt-0.5 text-xs text-sub">
                          Gate Check-In, QR Scan &amp; Walk-ins
                        </p>
                      </button>
                    </div>
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading}
                className="btn-gold flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm disabled:opacity-60"
              >
                <UserCheck className="h-4 w-4" />
                {loading
                  ? 'Authenticating...'
                  : isCognito
                    ? 'Sign In via Amazon Cognito'
                    : 'Enter Shaadi Seating Dashboard'}
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setResetMessage('');
                    setResetMode(true);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Forgot or Reset Password via AWS Cognito?
                </button>
              </div>
            </form>
          )}

          {onOpenGuestPortal && (
            <div className="mt-6 border-t border-[var(--border-card)] pt-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-sub">
                Invited Wedding Guest?
              </p>
              <button
                type="button"
                onClick={onOpenGuestPortal}
                className="btn-outline mt-2 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs"
              >
                <QrCode className="h-4 w-4 text-accent" />
                Open Guest RSVP &amp; Digital QR Seat Pass Portal
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
