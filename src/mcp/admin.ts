import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { BodyError, readBoundedText } from '../http/body.js';
import { matchesHost, MCP_SCOPES, type Scope } from './http.js';
import { createToken, decodeScopes, listTokens, revokeToken } from './tokens.js';

export const TOKEN_SETTINGS = '/settings/access-tokens';
const revokePath = /^\/settings\/access-tokens\/([0-9a-f-]{36})\/revoke$/;
export function isTokenAdminPath(path: string) {
  return path === TOKEN_SETTINGS || revokePath.test(path);
}

const scopeLabels: Record<Scope, [string, string]> = {
  'archive:read': ['Read and search', 'Find captures and read their metadata and text.'],
  'archive:submit': ['Submit captures', 'Queue URLs and check the status of those jobs.'],
  'archive:annotate': ['Edit notes and tags', 'Set or clear notes and change tags on a capture.'],
};

export function createTokenAdmin(db: Database, archiveOrigin: URL, endpoint: URL, checkBasic: (req: Request) => boolean) {
  const csrf = randomBytes(32).toString('base64url');
  const csrfBytes = Buffer.from(csrf);
  return async function handleTokenAdmin(req: Request, path: string): Promise<Response> {
    if (!matchesHost(req, archiveOrigin)) return response('Host is not allowed', 403);
    if (!checkBasic(req)) return response('Administrator credentials required', 401, {
      'WWW-Authenticate': 'Basic realm="Packrat access tokens", charset="UTF-8"',
    });
    if (path === TOKEN_SETTINGS && req.method === 'GET') return page();
    if (req.method !== 'POST') return response('Method not allowed', 405, { Allow: path === TOKEN_SETTINGS ? 'GET, POST' : 'POST' });
    if (req.headers.get('origin') !== archiveOrigin.origin || req.headers.get('sec-fetch-site') === 'cross-site') {
      return response('Cross-origin mutation rejected', 403);
    }
    if (req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      return response('Expected a URL-encoded form', 415);
    }
    let form: URLSearchParams;
    try { form = new URLSearchParams(await readBoundedText(req, 4096)); }
    catch (error) {
      return response(error instanceof BodyError ? error.message : 'Invalid form', error instanceof BodyError ? error.status : 400);
    }
    const received = Buffer.from(form.get('csrf') ?? '');
    if (form.getAll('csrf').length !== 1 || received.length !== csrfBytes.length || !timingSafeEqual(received, csrfBytes)) {
      return response('Invalid form token. Reload Access tokens and try again.', 403);
    }
    const revoke = path.match(revokePath);
    if (revoke) {
      revokeToken(db, revoke[1]);
      return new Response(null, { status: 303, headers: { ...secureHeaders(), Location: TOKEN_SETTINGS } });
    }
    const label = (form.get('label') ?? '').trim();
    const expiresOn = form.get('expiresOn') ?? '';
    const chosen = form.getAll('scope');
    const scopes = MCP_SCOPES.filter(scope => chosen.includes(scope));
    const now = Date.now();
    const expiresAt = expiresOn ? expiryAfterDate(expiresOn) : null;
    if (!label || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) {
      return page({ error: 'Enter a label between 1 and 80 characters.' }, 400);
    }
    if (!scopes.length || chosen.length !== scopes.length) return page({ error: 'Select at least one valid permission.' }, 400);
    if (expiresOn && (expiresAt === null || expiresAt <= now)) return page({ error: 'Select today or a future expiry date (UTC).' }, 400);
    const { secret } = createToken(db, label, scopes, expiresAt, now);
    return page({ secret }, 201);
  };

  function page({ secret, error }: { secret?: string; error?: string } = {}, status = 200) {
    const nonce = randomBytes(18).toString('base64');
    const now = Date.now();
    const tokens = listTokens(db);
    const activeCount = tokens.filter(token => token.revoked_at === null && (token.expires_at === null || token.expires_at > now)).length;
    const options = MCP_SCOPES.map(scope => {
      const [label, help] = scopeLabels[scope];
      return `<label class="permission"><input type="checkbox" name="scope" value="${scope}"${scope === 'archive:read' ? ' checked' : ''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    }).join('');
    const rows = tokens.map(token => {
      const state = token.revoked_at !== null ? 'Revoked' : token.expires_at !== null && token.expires_at <= now ? 'Expired' : 'Active';
      const scopes = decodeScopes(token.scope_mask).map(scope => `<span class="scope">${scopeLabels[scope][0]}</span>`).join('');
      const expiry = token.expires_at === null ? 'No expiry' : `Expires ${day(token.expires_at - 1)}`;
      return `<li class="token"><div class="token-info"><div class="token-title"><strong>${escapeHtml(token.label)}</strong><span class="state ${state === 'Active' ? 'active' : ''}">${state}</span></div><p>Created ${day(token.created_at)} <span aria-hidden="true">·</span> ${expiry}</p><div class="scopes">${scopes}</div></div>${state === 'Active' ? `<form data-revoke data-label="${escapeHtml(token.label)}" method="post" action="${TOKEN_SETTINGS}/${token.id}/revoke"><input type="hidden" name="csrf" value="${csrf}"><button type="submit" class="revoke">Revoke</button></form>` : ''}</li>`;
    }).join('');
    return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Access tokens · Packrat</title><style nonce="${nonce}">${styles}</style></head>
<body><header><div class="header"><div class="brand"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 8h16v12H4zM3 4h18v4H3zM9 12h6"/></svg> Packrat</div><span class="admin">Administration</span></div></header>
<main><div class="intro"><p class="eyebrow">MCP SETTINGS</p><h1>Access tokens</h1><p>Give MCP clients scoped access to your archive. Tokens are separate from your Packrat login.</p></div>
<div class="endpoint"><div><strong>MCP endpoint</strong><small>Send the token in the <code>Authorization: Bearer</code> header.</small></div><code class="url">${escapeHtml(endpoint.href)}</code></div>
${secret ? `<section class="reveal" aria-label="New token" role="status"><h2>Copy your new token</h2><p>Save it now. Packrat won’t show it again.</p><div class="copy"><input id="new-token" aria-label="New token" readonly value="${escapeHtml(secret)}" autocomplete="off" spellcheck="false"><button id="copy-token" type="button">Copy token</button></div><span id="copy-status" aria-live="polite"></span></section>` : ''}
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<div class="cards"><section class="card"><h2>Create a token</h2><p class="muted">Grant only the permissions the client needs.</p><form method="post" action="${TOKEN_SETTINGS}" autocomplete="off"><input type="hidden" name="csrf" value="${csrf}"><label class="field">Label<input type="text" name="label" placeholder="e.g. Desktop client" maxlength="80" required></label><label class="field">Expires on <span>(optional, UTC)</span><input type="date" name="expiresOn" min="${day(now)}"></label><fieldset><legend>Permissions</legend>${options}</fieldset><button type="submit">Create token</button></form></section>
<section class="card list"><div class="list-heading"><h2>Issued tokens</h2><span class="count">${activeCount} active</span></div><p class="muted">Revocation takes effect on the next client request.</p>${rows ? `<ul>${rows}</ul>` : '<div class="empty">No tokens yet. Create one to connect a client.</div>'}</section></div></main>
<script nonce="${nonce}">
  document.querySelectorAll('form[data-revoke]').forEach(form => form.addEventListener('submit', event => {
    if (!confirm('Revoke “' + form.dataset.label + '”? Its clients will lose access.')) event.preventDefault();
  }));
  document.getElementById('copy-token')?.addEventListener('click', async () => {
    const input = document.getElementById('new-token');
    const status = document.getElementById('copy-status');
    try { await navigator.clipboard.writeText(input.value); status.textContent = 'Copied.'; }
    catch { input.focus(); input.select(); status.textContent = 'Select and copy the token.'; }
  });
</script></body></html>`, { status, headers: { ...secureHeaders(nonce), 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

function expiryAfterDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const midnight = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(midnight) && day(midnight) === value ? midnight + 86_400_000 : null;
}

function day(time: number) { return new Date(time).toISOString().slice(0, 10); }
function escapeHtml(text: string) {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, character => entities[character]);
}
function secureHeaders(nonce?: string) {
  return {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${nonce ? `; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'` : ''}`,
    // A no-referrer policy sends a null Origin for browser form POSTs.
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  };
}
function response(text: string, status: number, headers?: Record<string, string>) {
  return new Response(text, { status, headers: { ...secureHeaders(), ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
}

const styles = `
:root { color-scheme: light; font-family: system-ui, sans-serif; color: #172625; background: #f5f7f6; }
* { box-sizing: border-box; } body { margin: 0; } header { background: white; border-bottom: 1px solid #dfe6e2; }
.header, main { width: min(1056px, calc(100% - 40px)); margin-inline: auto; } .header { height: 62px; display: flex; align-items: center; gap: 16px; }
.brand { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 750; } .brand svg { color: #256c5a; }
.admin { border-left: 1px solid #dfe6e2; padding-left: 16px; font-size: 13px; color: #50635c; }
main { padding-block: 42px 64px; } .intro { margin-bottom: 24px; } .eyebrow { color: #256c5a; font-size: 11px; font-weight: 800; letter-spacing: .15em; }
h1 { margin: 8px 0; font-size: clamp(32px, 5vw, 46px); letter-spacing: -.05em; line-height: 1.05; } h2 { font-size: 19px; margin: 0; letter-spacing: -.025em; }
p { margin: 7px 0; line-height: 1.5; } .intro > p:last-child, .muted, small { color: #50635c; } p, input, button { font-size: 14px; }
.endpoint { background: #e9f2ee; border: 1px solid #d3e6dc; border-radius: 12px; padding: 15px 19px; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
.endpoint strong, small { display: block; } small { font-size: 12px; margin-top: 4px; line-height: 1.4; } .url { background: #fff; border: 1px solid #d3e6dc; padding: 8px 10px; border-radius: 7px; overflow-wrap: anywhere; min-width: 0; }
.cards { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); align-items: start; gap: 20px; }
.card, .reveal { background: #fff; border: 1px solid #dfe6e2; border-radius: 14px; padding: 22px; } .reveal { background: #eaf5ee; border-color: #b6d7c3; margin-bottom: 20px; }
.field { display: block; font-size: 13px; font-weight: 680; margin-top: 16px; } .field span { color: #50635c; font-weight: 400; }
.field input, .copy input { min-width: 0; width: 100%; margin-top: 6px; border: 1px solid #bfcfc7; border-radius: 7px; padding: 9px 10px; background: #fcfdfc; color: inherit; }
fieldset { border: 0; padding: 0; margin: 19px 0 16px; } legend { padding: 0; font-size: 13px; font-weight: 720; margin-bottom: 6px; }
.permission { display: flex; gap: 9px; align-items: flex-start; padding: 8px 0; font-size: 13px; cursor: pointer; } .permission input { accent-color: #1d6450; margin: 3px 0 0; }
button { color: white; background: #1d6450; border: 1px solid transparent; border-radius: 7px; padding: 9px 13px; font-weight: 690; cursor: pointer; white-space: nowrap; }
button:hover { background: #154d3e; } :focus-visible { outline: 2px solid #1d6450; outline-offset: 3px; }
.list-heading, .token-title, .copy { display: flex; align-items: center; gap: 8px; } .list-heading { justify-content: space-between; }
.list ul { padding: 0; margin: 14px 0 0; list-style: none; } .token { border-top: 1px solid #e3ebe6; padding: 14px 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.token:last-child { padding-bottom: 0; } .token-info { min-width: 0; overflow-wrap: anywhere; } .token-title { flex-wrap: wrap; } .token-info p { font-size: 12px; color: #50635c; }
.count, .state, .scope { border-radius: 20px; padding: 4px 8px; font-size: 11px; color: #40554d; background: #edf2ef; font-weight: 660; }
.state.active { color: #225d49; background: #e4f2e9; } .scopes { display: flex; flex-wrap: wrap; gap: 4px; } .scope { font-weight: 500; }
.revoke { background: #fff; border-color: #e5c4c0; color: #8c362e; font-size: 12px; } .revoke:hover { background: #fff2f0; }
.empty { border: 1px dashed #cbd9d1; padding: 24px 12px; margin-top: 16px; border-radius: 9px; color: #50635c; text-align: center; font-size: 13px; }
.copy input { margin-top: 0; font-family: ui-monospace, monospace; } #copy-status { display: block; margin-top: 4px; font-size: 12px; }
.error { padding: 12px; color: #8c362e; background: #fff2f0; border-radius: 8px; margin-bottom: 16px; }
@media (max-width: 720px) { .cards { grid-template-columns: 1fr; } .endpoint { align-items: flex-start; flex-direction: column; } main { padding-top: 26px; } }
`;
