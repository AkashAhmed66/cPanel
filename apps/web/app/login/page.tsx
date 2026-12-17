'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter(); const qc = useQueryClient();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [totp, setTotp] = useState('');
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
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <h1 className="text-lg font-semibold tracking-tight">Sign in to Panel</h1>
        {error && <div role="alert" className="text-sm text-bad">{error}</div>}
        <label className="block text-sm">Email<input className="input mt-1" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="block text-sm">Password<input className="input mt-1" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {needTotp && <label className="block text-sm">Authentication or recovery code<input className="input mt-1" autoComplete="one-time-code" required value={totp} onChange={(e) => setTotp(e.target.value)} /></label>}
        <button className="btn btn-primary w-full justify-center" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
