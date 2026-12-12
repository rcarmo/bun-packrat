-- Tokens are revocable capabilities, separate from the archive's Basic login.
CREATE TABLE mcp_tokens (
  id           TEXT    PRIMARY KEY NOT NULL,
  label        TEXT    NOT NULL,
  digest       TEXT    NOT NULL UNIQUE,
  scope_mask   INTEGER NOT NULL CHECK (scope_mask BETWEEN 1 AND 7),
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,
  revoked_at   INTEGER
);

CREATE TABLE mcp_token_jobs (
  job_id           INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  token_id         TEXT    NOT NULL REFERENCES mcp_tokens(id),
  request_url      TEXT    NOT NULL,
  idempotency_key  TEXT,
  created_at       INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_mcp_job_idempotency ON mcp_token_jobs(token_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_mcp_job_token_created ON mcp_token_jobs(token_id, created_at);

INSERT INTO schema_migrations(version, name) VALUES(8, '008_mcp_tokens');
