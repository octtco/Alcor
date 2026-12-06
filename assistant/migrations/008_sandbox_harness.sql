ALTER TABLE spaces ADD COLUMN sandbox_mode TEXT NOT NULL DEFAULT 'isolated_copy'
  CHECK (sandbox_mode IN ('isolated_copy','direct_write','read_only'));

CREATE TABLE sandbox_deliveries (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  session_id TEXT,
  sandbox_dir TEXT NOT NULL,
  target_repo_path TEXT NOT NULL,
  strategy TEXT NOT NULL CHECK (strategy IN ('git_worktree','directory_copy')),
  base_ref TEXT,
  summary TEXT NOT NULL DEFAULT '',
  diff_text TEXT NOT NULL,
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','discarded','failed')),
  approval_id TEXT,
  applied_backup_path TEXT,
  error_text TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX idx_sandbox_deliveries_space_status ON sandbox_deliveries(space_id, status, created_at DESC);
