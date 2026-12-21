'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Box, Boxes, Database, Globe, GitBranch, HardDrive, History, Image as ImageIcon, KeyRound, LayoutDashboard, Server, LockKeyhole, LogOut, Mail, MailOpen, Moon, Forward, ListOrdered, TerminalSquare, FolderTree, Activity, DatabaseBackup, Network, Rocket, ShieldCheck, Sun, Users, Workflow, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, api } from '@/lib/api';
import { visibleNav } from '@/lib/nav';
import { Skeleton } from './ui';

const ICONS: Record<string, LucideIcon> = {
  '/': LayoutDashboard, '/apps': Rocket, '/git': GitBranch, '/deployments': History, '/pipelines': Workflow,
  '/docker/containers': Boxes, '/docker/images': ImageIcon, '/docker/volumes': HardDrive, '/docker/networks': Network, '/terminal': TerminalSquare, '/files': FolderTree, '/processes': Activity, '/backups': DatabaseBackup, '/settings/tokens': KeyRound, '/databases': Database,
  '/domains': Globe, '/dns': Network, '/ssl': LockKeyhole, '/mail': MailOpen, '/mail/domains': Globe, '/mail/mailboxes': Mail, '/mail/forwarders': Forward, '/mail/queue': ListOrdered,
  '/nginx': Server, '/docs': BookOpen, '/settings/users': Users, '/settings/registries': KeyRound,
};
const iconFor = (href: string) => ICONS[href] ?? Box;

export interface Me { id: string; email: string; role: string; permissions: string[] }
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/auth/me'), retry: false });

function ThemeToggle() {
  const [dark, setDark] = useState(true);
  useEffect(() => { const d = localStorage.getItem('theme') !== 'light'; setDark(d); document.documentElement.classList.toggle('dark', d); }, []);
  return <button className="btn" aria-label="Toggle theme" onClick={() => { const d = !dark; setDark(d); localStorage.setItem('theme', d ? 'dark' : 'light'); document.documentElement.classList.toggle('dark', d); }}>{dark ? <Sun size={14} /> : <Moon size={14} />}</button>;
}

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe(); const router = useRouter(); const path = usePathname(); const qc = useQueryClient();
  useEffect(() => { if (me.error instanceof ApiError && me.error.status === 401) router.replace('/login'); }, [me.error, router]);
  if (me.isLoading || !me.data) return <div className="p-8"><Skeleton className="h-6 w-48" /></div>;
  const groups = visibleNav(me.data.permissions);
  const crumbs = path.split('/').filter(Boolean);
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-line bg-panel p-3">
        <div className="mb-4 px-2 text-sm font-semibold tracking-tight">Panel</div>
        <nav aria-label="Main" className="space-y-4">
          {groups.map((g) => (
            <div key={g.title || 'root'}>
              {g.title && <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-mute">{g.title}</div>}
              {g.items.map((i) => {
                const Icon = iconFor(i.href); const active = path === i.href || (!!i.prefix && path.startsWith(i.href + '/'));
                return i.soon
                  ? <div key={i.href} title="Coming soon" aria-disabled="true" className="flex cursor-not-allowed items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-mute/60"><Icon size={16} className="shrink-0" />{i.label}</div>
                  : <Link key={i.href} href={i.href} aria-current={active ? 'page' : undefined} className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-hover ${active ? 'bg-accent/15 font-medium text-accent' : 'text-mute hover:text-fg'}`}><Icon size={16} className="shrink-0" />{i.label}</Link>;
              })}
            </div>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-line px-6 py-3">
          <div className="text-sm text-mute" aria-label="Breadcrumb">{['Home', ...crumbs].join(' / ')}</div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-mute">{me.data.email} · {me.data.role}</span>
            <Link className="btn" href="/settings/security"><ShieldCheck size={14} /> Security</Link>
            <ThemeToggle />
            <button className="btn" onClick={async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); qc.clear(); router.replace('/login'); }}><LogOut size={14} /> Sign out</button>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-6">{children}</main>
      </div>
    </div>
  );
}
