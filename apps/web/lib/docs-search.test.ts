import { describe, expect, it } from 'vitest';
import { search, snippetOf, type SearchEntry } from './docs-search';

const e = (slug: string, title: string, heading: string, text: string): SearchEntry => ({ slug, title, section: 'S', heading, anchor: heading.toLowerCase(), text });
const index = [
  e('backups', 'Backups', 'Restore a backup', 'Choose the run, press Restore, type the name to confirm.'),
  e('backups', 'Backups', 'Targets', 'A target is where backups are stored: local disk, S3 or SFTP.'),
  e('databases', 'Databases', 'Backups of a database', 'Each database can be backed up on its own.'),
  e('domains', 'Domains', 'Add a domain', 'Type the name and press Add. Then verify ownership with a TXT record.'),
];
describe('documentation search', () => {
  it('finds sections by any word, ranking title and heading matches first', () => {
    expect(search(index, 'backup').map((h) => [h.entry.slug, h.entry.heading])).toEqual([['backups', 'Restore a backup'], ['databases', 'Backups of a database'], ['backups', 'Targets']]); // a heading about backups beats a section that is merely on the Backups page
    expect(search(index, 'restore backup')[0].entry.heading).toBe('Restore a backup');
  });
  it('needs every word, matches word starts, and ignores case and punctuation', () => {
    expect(search(index, 'S3 sftp').map((h) => h.entry.heading)).toEqual(['Targets']); expect(search(index, 'TXT, record!').map((h) => h.entry.slug)).toEqual(['domains']);
    expect(search(index, 'verif').map((h) => h.entry.slug)).toEqual(['domains']); expect(search(index, 'zzz')).toEqual([]); expect(search(index, '')).toEqual([]); expect(search(index, 'a')).toEqual([]);
  });
  it('limits the results and cuts a snippet around the match', () => {
    const many = Array.from({ length: 30 }, (_, i) => e('p' + i, 'Page ' + i, 'Heading ' + i, 'needle here')); expect(search(many, 'needle', 5)).toHaveLength(5);
    const s = snippetOf('x'.repeat(200) + ' needle ' + 'y'.repeat(200), ['needle']); expect(s.startsWith('…') && s.endsWith('…') && s.includes('needle')).toBe(true); expect(snippetOf('short text', ['text'])).toBe('short text');
  });
});
