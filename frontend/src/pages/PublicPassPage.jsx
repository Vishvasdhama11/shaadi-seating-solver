import React, { useEffect, useState } from 'react';
import { QrCode } from 'lucide-react';
import { api } from '../services/api';
import { AlertBanner, LoadingSpinner } from '../components/StatusFeedback';
import { QrPassCard } from '../components/QrPassCard';

export function PublicPassPage({ token }) {
  const [passData, setPassData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await api.getPublicPass(token);
        if (!cancelled) setPassData(res);
      } catch (err) {
        if (!cancelled) setError(err.message || 'Unable to verify this digital seat pass link.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <main className="min-h-screen bg-[var(--bg-canvas)] [background-image:var(--bg-canvas-glow)] px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-2xl space-y-5">
        <div className="text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--badge-soft)] px-3.5 py-1 text-xs font-semibold text-accent">
            <QrCode className="h-3.5 w-3.5" />
            Digital Wedding Seat Pass
          </div>
          <h1 className="mt-3 font-display text-3xl font-bold text-main sm:text-4xl">
            Your QR Check-In Pass
          </h1>
          <p className="mt-1 text-xs text-sub sm:text-sm">
            Present this QR code at the wedding entrance desk for instant check-in.
          </p>
        </div>

        {loading ? (
          <div className="surface-card p-8">
            <LoadingSpinner label="Loading your verified QR seat pass..." />
          </div>
        ) : error ? (
          <AlertBanner type="error" title="Invalid Pass Link" message={error} />
        ) : (
          <QrPassCard passData={passData} publicView />
        )}
      </div>
    </main>
  );
}
