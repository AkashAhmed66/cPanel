'use client';
import { useEffect, type ReactNode } from 'react';
import { useToasts } from '@/lib/store';

export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) { return <div className={`animate-pulse rounded bg-line ${className}`} />; }

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <button key={t.id} onClick={() => dismiss(t.id)} className={`card px-4 py-2 text-left text-sm shadow-lg ${t.kind === 'error' ? 'border-bad text-bad' : 'border-ok'}`}>{t.text}</button>
      ))}
    </div>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', danger, onConfirm, onCancel }: { open: boolean; title: string; body: ReactNode; confirmLabel?: string; danger?: boolean; onConfirm(): void; onCancel(): void }) {
  useEffect(() => { if (!open) return; const h = (e: KeyboardEvent) => e.key === 'Escape' && onCancel(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true" aria-label={title}>
      <div className="card w-full max-w-md p-5">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="mt-2 text-sm text-mute">{body}</div>
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} autoFocus>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return <div className="card flex flex-col items-center gap-1 p-10 text-center"><div className="font-medium">{title}</div>{hint && <div className="text-sm text-mute">{hint}</div>}</div>;
}
export function ErrorBanner({ children }: { children: ReactNode }) { return <div role="alert" className="rounded-md border border-warn bg-warn/10 px-4 py-2 text-sm text-warn">{children}</div>; }
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) { return <div className="mb-5 flex items-center justify-between"><h1 className="text-xl font-semibold tracking-tight">{title}</h1><div className="flex gap-2">{actions}</div></div>; }
