-- Minimal 6-table runtime schema (Personal Agent Golden Core)
PRAGMA foreign_keys = ON;

-- 1. Sessions (primary Companion chat, Side Chats, and Work Sessions + inline compaction checkpoint)
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('bot', 'work')),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  channel TEXT NOT NULL DEFAULT 'native',
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  revision INTEGER NOT NULL DEFAULT 1,
  task_spec_json TEXT,
  locked_slot TEXT,
  locked_provider TEXT,
  locked_model TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  tool_clear_cutoff_message_id TEXT,
  last_model_call_at TEXT,
  compaction_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_kind_updated ON sessions(kind, updated_at DESC);

-- 2. Messages (ordered conversation transcript with streaming lifecycle & toolTrace metadata)
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'committed' CHECK (status IN ('streaming', 'committed', 'interrupted', 'error')),
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_session_created ON messages(session_id, created_at ASC);

-- 3. Side Chats (anchored exploratory branches with distillation back to parent chat)
CREATE TABLE IF NOT EXISTS side_chats (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  anchor_message_id TEXT,
  topic TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'distilled', 'archived')),
  distilled_summary TEXT,
  distilled_refs_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_side_chats_parent ON side_chats(parent_session_id, created_at DESC);

-- 4. Approvals & Tool Executions (unified side-effect state machine + Inbox approvals)
CREATE TABLE IF NOT EXISTS approvals_executions (
  id TEXT PRIMARY KEY,
  record_kind TEXT NOT NULL CHECK (record_kind IN ('execution', 'approval')),
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT,
  linked_execution_id TEXT,
  tool_name TEXT,
  kind TEXT,
  title TEXT,
  summary TEXT,
  args_json TEXT NOT NULL DEFAULT '{}',
  args_hash TEXT,
  idempotency_key TEXT,
  permission_mode TEXT,
  status TEXT NOT NULL,
  side_effect INTEGER NOT NULL DEFAULT 0,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  result_json TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  binding_hash TEXT,
  decision_note TEXT,
  error_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_approvals_exec_kind_status ON approvals_executions(record_kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_approvals_exec_session ON approvals_executions(session_id, created_at DESC);

-- 5. Budget Ledger (atomic daily & research pool spend reservation and settlement)
CREATE TABLE IF NOT EXISTS budget_ledger (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released', 'stale_recovered')),
  pool TEXT NOT NULL DEFAULT 'foreground' CHECK (pool IN ('foreground', 'background_research')),
  role_slot TEXT NOT NULL DEFAULT 'companion' CHECK (role_slot IN ('companion', 'worker', 'utility')),
  reserved_usd REAL NOT NULL DEFAULT 0,
  actual_usd REAL NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_budget_ledger_created_status ON budget_ledger(created_at, status);

-- 6. Turn Traces (lightweight per-call token, cache, latency, and provenance record)
CREATE TABLE IF NOT EXISTS turn_traces (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  message_id TEXT,
  role_slot TEXT NOT NULL DEFAULT 'companion',
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  identity_hashes_json TEXT NOT NULL DEFAULT '{}',
  recalled_memory_ids_json TEXT NOT NULL DEFAULT '[]',
  query_preview TEXT,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  outcome_signal TEXT NOT NULL DEFAULT 'normal',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_turn_traces_created ON turn_traces(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turn_traces_session ON turn_traces(session_id, created_at DESC);
