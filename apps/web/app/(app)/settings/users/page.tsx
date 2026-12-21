'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PERMISSIONS, ROLES } from '@panel/shared';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { toast } from '@/lib/store';

interface U { id: string; email: string; role: string; disabled: boolean; totpEnabled: boolean }
interface R { name: string; permissions: string[] }

export default function UsersPage() {
  const me = useMe(); const qc = useQueryClient();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<U[]>('/users') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<R[]>('/roles') });
  const [form, setForm] = useState({ email: '', password: '', role: 'viewer' }); const [del, setDel] = useState<U | null>(null); const [editRole, setEditRole] = useState<R | null>(null);
  const done = (m: string) => { toast.ok(m); qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['roles'] }); };
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
  const create = useMutation({ mutationFn: () => api('/users', { method: 'POST', json: form }), onSuccess: () => { done('User created'); setForm({ email: '', password: '', role: 'viewer' }); }, onError: fail });
  const patch = useMutation({ mutationFn: (v: { id: string; body: object }) => api(`/users/${v.id}`, { method: 'PATCH', json: v.body }), onSuccess: () => done('User updated'), onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/users/${id}`, { method: 'DELETE' }), onSuccess: () => done('User deleted'), onError: fail });
  const saveRole = useMutation({ mutationFn: (r: R) => api(`/roles/${r.name}`, { method: 'PUT', json: { permissions: r.permissions } }), onSuccess: () => { done('Role updated'); setEditRole(null); }, onError: fail });

  return (
    <div className="space-y-6">
      <PageHeader title="Users & Permissions" />
      {can('users:manage') && <form className="card grid gap-3 p-4 md:grid-cols-4" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
        <input className="input" type="email" required placeholder="Email" aria-label="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="input" type="password" required minLength={10} placeholder="Password (min 10)" aria-label="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <select className="input" aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        <button className="btn btn-primary justify-center" disabled={create.isPending}>Add user</button></form>}
      {users.isLoading ? <Skeleton className="h-32" /> : !users.data?.length ? <EmptyState title="No users" /> :
        <div className="card overflow-hidden"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="p-3">Email</th><th>Role</th><th>2FA</th><th>Status</th><th className="pr-3 text-right">Actions</th></tr></thead><tbody>
          {users.data.map((u) => <tr key={u.id} className="border-b border-line last:border-0"><td className="p-3 font-medium">{u.email}</td><td>{can('users:manage') && u.id !== me.data?.id ? <select className="input w-auto py-1" aria-label={`Role of ${u.email}`} value={u.role} disabled={patch.isPending} onChange={(e) => patch.mutate({ id: u.id, body: { role: e.target.value } })}>{(roles.data?.map((r) => r.name) ?? ROLES).map((r) => <option key={r}>{r}</option>)}</select> : u.role}</td><td>{u.totpEnabled ? 'On' : 'Off'}</td><td>{u.disabled ? 'Disabled' : 'Active'}</td>
            <td className="pr-3 text-right">{can('users:manage') && u.id !== me.data?.id && <div className="flex justify-end gap-1"><button className="btn" onClick={() => patch.mutate({ id: u.id, body: { disabled: !u.disabled } })}>{u.disabled ? 'Enable' : 'Disable'}</button><button className="btn btn-danger" onClick={() => setDel(u)}>Delete</button></div>}</td></tr>)}
        </tbody></table></div>}
      <section><h2 className="mb-2 text-sm font-semibold">Roles</h2>
        <div className="grid gap-3 md:grid-cols-3">{roles.data?.map((r) => <div key={r.name} className="card p-4"><div className="font-medium">{r.name}</div><div className="mt-1 text-xs text-mute">{r.permissions.length} permissions</div>
          {can('roles:manage') && r.name !== 'super_admin' && <button className="btn mt-3" onClick={() => setEditRole({ ...r })}>Edit permissions</button>}</div>)}</div></section>
      {editRole && <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true" aria-label={`Edit ${editRole.name}`}><div className="card max-h-[80vh] w-full max-w-lg overflow-auto p-5">
        <h2 className="font-semibold">Edit {editRole.name}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm">{PERMISSIONS.map((p) => <label key={p} className="flex items-center gap-2"><input type="checkbox" checked={editRole.permissions.includes(p)} onChange={(e) => setEditRole({ ...editRole, permissions: e.target.checked ? [...editRole.permissions, p] : editRole.permissions.filter((x) => x !== p) })} />{p}</label>)}</div>
        <div className="mt-5 flex justify-end gap-2"><button className="btn" onClick={() => setEditRole(null)}>Cancel</button><button className="btn btn-primary" onClick={() => saveRole.mutate(editRole)}>Save</button></div></div></div>}
      <ConfirmDialog open={!!del} danger title={`Delete ${del?.email}?`} body="This permanently removes the user and ends their sessions." confirmLabel="Delete user" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
