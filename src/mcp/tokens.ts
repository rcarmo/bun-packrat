import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { MCP_SCOPES, type Principal, type Scope } from './http.js';

export interface TokenSummary {
  id: string;
  label: string;
  scope_mask: number;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
}

export function listTokens(db: Database): TokenSummary[] {
  return db.query<TokenSummary, []>(`
    SELECT id, label, scope_mask, created_at, expires_at, revoked_at
    FROM mcp_tokens ORDER BY created_at DESC, id
  `).all();
}

export function decodeScopes(mask: number): Scope[] {
  return MCP_SCOPES.filter((_, index) => mask & (1 << index));
}

export function createToken(db: Database, label: string, scopes: Scope[], expiresAt: number | null, now = Date.now()) {
  const id = randomUUID();
  const secret = `packrat_${randomBytes(32).toString('base64url')}`;
  const mask = MCP_SCOPES.reduce((bits, scope, index) => scopes.includes(scope) ? bits | (1 << index) : bits, 0);
  db.run(`INSERT INTO mcp_tokens(id, label, digest, scope_mask, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?)`, [id, label, digest(secret), mask, now, expiresAt]);
  return { id, secret };
}

export function revokeToken(db: Database, id: string, now = Date.now()): boolean {
  return db.run(`UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [now, id]).changes === 1;
}

export function authenticateBearer(db: Database, header: string | null, now = Date.now()): Principal | null {
  if (!header || header.slice(0, 7).toLowerCase() !== 'bearer ') return null;
  const secret = header.slice(7);
  if (!/^packrat_[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  const row = db.query<{ id: string; scope_mask: number }, [string, number]>(`
    SELECT id, scope_mask FROM mcp_tokens
    WHERE digest = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
  `).get(digest(secret), now);
  return row ? { id: row.id, scopes: decodeScopes(row.scope_mask) } : null;
}

function digest(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}
