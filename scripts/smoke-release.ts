import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { getOrCreateUrl, insertCapture, openDatabase, runMigrations } from '../src/db/index.js';
import { MCP_VERSION } from '../src/mcp/http.js';

const title = 'Packrat release smoke fixture';
const settingsPath = '/settings/access-tokens';
const basic = 'Basic ' + Buffer.from('packrat:release-smoke').toString('base64');

function seed(path: string) {
  if (existsSync(path)) throw new Error('Refusing to seed an existing database');
  const db = openDatabase(path);
  try {
    runMigrations(db);
    const url = getOrCreateUrl(db, 'https://example.test/fixture', 'https://example.test/fixture');
    const html = Buffer.from(`<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Juniper archive release test.</p></main></body></html>`);
    insertCapture(db, {
      url_id: url.id, source_url: url.original, final_url: url.original, html, body_format: 'html',
      compression: 'none', content_hash: createHash('sha256').update(html).digest('hex'), html_size: html.length,
      title, author: null, site_name: null, published_at: null, excerpt: null, lang: 'en',
      extracted_text: 'Juniper archive release test.', mode: 'article', status: 'succeeded',
      capture_tool: 'release-smoke', warnings: null,
    });
  } finally { db.close(); }
}

async function verify(archiveBackend: string, mcpBackend: string, port: number, cert: string, key: string, pdfPath: string) {
  const archiveHost = `archive.packrat.test:${port}`;
  const mcpHost = `mcp.packrat.test:${port}`;
  const archiveOrigin = `https://${archiveHost}`;
  const mcpOrigin = `https://${mcpHost}`;
  const tls = { cert: readFileSync(cert), key: readFileSync(key) };
  // Loopback TLS proxy for testing separate virtual hosts. Backends are fixed
  // by the test invocation, and Host/Origin are forwarded without rewriting.
  const proxy = Bun.serve({
    hostname: '127.0.0.1', port, tls,
    async fetch(req) {
      const host = req.headers.get('host');
      const backend = host === archiveHost ? archiveBackend : host === mcpHost ? mcpBackend : null;
      if (!backend) return new Response('Unknown virtual host', { status: 404 });
      const { pathname, search } = new URL(req.url);
      const headers = new Headers(req.headers);
      headers.delete('connection');
      headers.set('accept-encoding', 'identity');
      try {
        return await fetch(`${backend}${pathname}${search}`, {
          method: req.method, headers, body: req.body, redirect: 'manual', proxy: '',
        });
      } catch { return new Response('Backend unavailable', { status: 502 }); }
    },
  });
  const send = (host: string, path: string, init?: RequestInit) => fetch(`https://127.0.0.1:${port}${path}`, {
    ...init, headers: { ...init?.headers, host }, tls: { ca: tls.cert }, redirect: 'manual', proxy: '',
  });
  const archive = (path: string) => send(archiveHost, path, { headers: { authorization: basic } });
  let secret: string | undefined;
  let csrf: string | undefined;
  let revoke: string | undefined;
  const admin = (path: string, form: URLSearchParams) => send(archiveHost, path, {
    method: 'POST', headers: { authorization: basic, origin: archiveOrigin }, body: form,
  });
  const rpc = (method: string, params = {}) => send(mcpHost, '/mcp', {
    method: 'POST', headers: {
      authorization: `Bearer ${secret}`, accept: 'application/json, text/event-stream',
      'content-type': 'application/json', 'mcp-protocol-version': MCP_VERSION, origin: mcpOrigin,
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await rpc('tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    const { result } = await res.json() as { result: { content: { text: string }[]; isError?: boolean } };
    assert.ok(!result.isError, name);
    return JSON.parse(result.content[0].text);
  };
  try {
    for (let attempt = 0; ; attempt++) {
      if ((await archive('/api/status')).ok) break;
      if (attempt === 99) throw new Error('Archive backend did not become ready through TLS');
      await Bun.sleep(200);
    }
    assert.equal((await send(archiveHost, '/')).status, 401);
    assert.ok((await (await archive('/')).text()).includes(title));
    assert.equal((await archive('/bookmarklet.js')).status, 200);
    assert.equal((await archive('/mcp')).status, 404);
    assert.equal((await send(mcpHost, settingsPath)).status, 404);
    const settings = await (await archive(settingsPath)).text();
    assert.ok(settings.includes(`${mcpOrigin}/mcp`));
    csrf = settings.match(/name="csrf" value="([^"]+)"/)?.[1];
    assert.ok(csrf);
    const form = new URLSearchParams({ label: 'TLS smoke test', csrf });
    for (const scope of ['archive:read', 'archive:annotate']) form.append('scope', scope);
    const issued = await admin(settingsPath, form);
    assert.equal(issued.status, 201);
    const html = await issued.text();
    secret = html.match(/id="new-token"[^>]+value="(packrat_[A-Za-z0-9_-]+)"/)?.[1];
    revoke = html.match(/action="(\/settings\/access-tokens\/[0-9a-f-]+\/revoke)"/)?.[1];
    assert.ok(secret && revoke);
    const initialized = await rpc('initialize', { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'release-smoke', version: '1' } });
    assert.equal(initialized.status, 200);
    assert.equal((await initialized.json() as { result: { protocolVersion: string } }).result.protocolVersion, MCP_VERSION);
    const search = await tool('search_captures', { query: 'Juniper' });
    const id = search.captures[0].id;
    assert.equal(search.captures[0].title, title);
    assert.equal((await tool('get_capture', { captureId: id })).title, title);
    assert.match((await tool('read_capture_text', { captureId: id })).text, /Juniper/);
    assert.equal((await tool('set_capture_note', { captureId: id, note: 'Verified over TLS' })).note, 'Verified over TLS');
    const pdf = await archive(`/api/captures/${id}/content/pdf`);
    assert.equal(pdf.status, 200, 'Chromium PDF export must succeed');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    await Bun.write(pdfPath, bytes);
    assert.equal((await admin(revoke, new URLSearchParams({ csrf }))).status, 303);
    revoke = undefined;
    assert.equal((await rpc('ping')).status, 401);
    console.log('TLS proxy: dedicated origins, Basic Auth, archive search, MCP, Chromium PDF export and revocation passed.');
  } finally {
    try { if (revoke && csrf) await admin(revoke, new URLSearchParams({ csrf })); }
    finally { await proxy.stop(true); }
  }
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'seed' && args.length === 1) seed(args[0]);
else if (mode === 'verify' && args.length === 6) {
  const [archive, mcp, port, cert, key, pdf] = args;
  await verify(archive, mcp, Number(port), cert, key, pdf);
} else throw new Error('Usage: smoke-release.ts seed DB | verify ARCHIVE_BACKEND MCP_BACKEND TLS_PORT CERT KEY PDF');
