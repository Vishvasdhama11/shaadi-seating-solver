import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export function LoadingSpinner({ label = 'Loading...' }) {
  return (
    <div className="flex items-center justify-center gap-3 py-12 text-sub">
      <Loader2 className="h-6 w-6 animate-spin text-accent" />
      <span className="text-sm font-medium tracking-wide">{label}</span>
    </div>
  );
}

export function AlertBanner({ type = 'info', title, message, onClose, children }) {
  const styles = {
    success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    error: 'border-rose-500/45 bg-rose-500/10 text-rose-300',
    warning: 'border-amber-500/45 bg-amber-500/10 text-amber-300',
    info: 'border-[var(--border-subtle)] bg-[var(--bg-card-alt)] text-main',
  };
  const lightFallback =
    type === 'success'
      ? 'border-emerald-600/35 bg-emerald-500/10'
      : type === 'error'
        ? 'border-rose-600/35 bg-rose-500/10'
        : type === 'warning'
          ? 'border-amber-600/35 bg-amber-500/10'
          : '';
  const Icon =
    type === 'success' ? CheckCircle2 : type === 'error' || type === 'warning' ? AlertTriangle : Info;

  return (
    <div
      className={`rounded-xl border p-4 shadow-sm ${styles[type] || styles.info} ${lightFallback}`}
      role="alert"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Icon className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
          <div className="text-main">
            {title && <p className="text-sm font-semibold">{title}</p>}
            {message && <p className="mt-0.5 text-sm opacity-90">{message}</p>}
            {children}
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-sub hover:bg-black/10 hover:text-main"
            aria-label="Dismiss alert"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}

export function StatCard({ label, value, subtitle, icon: Icon, accent = 'gold', onClick }) {
  const ring =
    accent === 'emerald'
      ? 'text-emerald-400 bg-emerald-500/15'
      : accent === 'amber'
        ? 'text-amber-400 bg-amber-500/15'
        : accent === 'rose'
          ? 'text-rose-400 bg-rose-500/15'
          : 'text-accent bg-[var(--badge-soft)]';

  const content = (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase leading-snug tracking-wider text-sub">{label}</p>
        <p className="mt-1.5 font-display text-3xl font-bold text-main">{value}</p>
        {subtitle && <p className="mt-1 text-xs text-sub">{subtitle}</p>}
      </div>
      {Icon && (
        <div className={`shrink-0 rounded-xl p-2.5 ${ring}`}>
          <Icon className="h-5 w-5" />
        </div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="surface-card w-full cursor-pointer p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--accent-gold)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-gold)] sm:p-5"
      >
        {content}
      </button>
    );
  }

  return (
    <div className="surface-card p-4 transition-transform duration-200 hover:-translate-y-0.5 sm:p-5">
      {content}
    </div>
  );
}

export function Modal({ open, title, onClose, children, maxWidth = 'max-w-xl' }) {
  const titleId = useId();
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement;

    const getFocusable = () => {
      if (!dialogRef.current) return [];
      return Array.from(
        dialogRef.current.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    };

    const timer = window.setTimeout(() => {
      const focusables = getFocusable();
      if (focusables.length > 0) {
        focusables[0].focus();
      }
    }, 10);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = getFocusable();
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [open, onClose]);

  if (!open) return null;
  const modalNode = (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        className={`w-full ${maxWidth} max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-main shadow-2xl sm:p-6`}
      >
        <div className="mb-4 flex items-center justify-between border-b border-[var(--border-card)] pb-3">
          <h3 id={titleId} className="font-display text-2xl font-bold text-accent">
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-sub hover:bg-[var(--bg-card-alt)] hover:text-main"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
}

export function ConfirmDialog({
  open,
  title = 'Confirm Action',
  message,
  confirmLabel = 'Confirm',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}) {
  if (!open) return null;
  return (
    <Modal open={open} title={title} onClose={onCancel} maxWidth="max-w-md">
      <p className="text-sm text-sub">{message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="btn-outline rounded-xl px-4 py-2 text-xs"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold ${
            danger
              ? 'bg-rose-600 text-white hover:bg-rose-500'
              : 'btn-gold'
          } disabled:opacity-50`}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {busy ? 'Processing...' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
