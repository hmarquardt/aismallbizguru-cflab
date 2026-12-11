-- Workflow-recorded backup attestation.
--
-- The `production backups` GitHub Actions workflow already proves that every
-- database was captured, restored in isolation, and uploaded. Before this table
-- existed that proof stopped at the workflow log: the Console could only show an
-- administrator-recorded `bs_backup_checks` row, which nobody re-records, so a
-- perfectly healthy backup run still surfaced as "attestation older than 30h".
--
-- The workflow now POSTs its verified result to
-- `POST /api/backup/attestation` (authenticated by the Worker Secret
-- `CFLAB_BACKUP_ATTESTATION_TOKEN`, refuses to serve when unset). The Worker
-- still holds no backup-bucket credential: it receives a report, and it
-- recomputes freshness from the per-database capture timestamps instead of
-- trusting the reported verdict.
--
-- `workflow_run_id` is unique so a re-sent or retried report is idempotent, and
-- `checked_at` lets the reader reject a replayed older report.
--
-- Additive only: CREATE TABLE / CREATE INDEX, so the release gate classifies it
-- as safe without an operator approval.
CREATE TABLE IF NOT EXISTS bs_backup_attestations (
  id TEXT PRIMARY KEY,
  workflow_run_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  workflow_ref TEXT NOT NULL,
  workflow_event TEXT NOT NULL,
  git_revision TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  max_age_hours REAL NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  is_partial INTEGER NOT NULL CHECK (is_partial IN (0, 1)),
  report_json TEXT NOT NULL CHECK (json_valid(report_json)),
  problems_json TEXT NOT NULL CHECK (json_valid(problems_json)),
  UNIQUE (workflow_run_id)
);
CREATE INDEX IF NOT EXISTS bs_backup_attestations_by_checked ON bs_backup_attestations(checked_at DESC);
