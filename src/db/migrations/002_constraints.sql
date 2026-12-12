-- Migration 002: tighten constraints and repair indexes

CREATE INDEX IF NOT EXISTS idx_jobs_claim
  ON jobs(status, kind, queued_at)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS idx_capture_tags_tag_id ON capture_tags(tag_id);

-- Rebuild explicitly: the FTS domain column comes from urls, not from its
-- external content table (captures), so the built-in rebuild cannot read it.
INSERT INTO captures_fts(captures_fts) VALUES('delete-all');
INSERT INTO captures_fts(rowid, title, site_name, author, source_url, domain, extracted_text)
SELECT c.id, c.title, c.site_name, c.author, c.source_url, u.domain, c.extracted_text
FROM captures c JOIN urls u ON u.id = c.url_id;

INSERT INTO schema_migrations(version, name) VALUES(2, '002_constraints');
