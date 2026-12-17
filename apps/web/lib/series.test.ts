import { toSeries, formatBytes } from './series';
import type { MetricSample } from '@panel/shared';

const s = (ts: number, cpu: number, used: number, rx: number, tx: number): MetricSample => ({ ts, snapshot: { cpuPercent: cpu, mem: { used, total: 100 }, disk: [], net: { rxBytes: rx, txBytes: tx }, load: [0, 0, 0], uptimeSec: 1 } });

describe('toSeries', () => {
  it('computes memory percent and per-second network rates between samples', () => {
    const out = toSeries([s(0, 10, 25, 0, 0), s(10_000, 20, 50, 1000, 500)]);
    expect(out[1]).toMatchObject({ cpu: 20, mem: 50, rx: 100, tx: 50 });
    expect(out[0]).toMatchObject({ rx: 0, tx: 0 });
  });
  it('treats a counter reset (negative delta) as 0, not a negative rate', () => {
    expect(toSeries([s(0, 1, 1, 5000, 5000), s(10_000, 1, 1, 100, 100)])[1]).toMatchObject({ rx: 0, tx: 0 });
  });
  it('sorts out-of-order samples and handles empty input', () => {
    expect(toSeries([s(10_000, 1, 1, 0, 0), s(0, 1, 1, 0, 0)]).map((p) => p.t)).toEqual([0, 10_000]);
    expect(toSeries([])).toEqual([]);
  });
  it('does not divide by zero when two samples share a timestamp', () => {
    expect(Number.isFinite(toSeries([s(5, 1, 1, 0, 0), s(5, 1, 1, 10, 10)])[1].rx)).toBe(true);
  });
});
describe('formatBytes', () => {
  it('formats with binary units', () => { expect(formatBytes(0)).toBe('0 B'); expect(formatBytes(1536)).toBe('1.5 KiB'); expect(formatBytes(1024 ** 3)).toBe('1.0 GiB'); });
});
