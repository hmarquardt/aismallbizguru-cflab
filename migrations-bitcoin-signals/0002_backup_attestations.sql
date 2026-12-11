-- Workflow-recorded backup attestation.
--
-- The `production backups` GitHub Actions workflow already proves that every
-- database was captured, restored in isolation, uploaded, and found fresh in the
-- bucket. Before this table existed that proof stopped at the workflow log: the
-- Console could only show an administrator-recorded `bs_backup_checks` row, which
-- nobody re-records, so a perfectly healthy backup run still surfaced as
-- "attestation older than 30h".
--
-- The workflow now POSTs its verified result to
-- `POST /api/backup/attestation` (authenticated by the Worker Secret
-- `CFLAB_BACKUP_ATTESTATION_TOKEN`, refuses to serve when unset). The Worker
-- still holds no backup-bucket credential: it receives a report, and it
-- recomputes the verdict from the per-database evidence instead of trusting the
-- reported one.
--
-- Identity and replay protection:
--   * `(workflow_run_id, workflow_run_attempt)` is unique. GitHub keeps one run id
--     across re-runs and increments the attempt, so a duplicated delivery of one
--     attempt is a no-op that returns the stored verdict, while a legitimate
--     re-run can replace its own corrected evidence.
--   * `checked_at` is the ordering key; the writer refuses a report older than the
--     newest stored one in the same statement that inserts.
--   * `durable` and `attempt_outcome` keep "the backups are current" separate from
--     "the latest attempt proved it", and `freshness_ok` records the workflow's own
--     read-only bucket check.
--
-- Additive only: CREATE TABLE / CREATE INDEX, so the release gate classifies it as
-- safe without an operator approval. This file was never applied to a remote
-- database before the release that carries it.
CREATE TABLE IF NOT EXISTS bs_backup_attestations (
  id TEXT PRIMARY KEY,
  workflow_run_id TEXT NOT NULL,
  workflow_run_attempt INTEGER NOT NULL DEFAULT 1 CHECK (workflow_run_attempt >= 1),
  workflow_name TEXT NOT NULL,
  workflow_ref TEXT NOT NULL,
  workflow_event TEXT NOT NULL,
  git_revision TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  max_age_hours REAL NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  is_partial INTEGER NOT NULL CHECK (is_partial IN (0, 1)),
  durable INTEGER NOT NULL CHECK (durable IN (0, 1)),
  attempt_outcome TEXT NOT NULL CHECK (attempt_outcome IN ('complete', 'degraded', 'failed')),
  freshness_ok INTEGER NOT NULL CHECK (freshness_ok IN (0, 1)),
  report_json TEXT NOT NULL CHECK (json_valid(report_json)),
  problems_json TEXT NOT NULL CHECK (json_valid(problems_json)),
  UNIQUE (workflow_run_id, workflow_run_attempt)
);
CREATE INDEX IF NOT EXISTS bs_backup_attestations_by_checked ON bs_backup_attestations(checked_at DESC);

