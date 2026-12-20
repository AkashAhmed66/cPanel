import type { FileEntry } from '@panel/shared';

export const joinPath = (dir: string, name: string) => (dir ? `${dir.replace(/\/+$/, '')}/${name}` : name);
export const parentPath = (p: string) => { const i = p.replace(/\/+$/, '').lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
export const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? '';
export function crumbs(p: string): { name: string; path: string }[] {
  const parts = p.split('/').filter(Boolean); const out: { name: string; path: string }[] = [];
  parts.forEach((name, i) => out.push({ name, path: parts.slice(0, i + 1).join('/') }));
  return out;
}

export const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i;
export const isArchive = (name: string) => ARCHIVE_RE.test(name);
/** Folders first, then names ignoring case: the order the agent already uses, kept here so a client-side change stays consistent. */
export const sortEntries = (l: FileEntry[]) => [...l].sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

export function formatSize(n: number | null | undefined): string {
  if (n === null || n === undefined || n < 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
export const shortId = (id: string) => id.replace(/^sha256:/, '').slice(0, 12);

/** The WebSocket address for a terminal ticket, on the same host as the page and wss when the page is https. */
export function terminalUrl(loc: { protocol: string; host: string }, ticket: string, cols: number, rows: number) {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/api/terminal/ws?ticket=${encodeURIComponent(ticket)}&cols=${cols}&rows=${rows}`;
}
/** What a close code from the panel means for the person at the keyboard. */
export function closeMessage(code: number, reason: string): string {
  switch (code) {
    case 4408: return 'Disconnected: the session was idle for too long.';
    case 4409: return 'Disconnected: the session reached its time limit.';
    case 4403: return reason || 'This container cannot be opened in a terminal.';
    case 4502: return 'The host agent could not be reached.';
    case 4410: return 'The session was closed by the panel.';
    default: return reason ? `Session ended: ${reason}.` : 'Session ended.';
  }
}

export const VOLUME_KIND: Record<string, string> = { application: 'Application', database: 'Database', panel: 'Panel', mail: 'Mail', ci: 'Pipelines', other: 'Other' };
