'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ContainerSummary, MetricSample, MetricSnapshot } from '@panel/shared';
import { ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { formatBytes, toSeries } from '@/lib/series';

const RANGES = ['1h', '24h', '7d'] as const;
const unavailable = (e: unknown) => e instanceof ApiError && e.status === 503;

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="card p-4"><div className="text-xs text-mute">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>{sub && <div className="text-xs text-mute">{sub}</div>}</div>;
}
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function Dashboard() {
  const me = useMe(); const canAlerts = me.data?.permissions.includes('alerts:view') ?? false;
  const alerts = useQuery({ queryKey: ['alerts-summary'], queryFn: () => api<{ firing: number; critical: number; pending: number }>('/alerts/summary'), refetchInterval: 30000, retry: false, enabled: canAlerts });
  const [range, setRange] = useState<(typeof RANGES)[number]>('1h');
  const live = useQuery({ queryKey: ['metrics'], queryFn: () => api<MetricSnapshot>('/server/metrics'), refetchInterval: 5000, retry: false });
  const hist = useQuery({ queryKey: ['metrics-history', range], queryFn: () => api<MetricSample[]>(`/server/metrics/history?range=${range}`), refetchInterval: 15000, retry: false });
  const cons = useQuery({ queryKey: ['containers'], queryFn: () => api<ContainerSummary[]>('/docker/containers'), refetchInterval: 10000, retry: false });

  const m = live.data; const series = toSeries(hist.data ?? []);
  const running = cons.data?.filter((c) => c.state === 'running').length ?? 0;
  const down = [live.error, cons.error].some(unavailable);
  const memPct = m ? (m.mem.used / m.mem.total) * 100 : 0;
  const disk = m?.disk[0];
  const uptime = m ? `${Math.floor(m.uptimeSec / 86400)}d ${Math.floor((m.uptimeSec % 86400) / 3600)}h` : '—';

  return (
    <div className="space-y-5">
      {alerts.data && alerts.data.firing > 0 && <Link href="/monitoring" className={`mb-4 block rounded-md border px-4 py-2 text-sm ${alerts.data.critical ? 'border-bad/40 bg-bad/10 text-bad' : 'border-warn bg-warn/10 text-warn'}`}>{alerts.data.firing} alert{alerts.data.firing === 1 ? ' is' : 's are'} firing{alerts.data.critical ? ` (${alerts.data.critical} critical)` : ''}. View alerts</Link>}
      <PageHeader title="Overview" actions={<div className="flex gap-1" role="group" aria-label="Time range">{RANGES.map((r) => <button key={r} className={`btn ${r === range ? 'btn-primary' : ''}`} onClick={() => setRange(r)}>{r}</button>)}</div>} />
      {down && <ErrorBanner>The host agent is unreachable, so live server data is unavailable. Check that the agent service is running (`docker compose ps agent` on the server).</ErrorBanner>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        {live.isLoading ? Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24" />) : <>
          <Stat label="CPU" value={m ? `${m.cpuPercent.toFixed(0)}%` : '—'} sub={m ? `load ${m.load.map((l) => l.toFixed(2)).join(' ')}` : undefined} />
          <Stat label="Memory" value={m ? `${memPct.toFixed(0)}%` : '—'} sub={m ? `${formatBytes(m.mem.used)} / ${formatBytes(m.mem.total)}` : undefined} />
          <Stat label="Disk" value={disk ? `${((disk.used / disk.total) * 100).toFixed(0)}%` : '—'} sub={disk ? `${disk.mount} · ${formatBytes(disk.used)} / ${formatBytes(disk.total)}` : undefined} />
          <Stat label="Containers" value={cons.data ? `${running} / ${cons.data.length}` : '—'} sub="running / total" />
          <Stat label="Uptime" value={uptime} />
        </>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-4"><div className="mb-2 text-sm font-medium">CPU & memory (%)</div>
          {series.length === 0 ? <div className="py-10 text-center text-sm text-mute">{hist.isLoading ? 'Loading…' : 'No samples yet. The worker records one every 15 seconds.'}</div> :
            <ResponsiveContainer width="100%" height={220}><AreaChart data={series}><CartesianGrid stroke="var(--line)" /><XAxis dataKey="t" tickFormatter={time} stroke="var(--mute)" fontSize={11} /><YAxis domain={[0, 100]} stroke="var(--mute)" fontSize={11} /><Tooltip labelFormatter={(t) => time(Number(t))} /><Area dataKey="cpu" name="CPU" stroke="var(--accent)" fill="var(--accent)" fillOpacity={0.15} /><Area dataKey="mem" name="Memory" stroke="var(--ok)" fill="var(--ok)" fillOpacity={0.1} /></AreaChart></ResponsiveContainer>}
        </div>
        <div className="card p-4"><div className="mb-2 text-sm font-medium">Network (bytes/s)</div>
          {series.length === 0 ? <div className="py-10 text-center text-sm text-mute">No samples yet.</div> :
            <ResponsiveContainer width="100%" height={220}><LineChart data={series}><CartesianGrid stroke="var(--line)" /><XAxis dataKey="t" tickFormatter={time} stroke="var(--mute)" fontSize={11} /><YAxis tickFormatter={(v) => formatBytes(v)} stroke="var(--mute)" fontSize={11} width={70} /><Tooltip labelFormatter={(t) => time(Number(t))} formatter={(v) => formatBytes(Number(v)) + '/s'} /><Line dataKey="rx" name="Received" stroke="var(--accent)" dot={false} /><Line dataKey="tx" name="Sent" stroke="var(--warn)" dot={false} /></LineChart></ResponsiveContainer>}
        </div>
      </div>
    </div>
  );
}
