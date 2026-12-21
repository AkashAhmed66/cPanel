'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Copy, Download, File as FileIcon, FilePlus2, FolderOpen, FolderPlus, Link2, Package, Pencil, Search, Trash2, Upload, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { baseName, crumbs, formatSize, isArchive, joinPath, parentPath } from '@/lib/admin';
import type { FileEntry, FileRead } from '@panel/shared';
import { toast } from '@/lib/store';

interface Vol { name: string; kind: 'application' | 'database'; owner: string | null; ownerName: string | null; access: 'rw' | 'ro'; size: number; usedBy: string[] }
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const enc = encodeURIComponent;

export default function FilesPage() { return <Suspense fallback={<Skeleton className="h-32" />}><Files /></Suspense>; }

function Files() {
  const router = useRouter(); const sp = useSearchParams(); const vol = sp.get('vol') ?? ''; const path = sp.get('path') ?? '';
  const vols = useQuery({ queryKey: ['file-volumes'], queryFn: () => api<Vol[]>('/files/volumes'), retry: false });
  const go = (v: string, p = '') => router.push(`/files?vol=${enc(v)}${p ? `&path=${enc(p)}` : ''}`);
  const current = vols.data?.find((v) => v.name === vol);
  return (
    <div>
      <PageHeader title="File manager" />
      {vols.error instanceof ApiError && <ErrorBanner>{vols.error.message}</ErrorBanner>}
      {vols.isLoading ? <Skeleton className="h-32" /> : !vols.data?.length ? <EmptyState title="No storage to browse" hint="Application volumes (for example from a compose application) and database volumes show up here." />
        : <>
          <div className="mb-4 flex flex-wrap items-end gap-3"><label className="text-xs font-medium">Storage<select className="input mt-1 min-w-72" value={vol} onChange={(e) => e.target.value && go(e.target.value)}><option value="">Choose…</option>{vols.data.map((v) => <option key={v.name} value={v.name}>{v.kind === 'database' ? 'Database' : 'Application'}: {v.ownerName ?? v.owner ?? v.name} ({v.name}){v.access === 'ro' ? ' — read only' : ''}</option>)}</select></label>
            {current?.access === 'ro' && <span className="rounded border border-line px-2 py-1 text-xs text-mute">Read only: a database's files are not edited under a running engine.</span>}</div>
          {current ? <Browser key={vol} vol={current} path={path} go={(p) => go(vol, p)} /> : <EmptyState title="Choose a storage location" />}
        </>}
    </div>
  );
}

function Browser({ vol, path, go }: { vol: Vol; path: string; go(p: string): void }) {
  const qc = useQueryClient(); const rw = vol.access === 'rw';
  const [q, setQ] = useState(''); const [searching, setSearching] = useState('');
  const [edit, setEdit] = useState<{ path: string; text: string; truncated: boolean } | null>(null);
  const [name, setName] = useState<{ kind: 'folder' | 'file' | 'rename' | 'copy'; from?: string; value: string } | null>(null);
  const [del, setDel] = useState<FileEntry | null>(null);
  const fileInput = useRef<HTMLInputElement>(null); const [busy, setBusy] = useState(false);
  const listKey = ['files', vol.name, path];
  const list = useQuery({ queryKey: listKey, queryFn: () => api<FileEntry[]>(`/files/${enc(vol.name)}/list?path=${enc(path)}`), retry: false });
  const found = useQuery({ queryKey: ['files-search', vol.name, path, searching], enabled: !!searching, queryFn: () => api<FileEntry[]>(`/files/${enc(vol.name)}/search?path=${enc(path)}&q=${enc(searching)}`), retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ['files', vol.name] });
  const post = (op: string, body: object) => api(`/files/${enc(vol.name)}/${op}`, { method: 'POST', json: body });
  const open = async (p: string) => {
    try { const r = await api<FileRead>(`/files/${enc(vol.name)}/read?path=${enc(p)}`); if (r.binary) return toast.error('This looks like a binary file; download it instead'); setEdit({ path: p, text: r.content, truncated: r.truncated }); } catch (e) { fail(e); }
  };
  const save = async () => { if (!edit) return; setBusy(true); try { await api(`/files/${enc(vol.name)}/content`, { method: 'PUT', json: { path: edit.path, content: edit.text } }); toast.ok('Saved'); setEdit(null); refresh(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return; setBusy(true);
    try { for (const f of Array.from(files)) { const r = await fetch(`/api/files/${enc(vol.name)}/upload?dir=${enc(path)}&name=${enc(f.name)}&overwrite=false`, { method: 'POST', body: f, credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' } }); if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `Upload failed (${r.status})`); } toast.ok('Uploaded'); refresh(); } catch (e) { fail(e); } finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const submitName = async () => {
    if (!name) return; const v = name.value.trim(); if (!v) return;
    try {
      if (name.kind === 'folder') await post('mkdir', { path: joinPath(path, v) });
      else if (name.kind === 'file') {
        // saving content over a name replaces what is there, so an existing name is refused here instead of being emptied
        if ((list.data ?? []).some((e) => e.name === v)) throw new Error(`“${v}” already exists in this folder`);
        await api(`/files/${enc(vol.name)}/content`, { method: 'PUT', json: { path: joinPath(path, v), content: '' } });
      }
      else if (name.kind === 'rename') await post('move', { from: name.from, to: joinPath(parentPath(name.from!), v) });
      else await post('copy', { from: name.from, to: joinPath(parentPath(name.from!), v) });
      setName(null); refresh();
    } catch (e) { fail(e); }
  };
  const rows = searching ? found.data : list.data; const loading = searching ? found.isLoading : list.isLoading; const err = (searching ? found.error : list.error);
  const full = (e: FileEntry) => (searching ? e.name : joinPath(path, e.name));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Path" className="flex flex-wrap items-center gap-1 text-sm"><button className="rounded px-1.5 py-0.5 hover:bg-line/50" onClick={() => go('')}>{vol.ownerName ?? vol.owner ?? vol.name}</button>
          {crumbs(path).map((c) => <span key={c.path} className="flex items-center gap-1"><span className="text-mute">/</span><button className="rounded px-1.5 py-0.5 hover:bg-line/50" onClick={() => go(c.path)}>{c.name}</button></span>)}</nav>
        <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); setSearching(q.trim()); }}><input className="input w-48" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn px-2" aria-label="Search"><Search size={14} /></button>{searching && <button type="button" className="btn px-2" aria-label="Clear search" onClick={() => { setSearching(''); setQ(''); }}><X size={14} /></button>}</form>
      </div>
      {rw && <div className="flex flex-wrap gap-2"><button className="btn" onClick={() => fileInput.current?.click()} disabled={busy}><Upload size={14} /> Upload</button><input ref={fileInput} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} aria-label="Choose files to upload" />
        <button className="btn" onClick={() => setName({ kind: 'folder', value: '' })}><FolderPlus size={14} /> New folder</button><button className="btn" onClick={() => setName({ kind: 'file', value: '' })}><FilePlus2 size={14} /> New file</button></div>}
      {name && <form className="card flex flex-wrap items-center gap-2 p-3" onSubmit={(e) => { e.preventDefault(); void submitName(); }}><label className="text-xs font-medium">{name.kind === 'folder' ? 'Folder name' : name.kind === 'file' ? 'File name' : name.kind === 'rename' ? `Rename ${baseName(name.from!)} to` : `Copy ${baseName(name.from!)} as`}</label>
        <input className="input max-w-64" autoFocus value={name.value} onChange={(e) => setName({ ...name, value: e.target.value })} /><button className="btn btn-primary">OK</button><button type="button" className="btn" onClick={() => setName(null)}>Cancel</button></form>}
      {err instanceof ApiError && <ErrorBanner>{err.message}</ErrorBanner>}
      {loading ? <Skeleton className="h-40" /> : (
        <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="px-4 py-2">Name</th><th className="px-4 py-2">Size</th><th className="px-4 py-2">Modified</th><th /></tr></thead>
          <tbody className="divide-y divide-line">
            {path && !searching && <tr><td className="px-4 py-2" colSpan={4}><button className="flex items-center gap-2 text-mute hover:text-fg" onClick={() => go(parentPath(path))}><ArrowUp size={14} /> Up</button></td></tr>}
            {!rows?.length && <tr><td className="px-4 py-6 text-center text-mute" colSpan={4}>{searching ? 'Nothing matches.' : 'This folder is empty.'}</td></tr>}
            {rows?.map((e) => { const p = full(e); return (
              <tr key={p}><td className="px-4 py-2">{e.type === 'dir' ? <button className="flex items-center gap-2 font-medium hover:underline" onClick={() => { setSearching(''); go(p); }}><FolderOpen size={14} className="text-accent" />{searching ? p : e.name}</button>
                : <span className="flex items-center gap-2">{e.type === 'link' ? <Link2 size={14} className="text-mute" /> : <FileIcon size={14} className="text-mute" />}{e.type === 'file' ? <button className="hover:underline" onClick={() => void open(p)}>{searching ? p : e.name}</button> : <span>{searching ? p : e.name}</span>}</span>}</td>
                <td className="px-4 py-2 text-xs">{e.type === 'dir' ? '—' : formatSize(e.size)}</td><td className="px-4 py-2 text-xs text-mute">{new Date(e.mtime * 1000).toLocaleString()}</td>
                <td className="whitespace-nowrap px-4 py-2 text-right">
                  <a className="btn mr-1 px-2" aria-label={`Download ${e.name}`} href={`/api/files/${enc(vol.name)}/download?path=${enc(p)}`}><Download size={13} /></a>
                  {rw && <>{e.type === 'file' && isArchive(e.name) && <button className="btn mr-1 px-2" aria-label={`Extract ${e.name}`} onClick={async () => { try { await post('extract', { path: p, dest: parentPath(p) }); toast.ok('Extracted'); refresh(); } catch (er) { fail(er); } }}><Package size={13} /></button>}
                    <button className="btn mr-1 px-2" aria-label={`Rename ${e.name}`} onClick={() => setName({ kind: 'rename', from: p, value: e.name })}><Pencil size={13} /></button>
                    <button className="btn mr-1 px-2" aria-label={`Copy ${e.name}`} onClick={() => setName({ kind: 'copy', from: p, value: `copy of ${e.name}` })}><Copy size={13} /></button>
                    <button className="btn px-2 text-bad" aria-label={`Delete ${e.name}`} onClick={() => setDel({ ...e, name: p })}><Trash2 size={13} /></button></>}</td></tr>); })}
          </tbody></table></div>)}
      {edit && <div role="dialog" aria-modal="true" aria-label={`Edit ${edit.path}`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="card flex max-h-[90vh] w-full max-w-4xl flex-col p-4">
        <div className="mb-2 flex items-center justify-between"><h2 className="font-mono text-sm">{edit.path}</h2><button className="btn px-2" aria-label="Close editor" onClick={() => setEdit(null)}><X size={14} /></button></div>
        {edit.truncated && <ErrorBanner>The file is larger than 2 MB, so only the start is shown. Saving would cut the rest off: download it, or upload a replacement.</ErrorBanner>}
        <textarea className="input min-h-96 flex-1 font-mono text-xs" spellCheck={false} readOnly={!rw || edit.truncated} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
        <div className="mt-3 flex justify-end gap-2"><button className="btn" onClick={() => setEdit(null)}>Close</button>{rw && !edit.truncated && <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>Save</button>}</div></div></div>}
      <ConfirmDialog open={!!del} danger title={`Delete ${baseName(del?.name ?? '')}?`} body={del?.type === 'dir' ? 'The folder and everything in it are deleted for good.' : 'The file is deleted for good.'} confirmLabel="Delete" onCancel={() => setDel(null)}
        onConfirm={async () => { const d = del; setDel(null); if (!d) return; try { await api(`/files/${enc(vol.name)}?path=${enc(d.name)}`, { method: 'DELETE' }); toast.ok('Deleted'); refresh(); } catch (e) { fail(e); } }} />
    </div>
  );
}

