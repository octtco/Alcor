-- Slice 05 Incremental Migration: Deterministic routines & execution runs (sleep recovery + notification cap)

CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK (category IN ('daily_brief', 'user_task', 'reminder_check', 'consolidation', 'exploration')),
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('daily_time', 'interval_minutes')),
  schedule_value TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_run_at TEXT,
  next_run_at TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN (
    'completed', 'skipped_quiet_hours', 'skipped_paused', 'skipped_sleep_policy', 'skipped_cap', 'skipped_nested', 'failed'
  )),
  summary TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_routine_runs_created ON routine_runs(created_at DESC);
