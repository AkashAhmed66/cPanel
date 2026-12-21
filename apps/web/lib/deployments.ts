export interface FeedItem {
  id: string; appId: string; appName: string; appSlug: string | null; number: number; status: 'queued' | 'building' | 'starting' | 'live' | 'failed' | 'superseded'; trigger: 'manual' | 'rollback' | 'pipeline';
  imageRef: string | null; commit: string | null; commitSubject: string | null; error: string | null; actorEmail: string | null; createdAt: string; finishedAt: string | null; durationMs: number | null; isCurrent: boolean;
}
export interface FeedPage { items: FeedItem[]; next: string | null }
export interface GitRepo {
  id: string; name: string; slug: string; url: string | null; branch: string | null; hasToken: boolean; rootDir: string | null; dockerfile: string | null; status: string;
  live: { number: number; commit: string | null; commitSubject: string | null } | null;
  latest: { number: number; status: FeedItem['status']; trigger: FeedItem['trigger']; commit: string | null; commitSubject: string | null; error: string | null; createdAt: string; finishedAt: string | null } | null;
}

export const STATUS_TEXT: Record<FeedItem['status'], string> = { queued: 'Queued', building: 'Building', starting: 'Starting', live: 'Live', superseded: 'Replaced', failed: 'Failed' };
export const TRIGGER_TEXT: Record<FeedItem['trigger'], string> = { manual: 'Manual', rollback: 'Rollback', pipeline: 'Pipeline' };
export const STATUSES = Object.keys(STATUS_TEXT) as FeedItem['status'][];

export const shortSha = (s?: string | null) => (s ? s.slice(0, 8) : '');

/** "o/r" from a repository address. */
export function repoLabel(url: string | null): string {
  if (!url) return '';
  try { return new URL(url).pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, ''); } catch { return url; }
}

/** A link to the commit on the host, for the hosts whose layout is known; null for any other. */
export function commitUrl(url: string | null, sha: string | null): string | null {
  if (!url || !sha || !/^[0-9a-f]{7,64}$/.test(sha)) return null;
  try {
    const u = new URL(url); const path = u.pathname.replace(/\.git$/, '').replace(/\/+$/, '');
    if (u.protocol !== 'https:' || path.split('/').filter(Boolean).length < 2) return null;
    if (u.hostname === 'github.com') return `https://github.com${path}/commit/${sha}`;
    if (u.hostname === 'gitlab.com') return `https://gitlab.com${path}/-/commit/${sha}`;
    if (u.hostname === 'bitbucket.org') return `https://bitbucket.org${path}/commits/${sha}`;
    return null;
  } catch { return null; }
}

/** "12 s", "2 min 5 s", "1 h 3 min". */
export function durationText(ms: number | null): string {
  if (ms === null || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`; if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`; return `${Math.floor(s / 3600)} h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)} min` : ''}`;
}

/** What was deployed: the commit for a Git build, otherwise the image. */
export function sourceText(d: Pick<FeedItem, 'commit' | 'commitSubject' | 'imageRef'>): string {
  if (d.commit) return `${shortSha(d.commit)}${d.commitSubject ? ` ${d.commitSubject}` : ''}`;
  return d.imageRef ?? '';
}

export function feedQuery(o: { app?: string; status?: string; before?: string | null; limit?: number }): string {
  const p = new URLSearchParams(); p.set('limit', String(o.limit ?? 50));
  if (o.app) p.set('app', o.app); if (o.status) p.set('status', o.status); if (o.before) p.set('before', o.before);
  return '?' + p.toString();
}
