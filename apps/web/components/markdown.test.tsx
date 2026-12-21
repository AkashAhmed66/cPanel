import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Blocks } from './markdown';
import { parseMarkdown } from '../lib/markdown';

// the copy button is a client component with state; its markup is all that matters here
vi.mock('./copy-button', () => ({ CopyButton: () => <button type="button" aria-label="Copy to clipboard" /> }));
const html = (s: string) => renderToStaticMarkup(<Blocks blocks={parseMarkdown(s)} />);

describe('documentation renderer', () => {
  it('renders headings with anchors, key-capped UI names, code and links', () => {
    const h = html('## Create a webhook\n\nPress [[Create webhook]] and run `docker ps`, then read [the guide](/docs/webhooks#signing).');
    expect(h).toContain('<h2 id="create-a-webhook"'); expect(h).toContain('href="#create-a-webhook"'); expect(h).toMatch(/<kbd[^>]*>Create webhook<\/kbd>/); expect(h).toMatch(/<code[^>]*>docker ps<\/code>/); expect(h).toContain('href="/docs/webhooks#signing"');
  });
  it('opens outside links in a new tab without leaking the opener', () => {
    const h = html('[site](https://example.com/x)'); expect(h).toContain('target="_blank"'); expect(h).toContain('rel="noopener noreferrer"');
  });
  it('shows raw HTML and script as plain text, and drops unsafe link targets', () => {
    const h = html('<script>alert(1)</script> and <img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1)) [worse](//evil.example.com)');
    expect(h).not.toContain('<script'); expect(h).not.toContain('<img'); expect(h).toContain('&lt;script&gt;'); expect(h).not.toContain('javascript:'); expect(h).not.toContain('evil.example.com'); expect(h).not.toContain('href="//');
  });
  it('renders lists, tables, callouts and code blocks with a copy button', () => {
    const h = html('1. One\n2. Two\n\n- a\n- b\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> **Warning** Be careful\n\n```bash\nls -la\n```');
    expect(h).toContain('<ol'); expect(h).toContain('<ul'); expect(h).toContain('<table'); expect(h).toContain('<th'); expect(h).toContain('<aside'); expect(h).toContain('Be careful'); expect(h).toContain('ls -la'); expect(h).toContain('Copy to clipboard'); expect(h).toContain('bash');
  });
  it('keeps a code block verbatim, including markup characters', () => { expect(html('```\n<b>x</b> **y**\n```')).toContain('&lt;b&gt;x&lt;/b&gt; **y**'); });
});
