-- Phase 1.5 Mac Client UX Alignment: Stable Object Identity, Links & Durable Right-Rail Preferences
PRAGMA foreign_keys = ON;

-- 1. Object Registry: stable object_id surviving workspace file renames/moves via inode_key + content_hash matching
CREATE TABLE IF NOT EXISTS object_registry (
  object_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'artifact', 'rule', 'wiki', 'note', 'candidate', 'memory', 'side_chat', 'work')),
  stable_key TEXT NOT NULL,
  current_path TEXT,
  inode_key TEXT,
  content_hash TEXT,
  title TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_object_registry_kind_key ON object_registry(kind, stable_key);
CREATE INDEX IF NOT EXISTS idx_object_registry_path ON object_registry(kind, current_path);
CREATE INDEX IF NOT EXISTS idx_object_registry_inode ON object_registry(inode_key);

-- 2. Object Links: lightweight directed relations between objects (e.g. artifact -> source file, rule -> wiki)
CREATE TABLE IF NOT EXISTS object_links (
  from_object_id TEXT NOT NULL REFERENCES object_registry(object_id) ON DELETE CASCADE,
  to_object_id TEXT NOT NULL REFERENCES object_registry(object_id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_object_id, to_object_id, relation)
);

-- 3. Durable Right-Rail User Preferences (pinned / hidden / visit order surviving restarts & file renames)
CREATE TABLE IF NOT EXISTS rail_user_prefs (
  object_id TEXT PRIMARY KEY REFERENCES object_registry(object_id) ON DELETE CASCADE,
  pinned INTEGER NOT NULL DEFAULT 0,
  pin_order INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  last_visited_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rail_user_prefs_pinned ON rail_user_prefs(pinned DESC, pin_order ASC, updated_at DESC);
