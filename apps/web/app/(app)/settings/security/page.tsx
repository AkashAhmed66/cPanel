'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { toast } from '@/lib/store';

export default function SecurityPage() {
  const me = useMe(); const qc = useQueryClient();
  const [pw, setPw] = useState({ oldPassword: '', newPassword: '' });
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null); const [code, setCode] = useState(''); const [codes, setCodes] = useState<string[] | null>(null); const [disablePw, setDisablePw] = useState('');
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
  const change = useMutation({ mutationFn: () => api('/auth/password', { method: 'POST', json: pw }), onSuccess: () => { toast.ok('Password changed. Other sessions were signed out.'); setPw({ oldPassword: '', newPassword: '' }); }, onError: fail });
  const start = useMutation({ mutationFn: () => api<{ secret: string; otpauthUrl: string }>('/auth/2fa/setup', { method: 'POST' }), onSuccess: setSetup, onError: fail });
  const enable = useMutation({ mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/2fa/enable', { method: 'POST', json: { code } }), onSuccess: (r) => { setCodes(r.recoveryCodes); setSetup(null); setCode(''); qc.invalidateQueries({ queryKey: ['me'] }); }, onError: fail });
  const disable = useMutation({ mutationFn: () => api('/auth/2fa/disable', { method: 'POST', json: { password: disablePw } }), onSuccess: () => { toast.ok('Two-factor authentication disabled'); setDisablePw(''); qc.invalidateQueries({ queryKey: ['me'] }); }, onError: fail });
  const on = (me.data as any)?.totpEnabled;

  return (
    <div className="max-w-xl space-y-6">
      <PageHeader title="Security" />
      <section className="card space-y-3 p-4"><h2 className="font-medium">Change password</h2>
        <input className="input" type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={pw.oldPassword} onChange={(e) => setPw({ ...pw, oldPassword: e.target.value })} />
        <input className="input" type="password" autoComplete="new-password" placeholder="New password (min 10 characters)" aria-label="New password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
        <button className="btn btn-primary" disabled={change.isPending} onClick={() => change.mutate()}>Update password</button></section>
      <section className="card space-y-3 p-4"><h2 className="font-medium">Two-factor authentication</h2>
        {codes ? <div><p className="text-sm">Save these recovery codes now. Each works once and they will not be shown again.</p><pre className="mt-2 rounded bg-line/50 p-3 text-sm">{codes.join('\n')}</pre><button className="btn mt-2" onClick={() => setCodes(null)}>I saved them</button></div>
          : on ? <div className="space-y-2"><p className="text-sm text-mute">Enabled.</p><input className="input" type="password" placeholder="Password to disable" aria-label="Password to disable" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} /><button className="btn btn-danger" onClick={() => disable.mutate()}>Disable 2FA</button></div>
          : setup ? <div className="space-y-2"><p className="text-sm">Add this key to your authenticator app, then enter the 6-digit code.</p><code className="block break-all rounded bg-line/50 p-2 text-xs">{setup.secret}</code><input className="input" inputMode="numeric" placeholder="123456" aria-label="Authentication code" value={code} onChange={(e) => setCode(e.target.value)} /><button className="btn btn-primary" onClick={() => enable.mutate()}>Verify and enable</button></div>
          : <button className="btn btn-primary" onClick={() => start.mutate()}>Set up 2FA</button>}
      </section>
    </div>
  );
}
