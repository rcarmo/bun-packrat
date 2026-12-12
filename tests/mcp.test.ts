import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { findChromiumExecutable } from '../src/capture/pipeline.js';
import { attachSourcePdf, getOrCreateUrl, insertCapture, openDatabase, runMigrations, savePdfExtraction } from '../src/db/index.js';
import { createMcpHandler, MCP_VERSION, ToolError, type Principal } from '../src/mcp/http.js';
import { archiveTools } from '../src/mcp/tools.js';
import { authenticateBearer, createToken, type TokenSummary } from '../src/mcp/tokens.js';

const adminPath = '/settings/access-tokens';
const basic = 'Basic ' + Buffer.from('packrat:fixture-password').toString('base64');
const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MCP_VERSION };
const permitAll = ['archive:read', 'archive:submit', 'archive:annotate'] as const;
const pendingServers: ReturnType<typeof Bun.spawn>[] = [];
let root: string;
let dbPath: string;
let base: string;
let pageId: number;
let pdfId: number;
let emptyId: number;
let missingTextId: number;
let readToken: string;
let expiredToken: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'packrat-mcp-'));
  dbPath = join(root, 'archive.db');
  const db = openDatabase(dbPath);
  runMigrations(db);
  pageId = storedCapture(db, 'Text fixture', 'Juniper ' + '🌱'.repeat(12_000));
  pdfId = fixturePdf(db, 'PDF fixture', 'succeeded');
  emptyId = fixturePdf(db, 'Scanned fixture', 'image_only');
  missingTextId = fixturePdf(db, 'Encrypted fixture', 'encrypted');
  readToken = createToken(db, 'Read token', ['archive:read'], null).secret;
  expiredToken = createToken(db, 'Expired token', ['archive:read'], Date.now() - 1).secret;
  db.close();
  base = await startServer(dbPath, { PACKRAT_MCP_ENABLED: '1' });
}, 10_000);

afterAll(async () => {
  for (const server of pendingServers) { server.kill(); await server.exited; }
  if (root) rmSync(root, { force: true, recursive: true });
});

async function startServer(path: string, extra: Record<string, string>) {
  const port = 35_000 + Math.floor(Math.random() * 10_000);
  const url = `http://127.0.0.1:${port}`;
  const binary = process.env.PACKRAT_TEST_BINARY;
  const command = binary ? [resolve(binary)] : [process.execPath, '--no-orphans', 'run', 'src/server.ts'];
  const server = Bun.spawn(command, {
    cwd: binary ? root : join(import.meta.dir, '..'), env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), PACKRAT_DB: path, PACKRAT_BASE_URL: url,
      PACKRAT_AUTH_DISABLED: '1', PACKRAT_AUTH_PASSWORD: 'fixture-password', PACKRAT_AUTH_USER: 'packrat',
      PACKRAT_MCP_HOST: '', PACKRAT_MCP_PORT: '', PACKRAT_MCP_BASE_URL: '', ...extra,
    }, stdin: 'ignore', stdout: 'ignore', stderr: 'inherit',
  });
  pendingServers.push(server);
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error('MCP test server exited');
    try { if ((await fetch(`${url}/api/status`, { headers: { authorization: basic } })).ok) return url; } catch {}
    await Bun.sleep(25);
  }
  throw new Error('MCP test server did not start');
}

function storedCapture(db: Database, title: string, extracted_text: string | null, mode: 'article' | 'pdf' = 'article') {
  const url = `https://example.com/${encodeURIComponent(title)}`;
  return insertCapture(db, {
    url_id: getOrCreateUrl(db, url, url).id, source_url: url, final_url: url, html: null, compression: 'none',
    content_hash: null, html_size: null, title, author: null, site_name: null, published_at: null,
    excerpt: null, lang: 'en', extracted_text, mode, status: 'succeeded', capture_tool: 'test/mcp', warnings: null,
  });
}

function fixturePdf(db: Database, title: string, status: 'succeeded' | 'image_only' | 'encrypted') {
  const id = storedCapture(db, title, null, 'pdf');
  attachSourcePdf(db, { captureId: id, bytes: Buffer.from(`%PDF-1.4 fixture ${title}`), sourceKind: 'direct' });
  const text = status === 'succeeded' ? 'Pinecone PDF text' : '';
  savePdfExtraction(db, id, {
    status, pageCount: 1, text, textBytes: text.length, textTruncated: false, warnings: [], error: null, extractor: 'test',
  });
  return id;
}

function rpc(method: string, params = {}, token = readToken, additions: Record<string, string> = {}) {
  return fetch(`${base}/mcp`, {
    method: 'POST', headers: { ...headers, authorization: `Bearer ${token}`, ...additions },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

async function tool(name: string, args: Record<string, unknown>, token = readToken) {
  const res = await rpc('tools/call', { name, arguments: args }, token);
  expect(res.status).toBe(200);
  const { result } = await res.json() as { result: { content: { text: string }[]; isError?: boolean } };
  return { data: JSON.parse(result.content[0].text), isError: result.isError ?? false };
}

async function getAdmin(url = base) {
  const res = await fetch(url + adminPath, { headers: { authorization: basic } });
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const html = await res.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1];
  if (!csrf) throw new Error('Admin form token not found');
  return { csrf, html };
}

function adminPost(path: string, form: URLSearchParams, origin = base, url = base) {
  return fetch(url + path, { method: 'POST', headers: { authorization: basic, origin }, body: form, redirect: 'manual' });
}

async function issue(label: string, scopes: readonly string[], url = base) {
  const { csrf } = await getAdmin(url);
  const form = new URLSearchParams({ label, csrf });
  for (const scope of scopes) form.append('scope', scope);
  const res = await adminPost(adminPath, form, url, url);
  expect(res.status).toBe(201);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const html = await res.text();
  const secret = html.match(/id="new-token"[^>]+value="(packrat_[A-Za-z0-9_-]+)"/)?.[1];
  const revoke = html.match(/action="(\/settings\/access-tokens\/[0-9a-f-]+\/revoke)"/)?.[1];
  if (!secret || !revoke) throw new Error('New token response is incomplete');
  return { secret, revoke, csrf, html };
}

describe('MCP transport and admin isolation', () => {
  test('negotiates the pinned version, acknowledges notifications and discovers eight tools', async () => {
    const response = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
    expect(response.status).toBe(200);
    expect(response.headers.has('mcp-session-id')).toBe(false);
    expect(await response.json()).toMatchObject({ result: { protocolVersion: MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'bun-packrat' } } });
    const notice = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${readToken}` }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' });
    expect(notice.status).toBe(202);
    expect(await notice.text()).toBe('');
    const list = await rpc('tools/list');
    const { result } = await list.json() as { result: { tools: { name: string }[] } };
    expect(result.tools.map(t => t.name).sort()).toEqual([
      'add_capture_tag', 'get_capture', 'get_capture_job', 'read_capture_text', 'remove_capture_tag', 'search_captures', 'set_capture_note', 'submit_capture',
    ]);
  });

  test('rejects invalid HTTP and JSON-RPC requests before doing work', async () => {
    expect((await rpc('ping', {}, readToken, { origin: 'https://other.example' })).status).toBe(403);
    expect((await rpc('ping', {}, readToken, { host: 'different.example' })).status).toBe(403);
    expect((await rpc('ping', {}, readToken, { 'mcp-protocol-version': 'bad' })).status).toBe(400);
    expect((await rpc('ping', {}, readToken, { 'mcp-session-id': 'not-supported' })).status).toBe(400);
    expect((await rpc('ping', {}, readToken, { accept: 'application/json;q=0, */*;q=1' })).status).toBe(406);
    expect((await rpc('ping', {}, readToken, { 'content-type': 'text/plain' })).status).toBe(415);
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(`${base}/mcp`, { method, headers: { authorization: `Bearer ${readToken}` } });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
    const post = (body: string) => fetch(`${base}/mcp`, { method: 'POST', body, headers: { ...headers, authorization: `Bearer ${readToken}` } });
    const malformed = await post('{');
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
    expect(await (await post('[]')).json()).toMatchObject({ error: { code: -32600 } });
    expect((await post(' '.repeat(65_537))).status).toBe(413);
    expect(await (await rpc('not/a/method')).json()).toMatchObject({ error: { code: -32601 } });
    expect((await tool('get_capture', { captureId: '5' })).data.code).toBe('invalid_argument');
    expect((await tool('get_capture', { captureId: pageId, extra: true })).data.code).toBe('invalid_argument');
  });

  test('bounds a streamed body with no Content-Length', async () => {
    const handler = createMcpHandler({ baseUrl: new URL(base), authenticate: () => ({ id: 'test', scopes: [] }), tools: [] });
    const chunk = new Uint8Array(33_000).fill(32);
    const response = await handler(new Request(`${base}/mcp`, {
      method: 'POST', headers: { ...headers, host: new URL(base).host },
      body: new ReadableStream({ start(controller) { controller.enqueue(chunk); controller.enqueue(chunk); controller.close(); } }),
    }));
    expect(response.status).toBe(413);
  });

  test('protects the separate token page even when the archive is public', async () => {
    const archive = await fetch(base);
    expect(archive.status).toBe(200);
    expect(await archive.text()).not.toContain(adminPath);
    expect(await (await fetch(`${base}/bookmarklet.js`)).text()).not.toContain(adminPath);
    for (const authorization of ['', `Bearer ${readToken}`]) {
      const res = await fetch(base + adminPath, { headers: { authorization } });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('Basic');
    }
    for (const authorization of ['', basic, `Bearer ${expiredToken}`, `Bearer ${readToken}, Bearer bad`]) {
      const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization } });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('Bearer');
    }
    const { csrf, html } = await getAdmin();
    expect(html).not.toContain('Archive a URL');
    expect(html).not.toContain(readToken);
    const form = new URLSearchParams({ csrf, label: 'forged', scope: 'archive:read' });
    expect((await adminPost(adminPath, form, 'https://other.example')).status).toBe(403);
    form.set('csrf', 'bad');
    expect((await adminPost(adminPath, form)).status).toBe(403);
  });

  test('creates a scoped token once, stores only a digest, and revokes immediately', async () => {
    const issued = await issue('<test client>', permitAll);
    expect(issued.html).toContain('&lt;test client&gt;');
    expect(issued.html).not.toContain('<test client>');
    const { html } = await getAdmin();
    expect(html).not.toContain(issued.secret);
    expect((await rpc('ping', {}, issued.secret)).status).toBe(200);
    const db = openDatabase(dbPath);
    const record = db.query<TokenSummary & { digest: string }, [string]>('SELECT * FROM mcp_tokens WHERE label = ?').get('<test client>');
    expect(record?.digest).toBe(createHash('sha256').update(issued.secret).digest('hex'));
    expect(authenticateBearer(db, `Bearer ${issued.secret}`)?.scopes).toEqual([...permitAll]);
    db.close();
    const revoked = await adminPost(issued.revoke, new URLSearchParams({ csrf: issued.csrf }));
    expect(revoked.status).toBe(303);
    expect((await rpc('ping', {}, issued.secret)).status).toBe(401);
    expect((await getAdmin()).html).toContain('Revoked');
  });

  test('a browser can create, copy and revoke a token using the separate settings page', async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: findChromiumExecutable(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/workspace/bin/pw-browsers'),
    });
    try {
      const page = await browser.newPage({
        httpCredentials: { username: 'packrat', password: 'fixture-password' },
        viewport: { width: 400, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'],
      });
      await page.goto(base + adminPath);
      await page.getByLabel('Label').fill('Browser client test');
      const [created] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(adminPath)),
        page.getByRole('button', { name: 'Create token' }).click(),
      ]);
      expect(created.status()).toBe(201);
      const secret = await page.getByRole('textbox', { name: 'New token' }).inputValue();
      await page.getByRole('button', { name: 'Copy token' }).click();
      await page.getByText('Copied.', { exact: true }).waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
      await page.goto(base + adminPath);
      expect(await page.getByRole('textbox', { name: 'New token' }).count()).toBe(0);
      const row = page.locator('.token').filter({ hasText: 'Browser client test' });
      page.once('dialog', dialog => dialog.accept());
      await row.getByRole('button', { name: 'Revoke' }).click();
      await row.getByText('Revoked', { exact: true }).waitFor();
      expect((await rpc('ping', {}, secret)).status).toBe(401);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally { await browser.close(); }
  }, 15_000);

  test('isolates a dedicated MCP listener and uses separate archive and MCP origins', async () => {
    const port = 46_000 + Math.floor(Math.random() * 10_000);
    const dedicated = `http://127.0.0.1:${port}`;
    const publicOrigin = 'https://mcp.example.test';
    const archive = await startServer(join(root, 'dedicated.db'), {
      PACKRAT_MCP_ENABLED: '1', PACKRAT_MCP_HOST: '127.0.0.1', PACKRAT_MCP_PORT: String(port), PACKRAT_MCP_BASE_URL: publicOrigin,
    });
    const { html } = await getAdmin(archive);
    expect(html).toContain(`${publicOrigin}/mcp`);
    expect((await fetch(archive + '/mcp')).status).toBe(404);
    for (const path of ['/', '/api/captures', adminPath]) {
      expect((await fetch(dedicated + path, { headers: { authorization: basic } })).status).toBe(404);
    }
    const { secret, csrf, revoke } = await issue('Dedicated client', ['archive:read'], archive);
    const ping = (host: string, origin?: string) => fetch(dedicated + '/mcp', {
      method: 'POST', headers: { ...headers, host, authorization: `Bearer ${secret}`, ...(origin && { origin }) },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
    });
    expect((await ping(new URL(dedicated).host)).status).toBe(403);
    expect((await ping(new URL(publicOrigin).host, archive)).status).toBe(403);
    expect(await (await ping(new URL(publicOrigin).host, publicOrigin)).json()).toMatchObject({ result: {} });
    const form = new URLSearchParams({ csrf });
    expect((await adminPost(revoke, form, publicOrigin, archive)).status).toBe(403);
    expect((await adminPost(revoke, form, archive, archive)).status).toBe(303);
    expect((await ping(new URL(publicOrigin).host)).status).toBe(401);
  }, 10_000);

  test('opt-in is mandatory and a server with no admin password offers no token UI', async () => {
    const off = await startServer(join(root, 'off.db'), { PACKRAT_MCP_ENABLED: '0' });
    expect((await fetch(off + '/mcp')).status).toBe(404);
    expect((await fetch(off + adminPath)).status).toBe(404);
    const noPassword = await startServer(join(root, 'no-password.db'), { PACKRAT_MCP_ENABLED: '1', PACKRAT_AUTH_PASSWORD: '' });
    expect((await fetch(noPassword + adminPath)).status).toBe(404);
    const privateArchive = await startServer(join(root, 'private.db'), { PACKRAT_MCP_ENABLED: '1', PACKRAT_AUTH_DISABLED: '0' });
    expect((await fetch(privateArchive + '/api/captures', { headers: { authorization: `Bearer ${readToken}` } })).status).toBe(401);
  }, 10_000);
});

describe('MCP archive tools', () => {
  test('searches and paginates; reads bounded Unicode and distinguishes missing PDF text', async () => {
    expect((await tool('search_captures', { query: 'Juniper' })).data.captures.map((entry: { id: number }) => entry.id)).toEqual([pageId]);
    expect((await tool('search_captures', { limit: 1 })).data.nextOffset).toBe(1);
    const web = (await tool('read_capture_text', { captureId: pageId })).data;
    expect(web.truncated).toBe(true);
    expect(web.text.startsWith('Juniper ')).toBe(true);
    expect(web.text).not.toContain('\ufffd');
    expect(Buffer.byteLength(web.text)).toBeLessThanOrEqual(32 * 1024);
    expect((await tool('read_capture_text', { captureId: pdfId })).data.text).toBe('Pinecone PDF text');
    expect((await tool('read_capture_text', { captureId: emptyId })).data.text).toBe('');
    expect(await tool('read_capture_text', { captureId: missingTextId })).toMatchObject({ isError: true, data: { code: 'text_unavailable' } });
    expect((await tool('get_capture', { captureId: pdfId })).data.availableFormats).toContain('source-pdf-text');
  });

  test('decouples read, submit and annotate; tag changes update the existing archive UI', async () => {
    expect((await rpc('tools/call', { name: 'submit_capture', arguments: { url: 'https://example.com/' } })).status).toBe(403);
    expect((await rpc('tools/call', { name: 'set_capture_note', arguments: { captureId: pageId, note: 'blocked' } })).status).toBe(403);
    const submit = await issue('Submit only', ['archive:submit']);
    expect((await rpc('tools/call', { name: 'add_capture_tag', arguments: { captureId: pageId, tag: 'blocked' } }, submit.secret)).status).toBe(403);
    expect((await tool('submit_capture', { url: 'http://127.0.0.1/' }, submit.secret)).data.code).toBe('invalid_url');
    const annotate = await issue('Annotate only', ['archive:annotate']);
    expect((await rpc('tools/call', { name: 'get_capture', arguments: { captureId: pageId } }, annotate.secret)).status).toBe(403);
    await fetch(base);
    expect((await tool('set_capture_note', { captureId: pageId, note: ' N '.repeat(5000) }, annotate.secret)).data.note.length).toBe(10_000);
    expect((await tool('set_capture_note', { captureId: pageId, note: null }, annotate.secret)).data.note).toBeNull();
    expect((await tool('set_capture_note', { captureId: pageId }, annotate.secret)).data.code).toBe('invalid_argument');
    expect((await tool('add_capture_tag', { captureId: 99_999, tag: 'missing' }, annotate.secret)).data.code).toBe('not_found');
    for (let retry = 0; retry < 2; retry++) {
      expect((await tool('add_capture_tag', { captureId: pageId, tag: ' MCP   example ' }, annotate.secret)).data.tags).toEqual(['MCP example']);
    }
    expect(await (await fetch(base)).text()).toContain('MCP example');
    expect((await tool('search_captures', { tag: 'MCP example' })).data.captures).toHaveLength(1);
    for (let retry = 0; retry < 2; retry++) {
      expect((await tool('remove_capture_tag', { captureId: pageId, tag: 'MCP example' }, annotate.secret)).data.tags).toEqual([]);
    }
    expect((await tool('get_capture', { captureId: pageId })).data.tags).toEqual([]);
  });

  test('owns jobs per token, de-duplicates retries and caps both active and recent submissions', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const tools = new Map(archiveTools(db, () => {}).map(tool => [tool.name, tool]));
      const principals = ['', 'other'].map(label => {
        const { id } = createToken(db, label || 'first', ['archive:submit'], null);
        return { id, scopes: ['archive:submit'] } satisfies Principal;
      });
      const [first, other] = principals;
      const url = 'https://example.com/fixture';
      const submit = (principal: Principal, key: string, raw = url) => tools.get('submit_capture')!.run({ url: raw, idempotencyKey: key }, principal) as { jobId: number };
      const status = (principal: Principal, jobId: number) => tools.get('get_capture_job')!.run({ jobId }, principal);
      const { jobId } = submit(first, 'retry');
      expect(submit(first, 'retry').jobId).toBe(jobId);
      expect(() => submit(first, 'retry', `${url}?new=true`)).toThrow('different URL');
      expect(submit(other, 'retry').jobId).not.toBe(jobId);
      expect(status(first, jobId)).toEqual({ jobId, status: 'queued', captureId: null });
      expect(() => status(other, jobId)).toThrow('Capture job not found');
      for (let i = 0; i < 4; i++) submit(first, `active-${i}`);
      expect(() => submit(first, 'overflow')).toThrow('five pending');
      expect(submit(first, 'retry').jobId).toBe(jobId);
      db.run(`UPDATE jobs SET status = 'succeeded'`);
      for (let i = 0; i < 5; i++) submit(first, `window-${i}`);
      expect(() => submit(first, 'over-window')).toThrow('10 captures per minute');
      expect(submit(first, 'retry').jobId).toBe(jobId);
      expect(() => submit(first, 'x', 'file:///etc/hosts')).toThrow(ToolError);
    } finally { db.close(); }
  });
});
