import type { MetricSample } from '@panel/shared';

export interface Point { t: number; cpu: number; mem: number; rx: number; tx: number }

export function toSeries(samples: MetricSample[]): Point[] {
  const sorted = [...samples].sort((a, b) => a.ts - b.ts);
  return sorted.map((s, i) => {
    const prev = sorted[i - 1];
    const dt = prev ? (s.ts - prev.ts) / 1000 : 0;
    const rate = (cur: number, before?: number) => (prev && before !== undefined && dt > 0 && cur >= before ? (cur - before) / dt : 0);
    return {
      t: s.ts, cpu: s.snapshot.cpuPercent,
      mem: s.snapshot.mem.total ? (s.snapshot.mem.used / s.snapshot.mem.total) * 100 : 0,
      rx: rate(s.snapshot.net.rxBytes, prev?.snapshot.net.rxBytes),
      tx: rate(s.snapshot.net.txBytes, prev?.snapshot.net.txBytes),
    };
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}
