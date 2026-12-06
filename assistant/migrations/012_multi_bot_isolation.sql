CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  color_key TEXT NOT NULL DEFAULT 'terracotta',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- IDs name disk directories, including on case-insensitive filesystems.
CREATE UNIQUE INDEX idx_bots_disk_id ON bots(id COLLATE NOCASE);
INSERT INTO bots (id, name, bio, color_key, is_default, created_at, updated_at)
VALUES ('primary', '汐', '诚实、克制、长期陪伴的个人助理', 'terracotta', 1, datetime('now'), datetime('now'));

ALTER TABLE sessions ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
DROP INDEX IF EXISTS idx_one_primary_bot;
CREATE UNIQUE INDEX idx_one_primary_bot_per_bot ON sessions(bot_id, is_primary) WHERE kind = 'bot' AND is_primary = 1;
CREATE INDEX idx_sessions_bot_kind ON sessions(bot_id, kind, updated_at DESC);

ALTER TABLE memories ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_memories_bot_status ON memories(bot_id, status, updated_at DESC);

ALTER TABLE corrections ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_corrections_bot ON corrections(bot_id, created_at DESC);

ALTER TABLE open_loops ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_open_loops_bot_status ON open_loops(bot_id, status, updated_at DESC);

ALTER TABLE spaces ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_spaces_bot_updated ON spaces(bot_id, updated_at DESC);

ALTER TABLE moments ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_moments_bot_created ON moments(bot_id, created_at DESC);

CREATE TABLE identity_revisions_v012 (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id),
  doc_key TEXT NOT NULL CHECK (doc_key IN ('SOUL.md', 'STYLE.md', 'USER.md', 'AGENTS.md')),
  version INTEGER NOT NULL,
  snapshot_filename TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  parent_hash TEXT,
  diff_text TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('system_seed', 'user_editor', 'user_ui', 'agent_auto', 'agent_proposal', 'rollback')),
  rationale TEXT,
  trigger_refs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'pending_approval', 'rejected')),
  approval_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE(bot_id, doc_key, version)
);
INSERT INTO identity_revisions_v012
  (id, doc_key, version, snapshot_filename, content_hash, parent_hash, diff_text, actor, rationale,
   trigger_refs_json, status, approval_id, created_at, resolved_at)
SELECT id, doc_key, version, snapshot_filename, content_hash, parent_hash, diff_text, actor, rationale,
       trigger_refs_json, status, approval_id, created_at, resolved_at
FROM identity_revisions;
DROP TABLE identity_revisions;
ALTER TABLE identity_revisions_v012 RENAME TO identity_revisions;
CREATE INDEX idx_identity_bot_doc_status ON identity_revisions(bot_id, doc_key, status, version DESC);

CREATE TEMP TABLE migration012_skills AS SELECT * FROM skills_index;
CREATE TEMP TABLE migration012_terms AS SELECT * FROM skills_terms;
DROP TABLE skills_terms;
DROP TABLE skills_index;
CREATE TABLE skills_index (
 bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id),
 slug TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'method' CHECK (kind IN ('method','script','hybrid')),
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','dormant','archived')),
 entry_script TEXT, content_hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 used_count INTEGER NOT NULL DEFAULT 0, helpful_count INTEGER NOT NULL DEFAULT 0, unhelpful_count INTEGER NOT NULL DEFAULT 0,
 last_used_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY (bot_id, slug)
);
INSERT INTO skills_index
  (slug, title, description, kind, status, entry_script, content_hash, version, used_count,
   helpful_count, unhelpful_count, last_used_at, created_at, updated_at)
SELECT slug, title, description, kind, status, entry_script, content_hash, version, used_count,
       helpful_count, unhelpful_count, last_used_at, created_at, updated_at
FROM migration012_skills;

CREATE TABLE skills_terms (
  bot_id TEXT NOT NULL DEFAULT 'primary',
  slug TEXT NOT NULL,
  term TEXT NOT NULL,
  PRIMARY KEY (bot_id, slug, term),
  FOREIGN KEY (bot_id, slug) REFERENCES skills_index(bot_id, slug) ON DELETE CASCADE
);
INSERT INTO skills_terms (slug, term) SELECT slug, term FROM migration012_terms;
CREATE INDEX idx_skills_terms_bot_term ON skills_terms(bot_id, term, slug);
DROP TABLE migration012_terms;
DROP TABLE migration012_skills;

ALTER TABLE wake_events ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
DROP INDEX idx_wake_dedupe_active;
CREATE UNIQUE INDEX idx_wake_dedupe_active ON wake_events(bot_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'leased');
CREATE INDEX idx_wake_bot_due ON wake_events(bot_id, status, due_at);

ALTER TABLE wake_traces ADD COLUMN bot_id TEXT NOT NULL DEFAULT 'primary' REFERENCES bots(id);
CREATE INDEX idx_wake_traces_bot_created ON wake_traces(bot_id, created_at DESC);
