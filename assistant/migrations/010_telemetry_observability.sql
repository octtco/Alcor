-- Telemetry & End-to-End Execution Observability (100% local SQLite, zero external egress)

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
    'tool_call', 'approval_gate', 'distill', 'wake', 'other'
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

CREATE INDEX idx_exec_spans_trace_seq ON execution_spans(trace_id, seq ASC);
CREATE INDEX idx_exec_spans_task_time ON execution_spans(task_kind, started_at DESC);
CREATE INDEX idx_exec_spans_kind_name ON execution_spans(span_kind, name, started_at DESC);
CREATE INDEX idx_exec_spans_session ON execution_spans(session_id, started_at DESC);

CREATE TABLE telemetry_events (
  id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
    'ui_click', 'navigation', 'funnel', 'lifecycle', 'performance', 'system'
  )),
  surface TEXT NOT NULL,
  target TEXT,
  platform TEXT NOT NULL CHECK (platform IN (
    'macos', 'ios', 'web', 'telegram', 'backend'
  )),
  app_version TEXT,
  client_session_id TEXT,
  session_id TEXT,
  trace_id TEXT,
  duration_ms INTEGER,
  properties_json TEXT NOT NULL DEFAULT '{}',
  client_ts TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_tel_events_name_time ON telemetry_events(event_name, created_at DESC);
CREATE INDEX idx_tel_events_surface_time ON telemetry_events(surface, category, created_at DESC);
CREATE INDEX idx_tel_events_platform_time ON telemetry_events(platform, created_at DESC);
CREATE INDEX idx_tel_events_client_sess ON telemetry_events(client_session_id, client_ts ASC);
