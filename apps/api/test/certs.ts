import { generate } from 'selfsigned';

/** Real X.509 certificates for tests, with controllable expiry (so renewal logic sees genuine dates). */
export async function makeCert(domains: string[], daysValid = 90, daysAgoStart = 0) {
  const now = Date.now();
  const r = await generate([{ name: 'commonName', value: domains[0] }], {
    keySize: 2048, notBeforeDate: new Date(now - (daysAgoStart + 1) * 86_400_000), notAfterDate: new Date(now + daysValid * 86_400_000),
    extensions: [{ name: 'subjectAltName', altNames: domains.map((d) => ({ type: 2, value: d })) }],
  });
  return { fullchain: r.cert, privkey: r.private };
}
