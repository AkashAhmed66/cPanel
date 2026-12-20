import type { DomainOptions } from './types';

/** Same rule the host agent enforces; anything else never reaches a config file. */
export const DOMAIN_RE = /^(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}|[a-z0-9-]+\.localhost|localhost)$/;
export const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const HEADER_NAME_RE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
export const isLocalDomain = (n: string) => n === 'localhost' || n.endsWith('.localhost');

/** Where a site's traffic goes. */
export type SiteTarget =
  | { kind: 'app'; alias: string; port: number } // an application, reached by its alias on the shared apps network
  | { kind: 'panel' } // the panel itself (web UI + API)
  | { kind: 'redirect'; url: string; code: 301 | 302 }; // answer with a redirect, no backend

export interface SiteInput {
  name: string; aliases?: string[]; target: SiteTarget;
  hasCert: boolean; forceHttps: boolean; options: DomainOptions;
  /** Only passed when it has been explicitly approved. */
  customSnippet?: string | null;
}

export const siteFileName = (domain: string) => `${domain}.conf`;
export const CERT_DIR = '/etc/nginx/panel-certs';
export const ACME_ROOT = '/var/www/acme';
export const LOG_DIR = '/var/log/nginx';

// Directives that can read/write arbitrary files, load code, or break out of the generated server block.
const FORBIDDEN = ['include', 'alias', 'root', 'load_module', 'ssl_certificate', 'ssl_certificate_key', 'ssl_trusted_certificate', 'ssl_dhparam', 'ssl_password_file', 'access_log', 'error_log',
  'server_name', 'listen', 'server', 'upstream', 'http', 'events', 'proxy_cache_path', 'client_body_temp_path', 'proxy_temp_path', 'auth_basic_user_file', 'auth_request',
  'fastcgi_pass', 'uwsgi_pass', 'scgi_pass', 'perl', 'perl_set', 'js_import', 'js_content', 'js_set', 'resolver', 'user', 'pid', 'lock_file', 'working_directory', 'env', 'daemon'];
const FORBIDDEN_RE = new RegExp(`(^|[;{}\\s])(${FORBIDDEN.join('|')}|[a-z_]*_by_lua[a-z_]*|lua_[a-z_]+)\\s`, 'i');

/** Returns an error message, or null if the snippet is acceptable. nginx -t remains the final gate. */
export function checkSnippet(snippet: string): string | null {
  if (snippet.length > 16 * 1024) return 'The snippet is too long (16 KB max)';
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(snippet)) return 'The snippet contains control characters';
  let depth = 0; let inStr: string | null = null; let prev = '';
  for (const ch of snippet) {
    if (inStr) { if (ch === inStr && prev !== '\\') inStr = null; }
    else if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth < 0) return 'Unbalanced braces: the snippet closes a block it did not open'; }
    prev = ch;
  }
  if (depth !== 0 || inStr) return 'Unbalanced braces or quotes in the snippet';
  const m = FORBIDDEN_RE.exec(snippet.replace(/#.*$/gm, ''));
  if (m) return `The directive "${m[2].toLowerCase()}" is not allowed in custom snippets`;
  return null;
}

/** Header values go inside a quoted nginx string: refuse anything that could end the string or the statement. */
export function checkHeader(name: string, value: string): string | null {
  if (!HEADER_NAME_RE.test(name)) return `"${name}" is not a valid header name`;
  if (value.length > 512 || /[\u0000-\u001f"'\\$;{}]/.test(value)) return `The value of ${name} contains characters that are not allowed (quotes, backslash, $, ; { } or control characters)`;
  return null;
}

/** An https/http URL to a public host name, optionally with a plain path. Returns an error or null. */
export function checkRedirectUrl(url: string): string | null {
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return 'The redirect URL cannot contain spaces or control characters';
  let u: URL;
  try { u = new URL(url); } catch { return 'Enter a full URL such as https://www.example.com'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'The redirect target must be an http:// or https:// URL';
  if (u.username || u.password || u.search || u.hash) return 'The redirect target cannot contain credentials, a query string or a fragment';
  if (!DOMAIN_RE.test(u.hostname)) return 'The redirect target must use a domain name';
  if (!/^\/[A-Za-z0-9._~\-/%]*$/.test(u.pathname)) return 'The redirect path contains characters that are not allowed';
  if (url.length > 300) return 'The redirect URL is too long';
  return null;
}

/** The redirect target rebuilt from its parsed parts, so only validated pieces ever reach the config. */
export function canonicalRedirect(url: string): string { const u = new URL(url); return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}`; }

const GZIP_TYPES = 'text/plain text/css text/xml text/javascript application/javascript application/json application/xml image/svg+xml';
const STATIC_EXT = 'css|js|mjs|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf';

/** Sent with every page and API response of the panel itself. Next.js needs inline scripts and styles; everything else is same-origin only, and the panel cannot be framed. */
export const PANEL_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

function forwardHeaders(ws: boolean): string[] {
  return [
    '    proxy_http_version 1.1;', '    proxy_set_header Host $host;', '    proxy_set_header X-Real-IP $remote_addr;',
    '    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;', '    proxy_set_header X-Forwarded-Proto $scheme;',
    ...(ws ? ['    proxy_set_header Upgrade $http_upgrade;', '    proxy_set_header Connection $connection_upgrade;'] : []),
  ];
}

function proxyBlock(t: SiteTarget, o: DomainOptions): string {
  const ws = o.websocket !== false; // on by default: harmless when unused
  if (t.kind === 'panel') {
    return [
      '  set $panel_api http://api:4000;', '  set $panel_web http://web:3000;',
      // admin tools are checked against the panel session, exactly as on the default host
      '  add_header X-Content-Type-Options "nosniff" always;', '  add_header X-Frame-Options "DENY" always;', '  add_header Referrer-Policy "same-origin" always;', '  add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;',
      `  add_header Content-Security-Policy "${PANEL_CSP}" always;`,
      '  location = /_tool_auth { internal; proxy_pass $panel_api/api/tools/auth; proxy_pass_request_body off; proxy_set_header Content-Length ""; proxy_set_header Cookie $http_cookie; }',
      '  location ~ ^/tools/adminer/(?<tool_slug>[a-z0-9-]+)/(?<tool_rest>.*)$ {', '    auth_request /_tool_auth;', '    set $adminer_upstream http://tool-adminer-$tool_slug:8080;', '    proxy_pass $adminer_upstream/$tool_rest$is_args$args;', '    proxy_set_header Host $host;', '  }',
      '  location = /api/terminal/ws {', '    proxy_pass $panel_api;', ...forwardHeaders(true), '    proxy_set_header X-Forwarded-Host $http_host;', '    proxy_read_timeout 3h;', '    proxy_send_timeout 3h;', '    proxy_buffering off;', '  }',
      '  location /api/ {', '    proxy_pass $panel_api;', ...forwardHeaders(false), '    proxy_set_header X-Forwarded-Host $http_host;', '    proxy_read_timeout 120s;', '    proxy_request_buffering off;', '  }',
      '  location / {', '    proxy_pass $panel_web;', ...forwardHeaders(ws), '  }',
    ].join('\n');
  }
  if (t.kind !== 'app') return '';
  const lines = [`  set $panel_upstream http://${t.alias}:${t.port};`];
  if (o.cacheStatic) {
    lines.push(`  location ~* \\.(?:${STATIC_EXT})$ {`, '    proxy_pass $panel_upstream;', ...forwardHeaders(false), '    proxy_cache panel_cache;', '    proxy_cache_valid 200 301 302 7d;', '    proxy_cache_use_stale error timeout updating http_500 http_502 http_503;',
      '    add_header X-Cache-Status $upstream_cache_status always;', '    expires 7d;', '  }');
  }
  lines.push('  location / {', '    proxy_pass $panel_upstream;', ...forwardHeaders(ws), '    proxy_read_timeout 60s;', '  }');
  return lines.join('\n');
}

function assertSafe(i: SiteInput) {
  const names = [i.name, ...(i.aliases ?? [])];
  for (const n of names) if (!DOMAIN_RE.test(n)) throw new Error(`Refusing to generate a config for the invalid domain "${n}"`);
  if (new Set(names).size !== names.length) throw new Error('Duplicate names in one site');
  if (i.target.kind === 'app') {
    if (!ALIAS_RE.test(i.target.alias)) throw new Error('Invalid upstream alias');
    if (!Number.isInteger(i.target.port) || i.target.port < 1 || i.target.port > 65535) throw new Error('Invalid upstream port');
  }
  if (i.target.kind === 'redirect') { const e = checkRedirectUrl(i.target.url); if (e) throw new Error(e); if (![301, 302].includes(i.target.code)) throw new Error('Invalid redirect code'); }
  const mb = i.options.clientMaxBodyMb;
  if (mb !== undefined && (!Number.isInteger(mb) || mb < 1 || mb > 1024)) throw new Error('Invalid client_max_body_size');
  const hs = i.options.headers ?? [];
  if (hs.length > 10) throw new Error('At most 10 custom headers');
  for (const h of hs) { const e = checkHeader(h.name, h.value); if (e) throw new Error(e); }
  if (i.customSnippet) { const e = checkSnippet(i.customSnippet); if (e) throw new Error(e); }
}

/** One domain, one file. Everything interpolated has been validated above. */
export function renderSite(i: SiteInput): string {
  assertSafe(i);
  const o = i.options;
  const serverNames = [i.name, ...(i.aliases ?? [])].join(' ');
  const common = [
    `  server_name ${serverNames};`,
    `  access_log ${LOG_DIR}/${i.name}.access.log;`,
    `  location ^~ /.well-known/acme-challenge/ { root ${ACME_ROOT}; default_type text/plain; }`,
  ];
  const headers = (o.headers ?? []).map((h) => `  add_header ${h.name} "${h.value}" always;`);
  const body = (): string[] => {
    if (i.target.kind === 'redirect') {
      const dest = canonicalRedirect(i.target.url);
      return [`  location / { return ${i.target.code} ${dest}$request_uri; }`];
    }
    return [
      `  client_max_body_size ${o.clientMaxBodyMb ?? 10}m;`, ...(o.gzip !== false ? ['  gzip on;', `  gzip_types ${GZIP_TYPES};`] : []),
      ...(o.rateLimit ? ['  limit_req zone=panel_rl burst=20 nodelay;'] : []), ...headers, proxyBlock(i.target, o),
    ];
  };
  const out: string[] = [`# Generated by the panel for ${i.name}. Manual edits are overwritten; use the domain's custom snippet instead.`];
  const redirectToHttps = i.hasCert && i.forceHttps;
  out.push('server {', '  listen 80;', ...common, ...(redirectToHttps ? ['  location / { return 301 https://$host$request_uri; }'] : body()), '}');
  if (i.hasCert) {
    out.push('', 'server {', '  listen 443 ssl;', '  http2 on;', ...common,
      `  ssl_certificate ${CERT_DIR}/${i.name}/fullchain.pem;`, `  ssl_certificate_key ${CERT_DIR}/${i.name}/privkey.pem;`,
      '  ssl_protocols TLSv1.2 TLSv1.3;', '  ssl_session_cache shared:SSL:10m;', '  ssl_session_timeout 1d;', '  ssl_session_tickets off;',
      ...(o.hsts ? ['  add_header Strict-Transport-Security "max-age=31536000" always;'] : []),
      ...body(),
      ...(i.customSnippet ? ['  # --- approved custom snippet ---', ...i.customSnippet.split('\n').map((l) => `  ${l}`)] : []),
      '}');
  }
  // custom snippets only apply to the HTTPS server; without a certificate there is nothing to attach them to
  return out.join('\n') + '\n';
}
