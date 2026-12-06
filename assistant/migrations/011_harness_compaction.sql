CREATE TABLE IF NOT EXISTS session_compactions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  summary_text TEXT NOT NULL,
  cutoff_message_id TEXT NOT NULL,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  tokens_before INTEGER NOT NULL DEFAULT 0,
  tokens_after INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Extend the checked span kind while preserving stored telemetry.
ALTER TABLE execution_spans RENAME TO execution_spans_before_compaction;

CREATE TABLE execution_spans (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  parent_span_id TEXT,
  seq INTEGER NOT NULL,
  task_kind TEXT NOT NULL CHECK (task_kind IN (
    'main_chat', 'side_chat', 'work_session', 'work_fast_path',
    'moment_wake', 'web_distill', 'eval_lab', 'routine', 'other'
  )),
  span_kind TEXT NOT NULL CHECK (span_kind IN (
    'turn', 'context_assemble', 'model_call', 'tool_search',
    'tool_call', 'approval_gate', 'distill', 'wake', 'compaction', 'other'
  )),
  name TEXT NOT NULL,
  session_id TEXT,
  message_id TEXT,
  role_slot TEXT CHECK (role_slot IS NULL OR role_slot IN ('companion', 'worker', 'utility')),
  provider TEXT,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN (
    'started', 'completed', 'failed', 'aborted', 'blocked', 'awaiting_approval'
  )),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  attributes_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  ended_at TEXT
);

INSERT INTO execution_spans SELECT * FROM execution_spans_before_compaction;
DROP TABLE execution_spans_before_compaction;

CREATE INDEX idx_exec_spans_trace_seq ON execution_spans(trace_id, seq ASC);
CREATE INDEX idx_exec_spans_task_time ON execution_spans(task_kind, started_at DESC);
CREATE INDEX idx_exec_spans_kind_name ON execution_spans(span_kind, name, started_at DESC);
CREATE INDEX idx_exec_spans_session ON execution_spans(session_id, started_at DESC);
