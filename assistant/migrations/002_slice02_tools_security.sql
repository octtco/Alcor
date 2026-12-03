-- Slice 02 Incremental Migration: Tool executions, 4-tier permissions, Inbox approvals, Telegram dedup & signed Web links

CREATE TABLE IF NOT EXISTS tool_executions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  idempotency_key TEXT,
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('auto_allow', 'scoped', 'single_approval', 'deny')),
  status TEXT NOT NULL CHECK (status IN ('planned', 'awaiting_approval', 'approved', 'pending', 'completed', 'failed', 'unknown', 'rejected')),
  side_effect INTEGER NOT NULL DEFAULT 0 CHECK (side_effect IN (0, 1)),
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  result_json TEXT,
  error_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_exec_session ON tool_executions(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_exec_status ON tool_executions(status);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tool_approval', 'unknown_side_effect', 'confirmation')),
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_execution_id TEXT REFERENCES tool_executions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL,
  binding_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'resolved', 'expired')),
  decision_note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_approvals_status ON approval_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS permission_rules (
  tool_name TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('auto_allow', 'scoped', 'single_approval', 'deny')),
  scope_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_updates (
  update_id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  session_id TEXT,
  processed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_auth_tokens (
  token_hash TEXT PRIMARY KEY,
  session_id TEXT,
  scope TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
