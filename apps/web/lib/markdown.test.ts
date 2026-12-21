import { describe, expect, it } from 'vitest';
import { blockText, inlineText, outline, parseInline, parseMarkdown, safeHref, slugify } from './markdown';

const md = (s: string) => parseMarkdown(s);

describe('inline text', () => {
  it('reads code, bold, italic, UI names and links', () => {
    expect(parseInline('Press [[Create webhook]] to run `docker ps` **now** and *later*, see [the guide](/docs/webhooks#signing).')).toEqual([
      { t: 'text', v: 'Press ' }, { t: 'ui', v: 'Create webhook' }, { t: 'text', v: ' to run ' }, { t: 'code', v: 'docker ps' }, { t: 'text', v: ' ' }, { t: 'strong', c: [{ t: 'text', v: 'now' }] }, { t: 'text', v: ' and ' }, { t: 'em', c: [{ t: 'text', v: 'later' }] },
      { t: 'text', v: ', see ' }, { t: 'link', href: '/docs/webhooks#signing', c: [{ t: 'text', v: 'the guide' }] }, { t: 'text', v: '.' }]);
  });
  it('treats * in code and escaped characters literally, and nests emphasis in links', () => {
    expect(parseInline('`a * b` and \\*not em\\* and 2 * 3 * 4')).toEqual([{ t: 'code', v: 'a * b' }, { t: 'text', v: ' and *not em* and 2 * 3 * 4' }]);
    expect(inlineText(parseInline('[**bold** link](https://example.com)'))).toBe('bold link');
  });
  it('leaves unmatched markers as text', () => { expect(inlineText(parseInline('a ` b [[c and **d'))).toBe('a ` b [[c and **d'); });
  it('drops links that are not safe and keeps their text', () => {
    for (const h of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.example.com', 'vbscript:x', 'file:///etc/passwd']) {
      expect(safeHref(h)).toBeNull(); expect(parseInline(`[click](${h})`)).toEqual([{ t: 'text', v: 'click' }]);
    }
    for (const h of ['/apps', '/docs/a#b', '#top', 'https://example.com/x?y=1', 'http://example.com', 'mailto:a@b.co']) expect(safeHref(h)).toBe(h);
  });
});

describe('blocks', () => {
  it('headings get unique anchors, and level 1 is shown as level 2', () => {
    const b = md('# Title\n\n## Same\n\ntext\n\n## Same\n\n### Third **bold**'); const o = outline(b);
    expect(o).toEqual([{ id: 'title', text: 'Title', level: 2 }, { id: 'same', text: 'Same', level: 2 }, { id: 'same-2', text: 'Same', level: 2 }, { id: 'third-bold', text: 'Third bold', level: 3 }]); expect(slugify('Ünï!!')).toBe('n'); expect(slugify('!!!')).toBe('section');
  });
  it('joins wrapped paragraph lines and splits at blank lines', () => {
    expect(md('one\ntwo\n\nthree')).toMatchObject([{ t: 'p' }, { t: 'p' }]); expect(inlineText((md('one\ntwo')[0] as any).c)).toBe('one two');
  });
  it('bullet and numbered lists, nested, with continuation lines and code inside items', () => {
    const b = md('1. First\n   wrapped\n2. Second:\n\n   ```bash\n   docker ps\n   ```\n\n   - nested a\n   - nested b\n3. Third\n\n- bullet');
    expect(b[0]).toMatchObject({ t: 'list', ordered: true, start: 1 }); const l = b[0] as any; expect(l.items).toHaveLength(3);
    expect(inlineText(l.items[0][0].c)).toBe('First wrapped'); expect(l.items[1][1]).toMatchObject({ t: 'code', lang: 'bash', v: 'docker ps' }); expect(l.items[1][2]).toMatchObject({ t: 'list', ordered: false }); expect(l.items[1][2].items).toHaveLength(2);
    expect(b[1]).toMatchObject({ t: 'list', ordered: false });
  });
  it('numbered lists keep their starting number', () => { expect(md('3. a\n4. b')[0]).toMatchObject({ ordered: true, start: 3 }); });
  it('fenced code is verbatim and does not interpret markup; an unclosed fence runs to the end', () => {
    expect(md('```yaml\na: **b**\n# not a heading\n```\nafter')).toMatchObject([{ t: 'code', lang: 'yaml', v: 'a: **b**\n# not a heading' }, { t: 'p' }]);
    expect(md('```\nopen')[0]).toMatchObject({ t: 'code', v: 'open' });
  });
  it('tables, including escaped bars and inline markup in cells', () => {
    const t = md('| Name | Use |\n| --- | --- |\n| `a\\|b` | **x** |\n| c | [[Save]] |')[0] as any;
    expect(t.t).toBe('table'); expect(t.head.map(inlineText)).toEqual(['Name', 'Use']); expect(t.rows).toHaveLength(2); expect(inlineText(t.rows[0][0])).toBe('a|b'); expect(t.rows[1][1][0]).toEqual({ t: 'ui', v: 'Save' });
  });
  it('quotes become callouts when they start with a label', () => {
    expect(md('> **Warning** this deletes data')[0]).toMatchObject({ t: 'quote', kind: 'warning' }); expect(md('> **Note:** hi')[0]).toMatchObject({ kind: 'note' }); expect(md('> **Tip** x')[0]).toMatchObject({ kind: 'tip' });
    expect(md('> **Important** x')[0]).toMatchObject({ kind: 'important' }); expect(md('> just a quote')[0]).toMatchObject({ kind: 'plain' });
  });
  it('horizontal rules', () => { expect(md('a\n\n---\n\nb').map((x) => x.t)).toEqual(['p', 'hr', 'p']); });
  it('raw HTML is just text: nothing is interpreted', () => {
    const b = md('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>'); expect(b.every((x) => x.t === 'p')).toBe(true); expect(blockText(b[0])).toBe('<script>alert(1)</script>');
  });
  it('gives text for search', () => { expect(blockText(md('## Head\n\n- a **b**\n- c')[1])).toBe('a b c'); });
  it('copes with Windows line endings and empty input', () => { expect(md('## A\r\n\r\ntext\r\n')).toHaveLength(2); expect(md('')).toEqual([]); });
});
