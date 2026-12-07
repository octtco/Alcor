-- Migration 013: Prompt Cache tool-clearing watermark + Fast Path scoped dedupe & content cooldown mode

ALTER TABLE sessions ADD COLUMN tool_clear_cutoff_message_id TEXT;
ALTER TABLE sessions ADD COLUMN last_model_call_at TEXT;

ALTER TABLE fast_path_rules ADD COLUMN cooldown_mode TEXT NOT NULL DEFAULT 'thread'
  CHECK (cooldown_mode IN ('thread', 'content'));

DROP INDEX IF EXISTS idx_trigger_events_dedupe;
CREATE UNIQUE INDEX idx_trigger_events_dedupe
  ON trigger_events(source, dedupe_key) WHERE dedupe_key IS NOT NULL;
