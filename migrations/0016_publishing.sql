-- Publishing Operations: versioned registry snapshots and read-only operational observations.
-- Strictly additive (passes scripts/ci/migration-gate.mjs as additive-safe).
-- Acyclic foreign keys (parent tables precede children) for single-request D1 backups.
-- No private registry records are seeded here because this repository is public.

CREATE TABLE IF NOT EXISTS pub_registry_snapshots (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  registry_revision TEXT NOT NULL,
  content_sha256 TEXT NOT NULL UNIQUE,
  source_repo TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  source_commit TEXT NOT NULL,
  destination_count INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  ingested_by TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_pub_snapshots_active
  ON pub_registry_snapshots (is_active, ingested_at);

CREATE TABLE IF NOT EXISTS pub_destinations (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES pub_registry_snapshots(id),
  name TEXT NOT NULL,
  parent_brand TEXT NOT NULL,
  category TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL,
  classification TEXT NOT NULL,
  visibility TEXT NOT NULL,
  canonical_url TEXT,
  repository_full_name TEXT,
  publishing_mechanism TEXT NOT NULL,
  cadence_mode TEXT NOT NULL,
  cadence_schedule TEXT,
  expected_interval_hours INTEGER,
  stale_after_hours INTEGER,
  prep_cadence_mode TEXT NOT NULL,
  prep_cadence_schedule TEXT,
  analytics_status TEXT NOT NULL,
  analytics_site_id TEXT,
  analytics_site_slug TEXT,
  evidence_status TEXT NOT NULL,
  purpose TEXT NOT NULL,
  routing_guidance TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pub_destinations_classification
  ON pub_destinations (classification, lifecycle_status, parent_brand);

CREATE INDEX IF NOT EXISTS idx_pub_destinations_snapshot
  ON pub_destinations (snapshot_id);

CREATE TABLE IF NOT EXISTS pub_monitor_runs (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  targets_total INTEGER NOT NULL DEFAULT 0,
  targets_probed INTEGER NOT NULL DEFAULT 0,
  targets_healthy INTEGER NOT NULL DEFAULT 0,
  targets_stale INTEGER NOT NULL DEFAULT 0,
  targets_failed INTEGER NOT NULL DEFAULT 0,
  targets_unknown INTEGER NOT NULL DEFAULT 0,
  targets_not_applicable INTEGER NOT NULL DEFAULT 0,
  triggered_by TEXT,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_pub_monitor_runs_started
  ON pub_monitor_runs (started_at);

CREATE TABLE IF NOT EXISTS pub_observations (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES pub_monitor_runs(id),
  destination_id TEXT NOT NULL REFERENCES pub_destinations(id),
  observed_at TEXT NOT NULL,
  source_type TEXT NOT NULL,
  probe_url TEXT,
  status TEXT NOT NULL,
  http_status INTEGER,
  duration_ms INTEGER,
  latest_editorial_published_at TEXT,
  latest_editorial_title TEXT,
  latest_editorial_url TEXT,
  latest_deployment_at TEXT,
  latest_deployment_revision TEXT,
  latest_data_refresh_at TEXT,
  expected_next_publication_at TEXT,
  expected_next_prep_at TEXT,
  outstanding_reviews_count INTEGER,
  evidence_summary TEXT NOT NULL,
  error_code TEXT,
  raw_evidence_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pub_observations_dest_time
  ON pub_observations (destination_id, observed_at);

CREATE INDEX IF NOT EXISTS idx_pub_observations_run
  ON pub_observations (run_id);

CREATE TABLE IF NOT EXISTS pub_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  monitoring_enabled INTEGER NOT NULL DEFAULT 0,
  notifications_enabled INTEGER NOT NULL DEFAULT 0,
  notification_email TEXT,
  max_concurrency INTEGER NOT NULL DEFAULT 4,
  probe_timeout_ms INTEGER NOT NULL DEFAULT 8000,
  max_response_bytes INTEGER NOT NULL DEFAULT 262144,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

INSERT OR IGNORE INTO pub_settings (
  id,
  monitoring_enabled,
  notifications_enabled,
  notification_email,
  max_concurrency,
  probe_timeout_ms,
  max_response_bytes,
  updated_at,
  updated_by
) VALUES (
  1,
  0,
  0,
  NULL,
  4,
  8000,
  262144,
  '2026-12-07T00:00:00.000Z',
  'migration'
);
