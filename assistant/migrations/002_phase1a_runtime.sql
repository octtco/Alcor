-- Phase 1A V1.3 Runtime & Derived Index Schema (1C + 2A + 3A)
-- Keeps all 6 existing core tables backward-compatible, adds 3 runtime SoT tables
-- (work_attempts, delivery_feedback, learning_outbox) and 2 disposable rebuildable
-- derived index tables (cognitive_index, lexical_terms + cognitive_fts).
PRAGMA foreign_keys = ON;

-- 1. Sessions: independent task_revision fence, scope/parent links, anchored window & ordinal task snapshot
ALTER TABLE sessions ADD COLUMN task_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;
ALTER TABLE sessions ADD COLUMN project_id TEXT;
ALTER TABLE sessions ADD COLUMN task_kind TEXT;
ALTER TABLE sessions ADD COLUMN window_anchor_message_id TEXT;
ALTER TABLE sessions ADD COLUMN last_presented_task_list_json TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id, updated_at DESC);

-- 2. Approvals & Tool Executions: dual-state columns + operation/revision/attempt fences + expiry
ALTER TABLE approvals_executions ADD COLUMN operation_id TEXT;
ALTER TABLE approvals_executions ADD COLUMN task_id TEXT;
ALTER TABLE approvals_executions ADD COLUMN task_revision INTEGER;
ALTER TABLE approvals_executions ADD COLUMN attempt_id TEXT;
ALTER TABLE approvals_executions ADD COLUMN approval_state TEXT;
ALTER TABLE approvals_executions ADD COLUMN execution_state TEXT;
ALTER TABLE approvals_executions ADD COLUMN target_version TEXT;
ALTER TABLE approvals_executions ADD COLUMN expires_at TEXT;

-- Safe conservative backfill of existing rows (legacy bare pending execution -> unknown, never blind-resend)
UPDATE approvals_executions
SET approval_state = CASE status
  WHEN 'pending' THEN 'waiting'
  WHEN 'approved' THEN 'approved'
  WHEN 'resolved' THEN 'approved'
  WHEN 'rejected' THEN 'rejected'
  WHEN 'expired' THEN 'expired'
  ELSE 'waiting'
END
WHERE record_kind = 'approval' AND approval_state IS NULL;

UPDATE approvals_executions
SET
  approval_state = CASE status
    WHEN 'awaiting_approval' THEN 'waiting'
    WHEN 'approved' THEN 'approved'
    WHEN 'pending' THEN 'approved'
    WHEN 'rejected' THEN 'rejected'
    ELSE 'not_required'
  END,
  execution_state = CASE status
    WHEN 'planned' THEN 'not_started'
    WHEN 'awaiting_approval' THEN 'not_started'
    WHEN 'approved' THEN 'not_started'
    WHEN 'pending' THEN 'unknown'
    WHEN 'completed' THEN 'succeeded'
    WHEN 'failed' THEN 'failed'
    WHEN 'unknown' THEN 'unknown'
    WHEN 'rejected' THEN 'cancelled'
    ELSE 'unknown'
  END,
  status = CASE WHEN status = 'pending' THEN 'unknown' ELSE status END
WHERE record_kind = 'execution' AND execution_state IS NULL;

CREATE INDEX IF NOT EXISTS idx_approvals_exec_operation ON approvals_executions(operation_id);
CREATE INDEX IF NOT EXISTS idx_approvals_exec_task_rev ON approvals_executions(task_id, task_revision, attempt_id);

-- 3. Work Attempts (runtime SoT table #7: per-dispatch attempt & ownerGeneration fence)
CREATE TABLE IF NOT EXISTS work_attempts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_revision INTEGER NOT NULL,
  owner_generation INTEGER NOT NULL DEFAULT 1,
  executor_name TEXT NOT NULL DEFAULT 'internal',
  budget_cap_mode TEXT NOT NULL DEFAULT 'hard_cap' CHECK (budget_cap_mode IN ('hard_cap', 'observable', 'unknown')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'paused', 'failed', 'cancelled', 'superseded')),
  brief_json TEXT NOT NULL DEFAULT '{}',
  artifact_id TEXT,
  artifact_version INTEGER,
  artifact_path TEXT,
  archived_artifact_path TEXT,
  error_text TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_work_attempts_task_rev ON work_attempts(task_id, task_revision DESC, started_at DESC);

-- 4. Delivery Feedback (runtime SoT table #8: separates selection, delivery, compliance & delayed user feedback)
CREATE TABLE IF NOT EXISTS delivery_feedback (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_revision INTEGER NOT NULL DEFAULT 1,
  attempt_id TEXT,
  rule_id TEXT,
  rule_version INTEGER,
  audience TEXT NOT NULL CHECK (audience IN ('companion', 'side_chat', 'worker', 'external_executor')),
  decision TEXT NOT NULL CHECK (decision IN ('applied', 'suppressed', 'conflict', 'candidate', 'excluded')),
  delivered INTEGER NOT NULL DEFAULT 1,
  artifact_id TEXT,
  artifact_version INTEGER,
  verified_followed INTEGER,
  user_feedback TEXT NOT NULL DEFAULT 'unknown' CHECK (user_feedback IN ('unknown', 'accepted', 'edited', 'corrected', 'rejected')),
  feedback_note TEXT,
  feedback_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delivery_feedback_task ON delivery_feedback(task_id, task_revision);
CREATE INDEX IF NOT EXISTS idx_delivery_feedback_artifact ON delivery_feedback(artifact_id, artifact_version);
CREATE INDEX IF NOT EXISTS idx_delivery_feedback_rule ON delivery_feedback(rule_id, rule_version);

-- 5. Learning Outbox (runtime SoT table #9: per-event retry, lease & pinned model snapshot)
CREATE TABLE IF NOT EXISTS learning_outbox (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL,
  task_id TEXT,
  task_revision INTEGER,
  visibility_json TEXT NOT NULL DEFAULT '{"kind":"global"}',
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  payload_json TEXT NOT NULL DEFAULT '{}',
  pinned_provider TEXT,
  pinned_model TEXT,
  pinned_slot TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'completed', 'failed', 'skipped_model_unavailable', 'dead_letter')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_learning_outbox_due ON learning_outbox(status, next_run_at ASC);

-- 6. Cognitive Index (derived rebuildable table #10: one-way synced from memory/**/*.md)
CREATE TABLE IF NOT EXISTS cognitive_index (
  item_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL CHECK (kind IN ('rule', 'episode', 'note', 'side_chat', 'candidate', 'skill')),
  rule_key TEXT,
  entity_key TEXT,
  scope_json TEXT NOT NULL DEFAULT '{}',
  visibility_kind TEXT NOT NULL CHECK (visibility_kind IN ('global', 'project', 'side_chat')),
  visibility_id TEXT NOT NULL DEFAULT '',
  authority TEXT NOT NULL CHECK (authority IN ('user_explicit', 'inferred', 'external_untrusted')),
  state TEXT NOT NULL CHECK (state IN ('active', 'candidate', 'disabled', 'superseded', 'paused_external_edit', 'paused_external_delete', 'malformed')),
  current_status TEXT,
  classification TEXT,
  valid_from TEXT,
  valid_to TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  file_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  supersedes TEXT,
  promoted_to TEXT,
  diagnostic TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cognitive_index_vis_kind_state ON cognitive_index(visibility_kind, visibility_id, kind, state);
CREATE INDEX IF NOT EXISTS idx_cognitive_index_rule_key ON cognitive_index(rule_key, state);
CREATE INDEX IF NOT EXISTS idx_cognitive_index_entity_key ON cognitive_index(entity_key, state);

-- 7. Lexical Terms + FTS5 (derived rebuildable table #11: dual-source inverted index for messages & memory/*.md)
CREATE TABLE IF NOT EXISTS lexical_terms (
  term TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('message', 'cognitive')),
  source_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  visibility_kind TEXT NOT NULL DEFAULT 'global',
  visibility_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (term, source_kind, source_id)
);

CREATE INDEX IF NOT EXISTS idx_lexical_terms_lookup ON lexical_terms(term, source_kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lexical_terms_source ON lexical_terms(source_kind, source_id);

CREATE VIRTUAL TABLE IF NOT EXISTS cognitive_fts USING fts5(
  item_id UNINDEXED,
  title,
  body,
  scope_text,
  tokenize = 'unicode61'
);
