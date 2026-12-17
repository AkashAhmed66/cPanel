import { ACME_ROOT, checkSnippet, DOMAIN_RE, renderSite, type SiteInput } from '../src/domains/nginx.template';

const base: SiteInput = { name: 'blog.example.com', target: { kind: 'app', alias: 'app-blog', port: 3000 }, hasCert: false, forceHttps: true, options: {} };

describe('renderSite', () => {
  it('HTTP-only: proxies through a re-resolved upstream and always serves ACME challenges', () => {
    const c = renderSite(base);
    expect(c).toContain('server_name blog.example.com;'); expect(c).toContain('set $panel_upstream http://app-blog:3000;'); expect(c).toContain('proxy_pass $panel_upstream;');
    expect(c).toContain(`location ^~ /.well-known/acme-challenge/ { root ${ACME_ROOT};`); expect(c).not.toContain('listen 443'); expect(c).not.toContain('return 301');
    expect(c).toContain('access_log /var/log/nginx/blog.example.com.access.log;');
  });
  it('with a certificate: HTTPS server, redirect from HTTP, certificate paths by domain', () => {
    const c = renderSite({ ...base, hasCert: true });
    expect(c).toContain('listen 443 ssl;'); expect(c).toContain('ssl_certificate /etc/nginx/panel-certs/blog.example.com/fullchain.pem;'); expect(c).toContain('ssl_certificate_key /etc/nginx/panel-certs/blog.example.com/privkey.pem;');
    expect(c).toContain('return 301 https://$host$request_uri;'); expect(c).toContain('TLSv1.2 TLSv1.3');
    const http = c.split('server {')[1]; expect(http).not.toContain('proxy_pass'); // HTTP side only redirects (and serves challenges)
  });
  it('can keep HTTP serving the app when the redirect is off', () => {
    const c = renderSite({ ...base, hasCert: true, forceHttps: false });
    expect(c).not.toContain('return 301'); expect(c.match(/proxy_pass/g)).toHaveLength(2);
  });
  it('options: hsts, rate limit, body size, gzip and websocket toggles', () => {
    const on = renderSite({ ...base, hasCert: true, options: { hsts: true, rateLimit: true, clientMaxBodyMb: 100 } });
    expect(on).toContain('Strict-Transport-Security'); expect(on).toContain('limit_req zone=panel_rl'); expect(on).toContain('client_max_body_size 100m;'); expect(on).toContain('gzip on;'); expect(on).toContain('Upgrade $http_upgrade');
    const off = renderSite({ ...base, hasCert: true, options: { gzip: false, websocket: false } });
    expect(off).not.toContain('gzip on'); expect(off).not.toContain('Upgrade'); expect(off).not.toContain('Strict-Transport-Security');
  });
  it('approved custom snippet goes inside the HTTPS server only', () => {
    const c = renderSite({ ...base, hasCert: true, customSnippet: 'add_header X-Frame-Options DENY;' });
    expect(c.indexOf('X-Frame-Options')).toBeGreaterThan(c.indexOf('listen 443')); expect(c).toContain('approved custom snippet');
    expect(renderSite({ ...base, customSnippet: 'add_header X-Frame-Options DENY;' })).not.toContain('X-Frame-Options'); // no cert: not applied
  });
  it('refuses anything that could inject configuration', () => {
    for (const name of ['a.com; evil', 'a.com\nlisten 1;', 'a b.com', '*.a.com', '../a', 'A.COM', 'a.com{', '']) expect(() => renderSite({ ...base, name })).toThrow();
    expect(() => renderSite({ ...base, target: { kind: 'app', alias: 'app; x', port: 80 } })).toThrow();
    expect(() => renderSite({ ...base, target: { kind: 'app', alias: 'app-x', port: 0 } })).toThrow(); expect(() => renderSite({ ...base, target: { kind: 'app', alias: 'app-x', port: 70000 } })).toThrow();
    expect(() => renderSite({ ...base, options: { clientMaxBodyMb: 0 } })).toThrow(); expect(() => renderSite({ ...base, options: { clientMaxBodyMb: 5000 } })).toThrow();
  });
  it('is deterministic', () => { expect(renderSite({ ...base, hasCert: true })).toBe(renderSite({ ...base, hasCert: true })); });
});

describe('checkSnippet', () => {
  it('accepts normal directives and blocks', () => {
    expect(checkSnippet('add_header X-Test 1;')).toBeNull();
    expect(checkSnippet('location /api/ {\n  proxy_set_header X-A b;\n  return 204;\n}')).toBeNull();
    expect(checkSnippet('# a comment with root and include words\nexpires 1d;')).toBeNull();
  });
  it('rejects file access, code loading and block escapes', () => {
    for (const s of ['root /;', 'alias /etc/;', 'include /etc/passwd;', 'load_module x.so;', 'ssl_certificate /x;', 'access_log /etc/x;', 'listen 8080;', 'server_name evil.com;', 'fastcgi_pass unix:/x;',
      'auth_basic_user_file /etc/shadow;', 'content_by_lua_block { }', 'perl_set $x "";', 'resolver 8.8.8.8;', 'location / { root /; }', 'return 200;\nROOT /x;'])
      expect(checkSnippet(s), s).not.toBeNull();
    expect(checkSnippet('} server { listen 80;')).toMatch(/closes a block/);
    expect(checkSnippet('location / { return 204;')).toMatch(/Unbalanced/);
    expect(checkSnippet('add_header X "unterminated;')).toMatch(/Unbalanced/);
    expect(checkSnippet('x'.repeat(20000))).toMatch(/too long/);
    expect(checkSnippet('add_header X 1;\u0000')).toMatch(/control/);
  });
});

describe('DOMAIN_RE', () => {
  it('matches the agent rule', () => {
    for (const ok of ['example.com', 'a-b.example.co.uk', 'demo.localhost', 'localhost']) expect(DOMAIN_RE.test(ok)).toBe(true);
    for (const bad of ['', 'a', '-a.com', 'a..com', '*.a.com', '1.2.3.4', 'a.com/', 'A.com', 'a.com\n']) expect(DOMAIN_RE.test(bad)).toBe(false);
  });
});
