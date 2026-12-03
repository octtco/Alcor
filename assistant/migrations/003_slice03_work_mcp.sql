-- Slice 03 Incremental Migration: Work Session artifacts, control events & two-tier MCP Server registry

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('markdown', 'text', 'json', 'file_ref')),
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_session ON artifacts(session_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS work_control_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('update', 'pause', 'cancel', 'resume')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  applied_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_work_ctrl_session ON work_control_events(session_id, id DESC);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  command TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  env_keys_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  trust_level TEXT NOT NULL DEFAULT 'untrusted_third_party'
    CHECK (trust_level IN ('audited_local', 'untrusted_third_party')),
  host_permissions_note TEXT NOT NULL DEFAULT '本地子进程将继承当前 macOS 用户的宿主机权限，请确认来源可信后再启用。',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
