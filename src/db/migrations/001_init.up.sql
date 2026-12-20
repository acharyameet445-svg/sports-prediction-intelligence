-- 001_init.up.sql : initial schema for the MVP (modular monolith, SQLite)

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  age_confirmed_at TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'en',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  resource TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS competitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  name TEXT NOT NULL,
  country TEXT,
  tier INTEGER,
  format TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(sport, name)
);

CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  name TEXT NOT NULL,
  country TEXT,
  UNIQUE(sport, name)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  competition_id INTEGER NOT NULL REFERENCES competitions(id),
  season TEXT NOT NULL,
  matchday INTEGER,
  home_team_id INTEGER NOT NULL REFERENCES teams(id),
  away_team_id INTEGER NOT NULL REFERENCES teams(id),
  kickoff_utc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  home_goals INTEGER,
  away_goals INTEGER,
  home_shots INTEGER,
  away_shots INTEGER,
  home_sot INTEGER,
  away_sot INTEGER,
  source TEXT,
  source_url TEXT,
  source_timestamp TEXT,
  ingested_at TEXT NOT NULL,
  licence_ref TEXT,
  actual_result_verified_at TEXT,
  UNIQUE(sport, competition_id, season, home_team_id, away_team_id, kickoff_utc)
);
CREATE INDEX IF NOT EXISTS idx_events_kickoff ON events(kickoff_utc);
CREATE INDEX IF NOT EXISTS idx_events_season ON events(season);
CREATE INDEX IF NOT EXISTS idx_events_teams ON events(home_team_id, away_team_id);

CREATE TABLE IF NOT EXISTS providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  status TEXT,
  last_success_at TEXT,
  latency_ms INTEGER,
  last_error TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS licence_register (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT UNIQUE NOT NULL,
  url TEXT,
  permitted_uses TEXT,
  restrictions TEXT,
  attribution TEXT,
  expiry TEXT
);

CREATE TABLE IF NOT EXISTS datasets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  format TEXT NOT NULL,
  filename TEXT,
  row_count INTEGER,
  column_count INTEGER,
  columns_json TEXT,
  mapping_json TEXT,
  quality_score REAL,
  issues_json TEXT,
  rows_json TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS model_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  task TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  is_baseline INTEGER NOT NULL DEFAULT 0,
  version_label TEXT NOT NULL,
  feature_version TEXT,
  data_version TEXT,
  seed INTEGER,
  params_json TEXT,
  metrics_json TEXT,
  calibration_json TEXT,
  folds_json TEXT,
  importance_json TEXT,
  artifact_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  is_primary INTEGER NOT NULL DEFAULT 0,
  triggered_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id INTEGER NOT NULL REFERENCES model_runs(id),
  approver_id INTEGER NOT NULL,
  decision TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  event_id INTEGER REFERENCES events(id),
  sport TEXT NOT NULL,
  task TEXT NOT NULL,
  competition TEXT,
  season TEXT,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  kickoff_utc TEXT NOT NULL,
  model_id INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  is_baseline INTEGER NOT NULL DEFAULT 0,
  fallback_used TEXT,
  output_json TEXT NOT NULL,
  uncertainty_json TEXT,
  factors_json TEXT,
  input_snapshot_json TEXT NOT NULL,
  calibrated INTEGER NOT NULL DEFAULT 0,
  input_source TEXT NOT NULL DEFAULT 'platform',
  data_freshness_json TEXT,
  lock_time TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(user_id);
CREATE INDEX IF NOT EXISTS idx_predictions_event ON predictions(event_id);

-- Stored predictions are immutable. Updates are blocked at database level.
CREATE TRIGGER IF NOT EXISTS predictions_immutable
BEFORE UPDATE ON predictions
BEGIN
  SELECT RAISE(ABORT, 'predictions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS predictions_no_delete
BEFORE DELETE ON predictions
BEGIN
  SELECT RAISE(ABORT, 'predictions are immutable');
END;

CREATE TABLE IF NOT EXISTS prediction_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prediction_id INTEGER NOT NULL UNIQUE REFERENCES predictions(id),
  actual_json TEXT NOT NULL,
  outcome TEXT NOT NULL,
  log_loss REAL,
  brier REAL,
  rps REAL,
  baseline_log_loss REAL,
  baseline_brier REAL,
  baseline_rps REAL,
  source TEXT,
  evaluated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  prediction_id INTEGER,
  kind TEXT NOT NULL,
  format TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER,
  created_at TEXT NOT NULL
);
