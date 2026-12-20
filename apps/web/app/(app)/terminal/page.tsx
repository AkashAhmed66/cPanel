'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { TerminalSquare, X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { TerminalView } from '@/components/terminal-view';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';

interface Eligible { name: string; image: string; kind: 'application' | 'database' }

export default function TerminalPage() { return <Suspense fallback={<Skeleton className="h-32" />}><Terminal /></Suspense>; }

function Terminal() {
  const sp = useSearchParams();
  const list = useQuery({ queryKey: ['terminal-containers'], queryFn: () => api<Eligible[]>('/terminal/containers'), retry: false });
  const [container, setContainer] = useState(sp.get('container') ?? ''); const [password, setPassword] = useState(''); const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false); const [error, setError] = useState(''); const [session, setSession] = useState<{ ticket: string; container: string } | null>(null); const [ended, setEnded] = useState('');
  const open = useMutation({
    mutationFn: () => api<{ ticket: string }>('/terminal/tickets', { method: 'POST', json: { container, password, ...(code ? { code } : {}) } }),
    onSuccess: (r) => { setPassword(''); setCode(''); setError(''); setEnded(''); setSession({ ticket: r.ticket, container }); },
    onError: (e) => { if (e instanceof ApiError && e.message === 'TOTP_REQUIRED') { setNeedCode(true); setError('Enter the 6-digit code from your authenticator app.'); } else setError(e instanceof Error ? e.message : 'Could not open the terminal'); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); open.mutate(); };
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Terminal" actions={session && <button className="btn" onClick={() => setSession(null)}><X size={14} /> Close session</button>} />
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {session ? <>
        <div className="text-sm text-mute">Shell in <span className="font-mono text-fg">{session.container}</span></div>
        <TerminalView ticket={session.ticket} onEnd={setEnded} />
        {ended && <div className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm"><span>{ended}</span><button className="btn" onClick={() => { setSession(null); }}>New session</button></div>}
      </> : (
        <form onSubmit={submit} className="card max-w-xl space-y-4 p-5">
          <div className="flex items-center gap-2 font-medium"><TerminalSquare size={16} /> Open a shell in a container</div>
          <p className="text-xs text-mute">You can open applications and databases that are running. Sessions are limited in time, end when idle, and are written to the audit log (who, where, how long, not what you type). Confirm your password to continue.</p>
          {list.isLoading ? <Skeleton className="h-10" /> : !list.data?.length ? <EmptyState title="No running application or database containers" />
            : <label className="block text-sm font-medium">Container<select className="input mt-1" required value={container} onChange={(e) => setContainer(e.target.value)}><option value="">Choose…</option>{list.data.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.kind})</option>)}</select></label>}
          <label className="block text-sm font-medium">Your password<input className="input mt-1" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {needCode && <label className="block text-sm font-medium">Authenticator code<input className="input mt-1 font-mono" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>}
          {error && <ErrorBanner>{error}</ErrorBanner>}
          <button className="btn btn-primary" disabled={open.isPending || !container}>{open.isPending ? 'Opening…' : 'Open terminal'}</button>
        </form>)}
    </div>
  );
}
