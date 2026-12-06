CREATE TABLE fast_path_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '*',
  thread_pattern TEXT NOT NULL DEFAULT '*',
  match_regex TEXT,
  action TEXT NOT NULL CHECK (action IN ('drop_noise', 'route_worker', 'route_space')),
  target_work_session_id TEXT,
  target_space_id TEXT,
  cooldown_seconds INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_fast_path_rules_enabled_prio ON fast_path_rules(enabled, priority ASC, created_at ASC);

CREATE TABLE thread_subscriptions (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  work_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  space_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  event_count INTEGER NOT NULL DEFAULT 0,
  last_event_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, thread_key)
);
CREATE INDEX idx_thread_subs_worker ON thread_subscriptions(work_session_id, status);

CREATE TABLE trigger_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  dedupe_key TEXT,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  route TEXT NOT NULL CHECK (route IN ('filtered_noise', 'fast_path_worker', 'slow_path_router', 'deduped')),
  matched_rule_id TEXT,
  subscription_id TEXT,
  target_work_session_id TEXT,
  wake_event_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_trigger_events_dedupe ON trigger_events(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_trigger_events_created ON trigger_events(created_at DESC);
