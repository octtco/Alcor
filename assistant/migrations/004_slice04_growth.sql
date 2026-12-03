-- Slice 04 Incremental Migration: Bidirectional growth (memories + FTS5, task_lessons, corrections, open_loops, capability_gaps)

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'preference', 'hypothesis', 'principle', 'task_lesson')),
  content TEXT NOT NULL,
  scope TEXT,
  counter_examples_json TEXT NOT NULL DEFAULT '[]',
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  confirmation TEXT NOT NULL DEFAULT 'inferred' CHECK (confirmation IN ('inferred', 'confirmed')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'rejected')),
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  helpful_count INTEGER NOT NULL DEFAULT 0,
  unhelpful_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_confirmed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_memories_kind_status ON memories(kind, status, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  memory_id UNINDEXED,
  content,
  scope,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS corrections (
  id TEXT PRIMARY KEY,
  memory_id TEXT,
  rejected_claim TEXT NOT NULL,
  corrected_truth TEXT,
  keywords TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS open_loops (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  source_ref TEXT,
  confirmation TEXT NOT NULL DEFAULT 'inferred' CHECK (confirmation IN ('inferred', 'confirmed')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  due_at TEXT,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_open_loops_status ON open_loops(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS capability_gaps (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  summary TEXT NOT NULL,
  root_cause TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  created_at TEXT NOT NULL
);
