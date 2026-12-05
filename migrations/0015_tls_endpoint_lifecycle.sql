-- CF Lab TLS & Cryptographic Readiness Observatory — endpoint lifecycle.
--
-- Operator-confirmed retirement and temporary pause of monitored endpoints.
-- Strictly additive in the primary `cflab` D1 database: only ADD COLUMN with a
-- non-null default, CREATE TABLE IF NOT EXISTS, and CREATE INDEX IF NOT EXISTS,
-- so scripts/ci/migration-gate.mjs classifies this migration `additive-safe`
-- (no UPDATE/DELETE/backfill statement is required or present).
--
-- Lifecycle semantics (never inferred from a probe result):
--   active  -> monitoring_eligible = 1, scheduled probes + alerts + denominators include it
--   paused  -> monitoring_eligible = 0, temporarily excluded, reversible with a reason
--   retired -> monitoring_eligible = 0, eligibility_reason = 'confirmed_retired',
--              permanently excluded from probes, alerts, and compliance denominators
-- In every state `active = 1` keeps the endpoint in the inventory so all
-- historical observations, certificates, chains, alerts, and audit records stay
-- readable. Lifecycle state is only ever changed by an authenticated operator
-- call carrying a reason; inventory rediscovery must never reactivate it.

ALTER TABLE tls_endpoints ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_state IN ('active', 'paused', 'retired'));
ALTER TABLE tls_endpoints ADD COLUMN lifecycle_reason TEXT;
ALTER TABLE tls_endpoints ADD COLUMN lifecycle_changed_at TEXT;
ALTER TABLE tls_endpoints ADD COLUMN lifecycle_changed_by TEXT;

-- How an alert was resolved. `recovered` means the monitored condition actually
-- cleared (a recovery notification is legitimate); the administrative kinds mean
-- the endpoint stopped being monitored, which must never be reported as a
-- successful TLS recovery.
ALTER TABLE tls_alerts ADD COLUMN resolution_kind TEXT;
ALTER TABLE tls_alerts ADD COLUMN resolution_note TEXT;
ALTER TABLE tls_alerts ADD COLUMN resolved_by TEXT;

-- Append-only lifecycle audit trail (parents-before-children, acyclic FK).
CREATE TABLE IF NOT EXISTS tls_endpoint_lifecycle_events (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES tls_endpoints(id),
  action TEXT NOT NULL CHECK (action IN ('retire', 'pause', 'reactivate', 'rediscovery_preserved')),
  previous_lifecycle_state TEXT NOT NULL,
  new_lifecycle_state TEXT NOT NULL,
  previous_monitoring_eligible INTEGER NOT NULL CHECK (previous_monitoring_eligible IN (0, 1)),
  new_monitoring_eligible INTEGER NOT NULL CHECK (new_monitoring_eligible IN (0, 1)),
  previous_eligibility_reason TEXT,
  new_eligibility_reason TEXT,
  reason TEXT NOT NULL,
  alerts_resolved INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_endpoint_lifecycle_events_by_endpoint ON tls_endpoint_lifecycle_events(endpoint_id, created_at);
CREATE INDEX IF NOT EXISTS tls_endpoint_lifecycle_events_by_created ON tls_endpoint_lifecycle_events(created_at);
