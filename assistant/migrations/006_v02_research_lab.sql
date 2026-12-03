-- v0.2 research lab: additive schema only; historical rows keep safe defaults.
ALTER TABLE budget_ledger ADD COLUMN pool TEXT NOT NULL DEFAULT 'foreground' CHECK (pool IN ('foreground', 'background_research'));
ALTER TABLE budget_ledger ADD COLUMN role_slot TEXT NOT NULL DEFAULT 'companion' CHECK (role_slot IN ('companion', 'worker', 'utility'));
CREATE INDEX idx_budget_pool_day ON budget_ledger(pool, created_at, status);

ALTER TABLE memories ADD COLUMN subject TEXT NOT NULL DEFAULT 'user' CHECK (subject IN ('user', 'agent'));
CREATE INDEX idx_memories_subject_status ON memories(subject, status, updated_at DESC);

ALTER TABLE sessions ADD COLUMN locked_slot TEXT CHECK (locked_slot IN ('companion', 'worker', 'utility'));
ALTER TABLE sessions ADD COLUMN locked_provider TEXT;
ALTER TABLE sessions ADD COLUMN locked_model TEXT;
ALTER TABLE sessions ADD COLUMN space_id TEXT;
ALTER TABLE sessions ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1));
CREATE INDEX idx_sessions_primary ON sessions(kind, is_primary, channel);
CREATE UNIQUE INDEX idx_one_primary_bot ON sessions(is_primary) WHERE kind = 'bot' AND is_primary = 1;

CREATE TABLE identity_revisions (
  id TEXT PRIMARY KEY,
  doc_key TEXT NOT NULL CHECK (doc_key IN ('SOUL.md', 'STYLE.md', 'USER.md', 'AGENTS.md')),
  version INTEGER NOT NULL,
  snapshot_filename TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  parent_hash TEXT,
  diff_text TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('system_seed', 'user_editor', 'user_ui', 'agent_auto', 'agent_proposal', 'rollback')),
  rationale TEXT,
  trigger_refs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'pending_approval', 'rejected')),
  approval_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE(doc_key, version)
);
CREATE INDEX idx_identity_doc_status ON identity_revisions(doc_key, status, version DESC);

CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  bound_repo_path TEXT,
  brief_markdown TEXT NOT NULL DEFAULT '',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  status_fields_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_spaces_status_updated ON spaces(status, updated_at DESC);
CREATE INDEX idx_sessions_space ON sessions(space_id);

CREATE TABLE side_chats (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  anchor_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
  topic TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'distilled', 'archived')),
  distilled_summary TEXT,
  distilled_refs_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_side_chats_parent ON side_chats(parent_session_id, created_at DESC);

CREATE TABLE moments (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('thought', 'whim', 'discovery', 'follow_up', 'lesson')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  origin_refs_json TEXT NOT NULL DEFAULT '[]',
  semantic_tokens TEXT NOT NULL DEFAULT '',
  reaction TEXT NOT NULL DEFAULT 'none' CHECK (reaction IN ('none', 'resonated', 'indifferent')),
  linked_side_chat_id TEXT REFERENCES side_chats(session_id) ON DELETE SET NULL,
  linked_space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
  data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public', 'personal', 'restricted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_moments_category_created ON moments(category, created_at DESC);

CREATE TABLE turn_traces (
  id TEXT PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  role_slot TEXT NOT NULL CHECK (role_slot IN ('companion', 'worker', 'utility')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  identity_hashes_json TEXT NOT NULL DEFAULT '{}',
  recalled_memory_ids_json TEXT NOT NULL DEFAULT '[]',
  query_preview TEXT,
  data_class TEXT NOT NULL CHECK (data_class IN ('public', 'personal', 'restricted')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  outcome_signal TEXT NOT NULL DEFAULT 'normal' CHECK (outcome_signal IN ('normal', 'retried', 'aborted', 'user_corrected', 'tool_failed', 'error')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_turn_traces_session_created ON turn_traces(session_id, created_at DESC);
CREATE INDEX idx_turn_traces_slot_created ON turn_traces(role_slot, created_at DESC);

CREATE TABLE wake_traces (
  id TEXT PRIMARY KEY,
  wake_kind TEXT NOT NULL CHECK (wake_kind IN ('event_driven', 'free_wake', 'proactive_check', 'consolidation', 'research_cycle')),
  decision TEXT NOT NULL CHECK (decision IN ('silent', 'note_recorded', 'style_updated', 'soul_proposed', 'moment_posted', 'chat_outreach', 'lab_started', 'skipped_paused', 'skipped_quiet_hours', 'skipped_backoff', 'skipped_budget', 'skipped_cap')),
  channel_topic TEXT,
  backoff_level INTEGER NOT NULL DEFAULT 0,
  seed_refs_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT,
  output_ref TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_wake_traces_kind_created ON wake_traces(wake_kind, created_at DESC);

CREATE TABLE evolution_ledger (
  id TEXT PRIMARY KEY,
  group_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('baseline_eval', 'ablation_suite', 'targeted_experiment', 'open_discovery', 'simplification_test')),
  target_module TEXT,
  hypothesis TEXT,
  competing_causes_json TEXT NOT NULL DEFAULT '[]',
  trigger_evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  baseline_hash TEXT,
  candidate_patch_hash TEXT,
  candidate_patch_path TEXT,
  model_fingerprint_json TEXT NOT NULL DEFAULT '{}',
  dataset_version TEXT,
  unit_summary_json TEXT NOT NULL DEFAULT '{}',
  replay_summary_json TEXT NOT NULL DEFAULT '{}',
  live_eval_summary_json TEXT NOT NULL DEFAULT '{}',
  complexity_delta_json TEXT NOT NULL DEFAULT '{}',
  verdict TEXT CHECK (verdict IN ('improved', 'regressed', 'inconclusive', 'no_gain')),
  decision TEXT NOT NULL CHECK (decision IN ('baseline_recorded', 'candidate_pending', 'promoted', 'rejected', 'cooldown_tombstone', 'rolled_back')),
  approval_id TEXT,
  cooldown_until TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX idx_evolution_group_created ON evolution_ledger(group_id, created_at DESC);
CREATE INDEX idx_evolution_decision ON evolution_ledger(decision, created_at DESC);
