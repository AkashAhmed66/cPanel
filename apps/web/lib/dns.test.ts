import { statusTone, ttlText, TTL_PRESETS, RECORD_TYPES, TYPE_HELP } from './dns';

describe('ttlText', () => {
  it('uses the largest whole unit', () => { expect(ttlText(60)).toBe('1m'); expect(ttlText(300)).toBe('5m'); expect(ttlText(3600)).toBe('1h'); expect(ttlText(86400)).toBe('1d'); expect(ttlText(90)).toBe('90s'); expect(ttlText(172800)).toBe('2d'); });
  it('every preset is within the API limits (60s to 7 days)', () => { for (const [, s] of TTL_PRESETS) { expect(s).toBeGreaterThanOrEqual(60); expect(s).toBeLessThanOrEqual(604800); } });
});
describe('statusTone', () => {
  it('maps states to colours', () => { expect(statusTone('match')).toBe('text-ok'); expect(statusTone('delegated')).toBe('text-ok'); expect(statusTone('differs')).toBe('text-warn'); expect(statusTone('partial')).toBe('text-warn'); expect(statusTone('missing')).toBe('text-bad'); expect(statusTone('not_delegated')).toBe('text-bad'); expect(statusTone('error')).toBe('text-mute'); });
});
describe('record type help', () => { it('every editable type has a placeholder and a hint', () => { for (const t of RECORD_TYPES) { expect(TYPE_HELP[t].placeholder).toBeTruthy(); expect(TYPE_HELP[t].hint).toBeTruthy(); } }); });
