import { expiryText, expiryTone, domainTone } from './domains';

describe('expiry helpers', () => {
  it('colours by urgency', () => { expect(expiryTone(60)).toBe('text-ok'); expect(expiryTone(30)).toBe('text-warn'); expect(expiryTone(8)).toBe('text-warn'); expect(expiryTone(7)).toBe('text-bad'); expect(expiryTone(-1)).toBe('text-bad'); });
  it('words days naturally', () => { expect(expiryText(1)).toBe('1 day left'); expect(expiryText(12)).toBe('12 days left'); expect(expiryText(0)).toBe('expires today'); expect(expiryText(-1)).toBe('expired 1 day ago'); expect(expiryText(-9)).toBe('expired 9 days ago'); });
});
describe('domainTone', () => {
  it('pending is amber, unassigned grey, secured green, unsecured amber', () => {
    expect(domainTone({ status: 'pending', appId: null, certificate: null })).toBe('bg-warn');
    expect(domainTone({ status: 'verified', appId: null, certificate: null })).toBe('bg-mute');
    expect(domainTone({ status: 'verified', appId: 'a', certificate: null })).toBe('bg-warn');
    expect(domainTone({ status: 'verified', appId: 'a', certificate: { id: 'c', kind: 'acme', method: 'http-01', names: ['a.com'], issuer: '', notAfter: '', daysLeft: 50, status: 'active', autoRenew: true } })).toBe('bg-ok');
  });
});
