export const MIGRATIONS = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  status TEXT NOT NULL,
  initial_task_type TEXT NOT NULL,
  initial_input TEXT NOT NULL,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  dependency_failure_policy TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  type TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  queue TEXT NOT NULL DEFAULT 'default',
  parent_task_id TEXT,
  depends_on TEXT NOT NULL DEFAULT '[]',
  depends_on_children INTEGER NOT NULL DEFAULT 0,
  group_name TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  delay_until TEXT,
  deduplication_key TEXT,
  timeout_ms INTEGER,
  metadata TEXT NOT NULL DEFAULT '{}',
  wait_condition TEXT,
  checkpoint TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_dedupe
  ON tasks(run_id, deduplication_key)
  WHERE deduplication_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_run_status ON tasks(run_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_claim
  ON tasks(status, priority DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  run_id TEXT NOT NULL,
  task_id TEXT,
  payload TEXT,
  trace_id TEXT,
  parent_span_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, timestamp);

CREATE TABLE IF NOT EXISTS run_state (
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (run_id, key)
);
`;
