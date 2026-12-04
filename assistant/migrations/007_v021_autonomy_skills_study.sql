-- Rebuild the two tables whose CHECK constraints must be widened. The migration runner
-- disables foreign keys around this one atomic transaction and checks them afterwards.
CREATE TABLE spaces_v021 (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','dormant','paused','archived','completed')),
 bound_repo_path TEXT, brief_markdown TEXT NOT NULL DEFAULT '', checklist_json TEXT NOT NULL DEFAULT '[]',
 status_fields_json TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1,
 data_class TEXT NOT NULL DEFAULT 'personal' CHECK (data_class IN ('public','personal','restricted')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 owner TEXT NOT NULL DEFAULT 'user' CHECK (owner IN ('user','agent')),
 access_mode TEXT NOT NULL DEFAULT 'read_write' CHECK (access_mode IN ('read_write','read_only')),
 allow_test_network INTEGER NOT NULL DEFAULT 0 CHECK (allow_test_network IN (0,1))
);
INSERT INTO spaces_v021 (id,title,subtitle,icon,status,bound_repo_path,brief_markdown,checklist_json,
 status_fields_json,revision,data_class,created_at,updated_at)
 SELECT id,title,subtitle,icon,status,bound_repo_path,brief_markdown,checklist_json,
 status_fields_json,revision,data_class,created_at,updated_at FROM spaces;
DROP TABLE spaces;
ALTER TABLE spaces_v021 RENAME TO spaces;
CREATE INDEX idx_spaces_status_updated ON spaces(status,updated_at DESC);
CREATE TABLE evolution_ledger_v021 (
 id TEXT PRIMARY KEY, group_id TEXT,
 kind TEXT NOT NULL CHECK (kind IN ('baseline_eval','ablation_suite','targeted_experiment','open_discovery','simplification_test')),
 target_module TEXT, hypothesis TEXT, competing_causes_json TEXT NOT NULL DEFAULT '[]',
 trigger_evidence_ids_json TEXT NOT NULL DEFAULT '[]', baseline_hash TEXT, candidate_patch_hash TEXT,
 candidate_patch_path TEXT, model_fingerprint_json TEXT NOT NULL DEFAULT '{}', dataset_version TEXT,
 unit_summary_json TEXT NOT NULL DEFAULT '{}', replay_summary_json TEXT NOT NULL DEFAULT '{}',
 live_eval_summary_json TEXT NOT NULL DEFAULT '{}', complexity_delta_json TEXT NOT NULL DEFAULT '{}',
 verdict TEXT CHECK (verdict IN ('improved','regressed','inconclusive','no_gain')),
 decision TEXT NOT NULL CHECK (decision IN ('baseline_recorded','candidate_pending','live_trial','inconclusive_reverted','promoted','rejected','cooldown_tombstone','rolled_back')),
 approval_id TEXT, cooldown_until TEXT, notes TEXT, created_at TEXT NOT NULL, resolved_at TEXT
);
INSERT INTO evolution_ledger_v021 SELECT * FROM evolution_ledger;
DROP TABLE evolution_ledger;
ALTER TABLE evolution_ledger_v021 RENAME TO evolution_ledger;
CREATE INDEX idx_evolution_group_created ON evolution_ledger(group_id,created_at DESC);
CREATE INDEX idx_evolution_decision ON evolution_ledger(decision,created_at DESC);
ALTER TABLE memories ADD COLUMN tier TEXT NOT NULL DEFAULT 'long_term' CHECK (tier IN ('raw_material', 'tentative', 'long_term'));
ALTER TABLE memories ADD COLUMN origin_source TEXT NOT NULL DEFAULT 'conversation' CHECK (origin_source IN ('conversation', 'external_web', 'exploration', 'side_chat', 'user_ui'));
CREATE INDEX idx_memories_tier ON memories(status, tier, updated_at DESC);
CREATE TABLE wake_events (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('state_delta','followup_timer','warm_piggyback','quiet_day_wake')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','done','cancelled','failed')),
 due_at TEXT NOT NULL, leased_at TEXT, target_session_id TEXT, space_id TEXT, dedupe_key TEXT,
 reason TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_wake_dedupe_active ON wake_events(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending','leased');
CREATE INDEX idx_wake_due ON wake_events(status,due_at);
CREATE TABLE skills_index (
 slug TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'method' CHECK (kind IN ('method','script','hybrid')),
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','dormant','archived')),
 entry_script TEXT, content_hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 used_count INTEGER NOT NULL DEFAULT 0, helpful_count INTEGER NOT NULL DEFAULT 0, unhelpful_count INTEGER NOT NULL DEFAULT 0,
 last_used_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE skills_terms (slug TEXT NOT NULL REFERENCES skills_index(slug) ON DELETE CASCADE,
 term TEXT NOT NULL, PRIMARY KEY(slug,term));
CREATE INDEX idx_skills_terms_term ON skills_terms(term,slug);
CREATE TABLE feedback_events (
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL, source_message_id TEXT NOT NULL UNIQUE,
 target_turn_trace_id TEXT, kind TEXT NOT NULL CHECK (kind IN ('factual_correction','context_mismatch','preference_feedback','disagreement','requirement_change','retry_request','positive_adoption')),
 evidence TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX idx_feedback_session ON feedback_events(session_id,created_at DESC);
