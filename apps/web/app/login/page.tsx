'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Activity, Boxes, Eye, EyeOff, Lock, Mail, ServerCog, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter(); const qc = useQueryClient();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [totp, setTotp] = useState('');
  const [show, setShow] = useState(false);
  const [needTotp, setNeedTotp] = useState(false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await api('/auth/login', { method: 'POST', json: { email, password, ...(totp ? { totp } : {}) } });
      await qc.invalidateQueries({ queryKey: ['me'] }); router.replace('/');
    } catch (err) {
      if (err instanceof ApiError && err.message === 'TOTP_REQUIRED') { setNeedTotp(true); setError('Enter your authentication code or a recovery code.'); }
      else if (err instanceof ApiError && err.status === 429) setError('Too many attempts. Try again in a few minutes.');
      else setError(err instanceof ApiError && err.status === 401 ? 'Invalid email or password.' : 'Could not sign in. Please try again.');
    } finally { setBusy(false); }
  }
  const features = [
    { icon: Activity, title: 'Live server metrics', text: 'CPU, memory, disk and network at a glance.' },
    { icon: Boxes, title: 'Docker made simple', text: 'Start, stop and inspect containers in one place.' },
    { icon: ShieldCheck, title: 'Secure by default', text: 'Role-based access, 2FA and a full audit trail.' },
  ];
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#12122b] p-12 text-white lg:flex">
        <div aria-hidden className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-accent/40 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 right-0 h-96 w-96 rounded-full bg-indigo-500/30 blur-3xl" />
        <div className="relative flex items-center gap-2.5 text-lg font-semibold tracking-tight">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent"><ServerCog size={20} /></span>Panel
        </div>
        <div className="relative max-w-md">
          <h2 className="text-4xl font-semibold leading-tight tracking-tight">Run your servers,<br />without the clutter.</h2>
          <p className="mt-4 text-white/70">One secure control panel for your host, your containers and your team.</p>
          <ul className="mt-10 space-y-6">
            {features.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-white/10 ring-1 ring-white/15"><Icon size={18} /></span>
                <div><div className="font-medium">{title}</div><div className="text-sm text-white/60">{text}</div></div>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-white/40">Self-hosted hosting control panel</div>
      </section>

      <section className="flex items-center justify-center p-6 sm:p-12">
        <form onSubmit={submit} className="w-full max-w-sm space-y-5">
          <div className="flex items-center gap-2 font-semibold lg:hidden"><span className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-white"><ServerCog size={16} /></span>Panel</div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
            <p className="mt-1 text-sm text-mute">Sign in to manage your server.</p>
          </div>
          {error && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
          <label className="block text-sm font-medium">Email
            <span className="relative mt-1 block"><Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
              <input className="input pl-9" type="email" autoComplete="username" placeholder="you@example.com" required value={email} onChange={(e) => setEmail(e.target.value)} /></span>
          </label>
          <label className="block text-sm font-medium">Password
            <span className="relative mt-1 block"><Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
              <input className="input px-9" type={show ? 'text' : 'password'} autoComplete="current-password" placeholder="••••••••" required value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)} className="absolute right-3 top-1/2 -translate-y-1/2 text-mute hover:text-fg">{show ? <EyeOff size={16} /> : <Eye size={16} />}</button></span>
          </label>
          {needTotp && <label className="block text-sm font-medium">Authentication or recovery code<input className="input mt-1" autoComplete="one-time-code" required value={totp} onChange={(e) => setTotp(e.target.value)} /></label>}
          <button className="btn btn-primary w-full justify-center py-2.5 text-base" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <p className="text-center text-xs text-mute">Protected by role-based access control and audit logging.</p>
        </form>
      </section>
    </main>
  );
}
