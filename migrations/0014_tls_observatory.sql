-- CF Lab TLS & Cryptographic Readiness Observatory.
--
-- Strictly additive migration in the primary `cflab` D1 database:
--   * only CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, and
--     INSERT OR IGNORE INTO (classified `additive-safe` by scripts/ci/migration-gate.mjs);
--   * all tables are prefixed `tls_` and isolated from existing app/user/records
--     and analytics/bitcoin-signals tables;
--   * foreign keys are acyclic (parents created before children) so the existing
--     three-database backup/restore tooling exports and restores them cleanly;
--   * immutable X.509 certificate metadata and chains are deduplicated by SHA-256
--     fingerprint; observations are idempotent on (run_id, endpoint_id, probe_location).

-- 1. Deduplicated public-facing TLS targets (unique on hostname + port).
CREATE TABLE IF NOT EXISTS tls_endpoints (
  id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 443 CHECK (port >= 1 AND port <= 65535),
  provider TEXT NOT NULL CHECK (provider IN (
    'cloudflare', 'cloudflare-workers', 'cloudflare-pages', 'cloudflare-r2',
    'github-pages', 'external', 'unknown'
  )),
  ownership TEXT NOT NULL DEFAULT 'first-party',
  discovery_source TEXT NOT NULL,
  applications_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(applications_json)),
  proxy_status TEXT NOT NULL DEFAULT 'unknown' CHECK (proxy_status IN ('proxied', 'dns_only', 'direct', 'unknown')),
  monitoring_eligible INTEGER NOT NULL DEFAULT 1 CHECK (monitoring_eligible IN (0, 1)),
  eligibility_reason TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_verified_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hostname, port)
);
CREATE INDEX IF NOT EXISTS tls_endpoints_by_provider ON tls_endpoints(provider, active);
CREATE INDEX IF NOT EXISTS tls_endpoints_by_hostname ON tls_endpoints(hostname);

-- 2. Deduplicated immutable X.509 certificates keyed by SHA-256 fingerprint.
CREATE TABLE IF NOT EXISTS tls_certificates (
  fingerprint_sha256 TEXT PRIMARY KEY,
  subject_cn TEXT,
  subject_o TEXT,
  subject_dn TEXT NOT NULL,
  issuer_cn TEXT,
  issuer_o TEXT,
  issuer_dn TEXT NOT NULL,
  serial_number TEXT,
  not_before TEXT NOT NULL,
  not_after TEXT NOT NULL,
  validity_days REAL NOT NULL,
  is_ca INTEGER NOT NULL DEFAULT 0 CHECK (is_ca IN (0, 1)),
  is_self_signed INTEGER NOT NULL DEFAULT 0 CHECK (is_self_signed IN (0, 1)),
  public_key_algorithm TEXT NOT NULL,
  public_key_curve TEXT,
  public_key_bits INTEGER,
  signature_algorithm TEXT NOT NULL,
  san_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(san_json)),
  eku_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(eku_json)),
  sct_count INTEGER NOT NULL DEFAULT 0,
  sct_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sct_json)),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_certificates_by_not_after ON tls_certificates(not_after);

-- 3. Deduplicated ordered certificate chains keyed by SHA-256 of fingerprint sequence.
CREATE TABLE IF NOT EXISTS tls_chains (
  chain_fingerprint TEXT PRIMARY KEY,
  chain_kind TEXT NOT NULL CHECK (chain_kind IN ('presented', 'validated', 'alternate')),
  leaf_fingerprint TEXT NOT NULL REFERENCES tls_certificates(fingerprint_sha256),
  issuer_ca_name TEXT,
  trust_anchor_cn TEXT,
  trust_anchor_fingerprint TEXT,
  length INTEGER NOT NULL CHECK (length >= 1),
  fingerprints_json TEXT NOT NULL CHECK (json_valid(fingerprints_json)),
  first_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_chains_by_leaf ON tls_chains(leaf_fingerprint);

-- 4. Probe runs and execution health (multi-location ready).
CREATE TABLE IF NOT EXISTS tls_probe_runs (
  id TEXT PRIMARY KEY,
  probe_location TEXT NOT NULL,
  probe_version TEXT NOT NULL,
  node_version TEXT,
  openssl_version TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(capabilities_json)),
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual', 'ci', 'local')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'failed')),
  targets_total INTEGER NOT NULL DEFAULT 0,
  targets_succeeded INTEGER NOT NULL DEFAULT 0,
  targets_failed INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  ingested_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_probe_runs_by_started ON tls_probe_runs(started_at);

-- 5. Versioned compliance policy definitions.
CREATE TABLE IF NOT EXISTS tls_policies (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  internal_target_date TEXT,
  rules_json TEXT NOT NULL CHECK (json_valid(rules_json)),
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL
);

-- 6. Timestamped endpoint observations and deterministic compliance verdicts.
CREATE TABLE IF NOT EXISTS tls_observations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES tls_probe_runs(id),
  endpoint_id TEXT NOT NULL REFERENCES tls_endpoints(id),
  observed_at TEXT NOT NULL,
  probe_location TEXT NOT NULL,
  probe_version TEXT NOT NULL,
  policy_version TEXT NOT NULL REFERENCES tls_policies(version),
  dns_ok INTEGER NOT NULL CHECK (dns_ok IN (0, 1)),
  ipv4_available INTEGER NOT NULL DEFAULT 0 CHECK (ipv4_available IN (0, 1)),
  ipv6_available INTEGER NOT NULL DEFAULT 0 CHECK (ipv6_available IN (0, 1)),
  dns_error TEXT,
  tls_ok INTEGER NOT NULL CHECK (tls_ok IN (0, 1)),
  tls_error TEXT,
  tls_version TEXT,
  supported_tls_versions_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(supported_tls_versions_json)),
  cipher_suite TEXT,
  key_exchange_group TEXT,
  hostname_valid INTEGER CHECK (hostname_valid IN (0, 1)),
  chain_valid INTEGER CHECK (chain_valid IN (0, 1)),
  authorization_error TEXT,
  leaf_fingerprint TEXT REFERENCES tls_certificates(fingerprint_sha256),
  presented_chain_fp TEXT REFERENCES tls_chains(chain_fingerprint),
  validated_chain_fp TEXT REFERENCES tls_chains(chain_fingerprint),
  alternate_chains_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(alternate_chains_json)),
  issuing_ca TEXT,
  leaf_not_after TEXT,
  days_until_expiry REAL,
  sct_count INTEGER,
  validity_status TEXT NOT NULL CHECK (validity_status IN ('valid', 'expiring_soon', 'invalid', 'unreachable', 'unverified')),
  policy_status TEXT NOT NULL CHECK (policy_status IN ('compliant', 'at_risk', 'noncompliant', 'insufficient_evidence', 'not_applicable')),
  pq_kex_status TEXT NOT NULL CHECK (pq_kex_status IN ('verified_hybrid_pq', 'classical_only', 'unsupported_by_probe', 'unknown')),
  pq_auth_status TEXT NOT NULL CHECK (pq_auth_status IN ('verified', 'classical_only', 'unsupported_by_probe', 'unknown')),
  mtc_status TEXT NOT NULL CHECK (mtc_status IN ('verified', 'not_observed', 'probe_insufficient', 'unknown')),
  assessment_json TEXT NOT NULL CHECK (json_valid(assessment_json)),
  raw_capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(raw_capabilities_json)),
  UNIQUE (run_id, endpoint_id, probe_location)
);
CREATE INDEX IF NOT EXISTS tls_observations_by_endpoint ON tls_observations(endpoint_id, observed_at);
CREATE INDEX IF NOT EXISTS tls_observations_by_run ON tls_observations(run_id);
CREATE INDEX IF NOT EXISTS tls_observations_by_observed ON tls_observations(observed_at);

-- 7. Compact daily portfolio rollups for long-term historical trend analysis.
CREATE TABLE IF NOT EXISTS tls_daily_summaries (
  summary_day TEXT PRIMARY KEY,
  policy_version TEXT NOT NULL,
  total_eligible INTEGER NOT NULL DEFAULT 0,
  validity_valid INTEGER NOT NULL DEFAULT 0,
  validity_expiring_soon INTEGER NOT NULL DEFAULT 0,
  validity_invalid INTEGER NOT NULL DEFAULT 0,
  validity_unreachable INTEGER NOT NULL DEFAULT 0,
  validity_unverified INTEGER NOT NULL DEFAULT 0,
  policy_compliant INTEGER NOT NULL DEFAULT 0,
  policy_at_risk INTEGER NOT NULL DEFAULT 0,
  policy_noncompliant INTEGER NOT NULL DEFAULT 0,
  policy_insufficient INTEGER NOT NULL DEFAULT 0,
  pq_kex_verified INTEGER NOT NULL DEFAULT 0,
  pq_kex_classical INTEGER NOT NULL DEFAULT 0,
  pq_kex_unknown INTEGER NOT NULL DEFAULT 0,
  pq_auth_verified INTEGER NOT NULL DEFAULT 0,
  pq_auth_classical INTEGER NOT NULL DEFAULT 0,
  pq_auth_unknown INTEGER NOT NULL DEFAULT 0,
  mtc_verified INTEGER NOT NULL DEFAULT 0,
  mtc_not_observed INTEGER NOT NULL DEFAULT 0,
  mtc_probe_insufficient INTEGER NOT NULL DEFAULT 0,
  mtc_unknown INTEGER NOT NULL DEFAULT 0,
  ca_distribution_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(ca_distribution_json)),
  updated_at TEXT NOT NULL
);

-- 8. Curated provider intelligence and ecosystem milestones.
--    Separate from executable compliance policies: provider statements never
--    become compliance rules without deliberate human policy updates.
CREATE TABLE IF NOT EXISTS tls_provider_intel (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('browser_policy', 'ca_plan', 'hosting_provider', 'standard', 'milestone')),
  title TEXT NOT NULL,
  published_at TEXT NOT NULL,
  effective_date TEXT,
  source_url TEXT NOT NULL,
  summary TEXT NOT NULL,
  affected_technologies_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_technologies_json)),
  portfolio_applicability TEXT NOT NULL,
  capability_state TEXT NOT NULL CHECK (capability_state IN ('announced', 'experimental', 'scheduled', 'deployed', 'verified', 'mandatory_deadline')),
  confidence TEXT NOT NULL CHECK (confidence IN ('verified_primary', 'draft_standard', 'provider_commitment', 'unverified')),
  verified_at TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'reviewed' CHECK (review_status IN ('pending_review', 'reviewed', 'dismissed')),
  source_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_provider_intel_by_provider ON tls_provider_intel(provider, active);
CREATE INDEX IF NOT EXISTS tls_provider_intel_by_url ON tls_provider_intel(source_url);

-- 9. Deduplicated operational alerts (individual and correlated provider-level
--    incidents) with explicit resolution and recovery.
CREATE TABLE IF NOT EXISTS tls_alerts (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  endpoint_id TEXT REFERENCES tls_endpoints(id),
  dedupe_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  affected_count INTEGER NOT NULL DEFAULT 1,
  affected_endpoints_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_endpoints_json)),
  first_detected_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT,
  acknowledged_at TEXT,
  acknowledged_by TEXT,
  UNIQUE (rule_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS tls_alerts_by_status ON tls_alerts(status, last_seen_at);
CREATE INDEX IF NOT EXISTS tls_alerts_by_endpoint ON tls_alerts(endpoint_id, status);

-- 10. Notification delivery history (deduplicated per kind + dedupe_key).
CREATE TABLE IF NOT EXISTS tls_notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('alert', 'recovery', 'weekly_digest', 'policy_review')),
  alert_id TEXT REFERENCES tls_alerts(id),
  dedupe_key TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  error_code TEXT,
  attempted_at TEXT NOT NULL,
  UNIQUE (kind, dedupe_key)
);
CREATE INDEX IF NOT EXISTS tls_notifications_by_attempted ON tls_notifications(attempted_at);

-- 11. Operator acknowledgments and time-bounded exceptions.
CREATE TABLE IF NOT EXISTS tls_acknowledgments (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES tls_endpoints(id),
  rule_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('acknowledged', 'exception')),
  reason TEXT NOT NULL,
  expires_at TEXT,
  created_by_user_id TEXT NOT NULL,
  created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS tls_acknowledgments_by_endpoint ON tls_acknowledgments(endpoint_id, revoked_at);

-- 12. Observatory configuration (email notifications default to OFF).
CREATE TABLE IF NOT EXISTS tls_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL
);

-- 13. Audited, rate-limited on-demand rescan requests.
CREATE TABLE IF NOT EXISTS tls_rescan_requests (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT REFERENCES tls_endpoints(id),
  requested_by_user_id TEXT NOT NULL,
  requested_by_email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'dispatched', 'completed', 'failed')),
  dispatch_mode TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tls_rescan_requests_by_created ON tls_rescan_requests(created_at);

-- Seed default observatory settings (notifications explicitly OFF by default;
-- escalation milestones configurable by operator).
INSERT OR IGNORE INTO tls_settings (key, value_json, updated_at, updated_by_user_id) VALUES
  ('notifications', '{"enabled":false,"email_to":"","weekly_digest_day_utc":1,"weekly_digest_hour_utc":7,"immediate_alerts":true,"recovery_alerts":true}', '2026-12-04T00:00:00.000Z', 'system:migration'),
  ('thresholds', '{"expiry_warning_days":21,"expiry_critical_days":7,"stale_after_hours":36,"failure_streak_threshold":2,"detailed_retention_days":180,"internal_target_date":"2027-02-15","deadline_daily_review_window_days":30}', '2026-12-04T00:00:00.000Z', 'system:migration'),
  ('milestones', '[{"id":"monitor-auto-rotation","date":"2026-12-01","kind":"internal_target","title":"Monitor automatic certificate rotation (December 2026)","action":"Observe Cloudflare Universal SSL automatic renewals and track GTS WE1 intermediate rotation without altering DNS or SSL settings."},{"id":"review-cloudflare-progress","date":"2027-01-15","kind":"internal_target","title":"Review Cloudflare published migration progress","action":"Verify Cloudflare and Google Trust Services public status on WE1 replacement across Free-plan Universal SSL zones."},{"id":"escalate-unresolved-we1","date":"2027-02-01","kind":"internal_target","title":"Escalate unresolved WE1 exposure and establish verified remediation path","action":"For any zones still on WE1, validate supported Free-plan vs targeted Advanced Certificate Manager options; do not toggle Universal SSL or modify CAA records blindly."},{"id":"internal-remediation-target","date":"2027-02-15","kind":"internal_target","title":"Internal remediation target (30 days before Chrome cutoff)","action":"Execute approved remediation for any remaining WE1-exposed endpoints so all production sites chain off non-P-256 CAs."},{"id":"critical-escalation","date":"2027-03-01","kind":"internal_target","title":"Critical escalation for any remaining affected endpoints","action":"Immediate operator intervention required for any endpoint still chaining to an ECDSA P-256 CA ahead of March 15."},{"id":"chrome-enforcement-date","date":"2027-03-15","kind":"confirmed_deadline","title":"Announced Chrome enforcement date","action":"Chrome stops trusting TLS certificates chaining to ECDSA P-256 CA keys regardless of issuance date; SC-081v3 100-day cap and serverAuth-only EKU take effect."}]', '2026-12-04T00:00:00.000Z', 'system:migration');

-- Seed verified versioned policy registry (2026-12-04.1).
INSERT OR IGNORE INTO tls_policies (version, name, verified_at, internal_target_date, rules_json, notes, active, created_at) VALUES (
  '2026-12-04.1',
  'Chrome March 2027 CA & Web PKI Readiness Baseline',
  '2026-12-04T00:00:00.000Z',
  '2027-02-15',
  '[{"id":"chrome-ca-ecdsa-p256-distrust-2027","title":"Chrome distrust of ECDSA P-256 CA keys","kind":"mandatory","enforcement_status":"announced_mandatory","effective_date":"2027-03-15","internal_target_date":"2027-02-15","applies_to":"ca_chain","source_name":"Google Security Blog — Keeping HTTPS Connections Safe in Chrome","source_url":"https://blog.google/security/keeping-https-connections-safe-in-chrome/","published_at":"2026-12-03","verified_at":"2026-12-04","summary":"Starting March 15, 2027 (Chrome 164+), Chrome will stop trusting TLS certificates chaining to any Root or Intermediate CA whose public key uses ECDSA P-256 (secp256r1), regardless of leaf issuance date."},{"id":"cabf-sc081-max-validity-200d-2026","title":"CA/B Forum SC-081v3 200-day maximum leaf validity","kind":"mandatory","enforcement_status":"enforced","effective_date":"2026-03-15","internal_target_date":null,"applies_to":"leaf_certificate","source_name":"CA/Browser Forum Ballot SC-081v3","source_url":"https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/","published_at":"2025-04-11","verified_at":"2026-12-04","summary":"Public TLS server certificates issued on or after March 15, 2026 must not exceed 200 days validity."},{"id":"cabf-sc081-max-validity-100d-2027","title":"CA/B Forum SC-081v3 100-day maximum leaf validity","kind":"mandatory","enforcement_status":"announced_mandatory","effective_date":"2027-03-15","internal_target_date":"2027-02-15","applies_to":"leaf_certificate","source_name":"CA/Browser Forum Ballot SC-081v3","source_url":"https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/","published_at":"2025-04-11","verified_at":"2026-12-04","summary":"Public TLS server certificates issued on or after March 15, 2027 must not exceed 100 days validity (automated renewal required)."},{"id":"chrome-crp18-serverauth-only-eku-2027","title":"Chrome Root Program v1.8 serverAuth-only subscriber EKU","kind":"mandatory","enforcement_status":"announced_mandatory","effective_date":"2027-03-15","internal_target_date":"2027-02-15","applies_to":"leaf_certificate","source_name":"Chrome Root Program Policy, Version 1.8","source_url":"https://googlechrome.github.io/chromerootprogram/crp/policy","published_at":"2026-02-05","verified_at":"2026-12-04","summary":"Subscriber certificates issued on or after March 15, 2027 under Chrome Root Store CAs must include extendedKeyUsage asserting only id-kp-serverAuth (no dual-use clientAuth)."},{"id":"chrome-advisory-leaf-cnsa1-pqc-2026","title":"CNSA 1.0 server key & RFC 10024 hybrid ML-KEM recommendation","kind":"recommendation","enforcement_status":"recommendation","effective_date":"2026-12-03","internal_target_date":null,"applies_to":"leaf_and_transport","source_name":"Google Security Blog & IETF RFC 10024","source_url":"https://datatracker.ietf.org/doc/rfc10024/","published_at":"2026-12-03","verified_at":"2026-12-04","summary":"Google and Let''s Encrypt strongly recommend migrating subscriber keys away from ECDSA P-256 (to P-384 or RSA-3072+) and enabling hybrid ML-KEM key agreement (X25519MLKEM768). Advisory only; does not cause noncompliance."},{"id":"chrome-cqrp-mtc-readiness-2027","title":"Merkle Tree Certificates (MTC) post-quantum authentication track","kind":"experimental","enforcement_status":"experimental","effective_date":"2027-03-01","internal_target_date":null,"applies_to":"authentication","source_name":"IETF draft-ietf-plants-merkle-tree-certs-09 & Chrome CQRP Draft v0.4.0","source_url":"https://datatracker.ietf.org/doc/draft-ietf-plants-merkle-tree-certs/","published_at":"2026-12-02","verified_at":"2026-12-04","summary":"Post-quantum Web PKI authentication via Merkle Tree Certificates is in active IETF PLANTS standardization and Chrome opt-in testing, targeting early 2027 production rollout. Absence of MTCs is never classified as noncompliant."}]',
  'Independently verified against primary sources on 2026-12-04. Distinguishes mandatory CA/leaf policies from CNSA 1.0 recommendations and experimental MTC timelines.',
  1,
  '2026-12-04T00:00:00.000Z'
);

-- Seed curated provider intelligence & milestones (verified 2026-12-04).
INSERT OR IGNORE INTO tls_provider_intel (
  id, provider, category, title, published_at, effective_date, source_url, summary,
  affected_technologies_json, portfolio_applicability, capability_state, confidence,
  verified_at, recommended_action, active, updated_at
) VALUES
  (
    'google-chrome-p256-ca-2027', 'Google Chrome', 'browser_policy',
    'Chrome stops trusting ECDSA P-256 CA keys on March 15, 2027',
    '2026-12-03', '2027-03-15',
    'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
    'Starting March 15, 2027, Chrome displays a full-page security interstitial for any site whose TLS certificate chains to an intermediate or root CA using an ECDSA P-256 (secp256r1) key, regardless of issuance date. Server/subscriber P-256 keys are strongly encouraged to migrate but are not distrusted by this rule.',
    '["ECDSA P-256 CA","GTS WE1","Chrome Root Store"]',
    'High — baseline probe on 2026-12-04 found 27 Cloudflare-proxied custom domains (Free Website Universal SSL) currently chaining to Google Trust Services intermediate WE1 (ECDSA P-256).',
    'mandatory_deadline', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Follow escalation schedule: monitor automatic rotation in Dec 2026, review Cloudflare progress on 2027-01-15, escalate unresolved exposure on 2027-02-01 (Free Universal SSL does not offer dashboard CA selection; do not toggle Universal SSL or alter CAA records blindly), target resolution by 2027-02-15, critical escalation 2027-03-01.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'chrome-root-policy-1-8-2027', 'Chrome Root Program', 'browser_policy',
    'Chrome Root Program Policy v1.8: serverAuth-only EKU & automation effective March 15, 2027',
    '2026-02-05', '2027-03-15',
    'https://googlechrome.github.io/chromerootprogram/crp/policy',
    'Subscriber certificates issued on or after March 15, 2027 under Chrome-trusted roots must only assert id-kp-serverAuth EKU (ending dual-use serverAuth+clientAuth). Subordinate CAs must also integrate automated renewal (ACME/ARI).',
    '["X.509 EKU","ACME","ARI","Chrome Root Store"]',
    'Applies to all publicly trusted portfolio endpoints; verified managed certificates on Cloudflare and Let''s Encrypt already use automated issuance.',
    'mandatory_deadline', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Continuously verify leaf EKU contains only id-kp-serverAuth and automated renewals stay healthy.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'cabf-sc081v3-validity-100d', 'CA/Browser Forum', 'browser_policy',
    'Ballot SC-081v3: 100-day maximum certificate validity (March 15, 2027) and 47-day cap (March 15, 2029)',
    '2025-04-11', '2027-03-15',
    'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/',
    'Phased reduction of maximum TLS subscriber certificate validity: 200 days (enforced March 15, 2026), 100 days (effective March 15, 2027), and 47 days (effective March 15, 2029).',
    '["X.509 Validity","TLS Lifecycle"]',
    'Applies to all portfolio endpoints. Current Cloudflare and Let''s Encrypt certificates are already ~90 days.',
    'mandatory_deadline', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Ensure automated renewals remain active and alert if any observed leaf exceeds 100 days.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'cloudflare-project-quantum-leap', 'Cloudflare', 'hosting_provider',
    'Project Quantum Leap: Cloudflare accelerates full post-quantum roadmap to 2027',
    '2026-12-03', '2027-03-31',
    'https://blog.cloudflare.com/project-quantum-leap/',
    'Cloudflare pulled its full post-quantum completion target from 2029 to 2027. Milestones: end-2026 internal CA PQ support, Q1 2027 ready to issue free PQ Merkle Tree Certificates, Q2 2027 PQ JWT/TLS/SSH interfaces, end-2027 full PQ across products. Visitor-to-Cloudflare X25519MLKEM768 is already deployed by default.',
    '["X25519MLKEM768","MTC","Cloudflare Edge SSL"]',
    'Directly covers 39 Cloudflare-hosted/proxied endpoints (Workers, Pages, R2 custom domains, Universal SSL).',
    'scheduled', 'provider_commitment', '2026-12-04T00:00:00.000Z',
    'Distinguish deployed hybrid key exchange (already independently verified) from scheduled Q1 2027 MTC issuance; do not mark MTCs adopted until verified on the wire.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'cloudflare-pq-ca-mtcs', 'Cloudflare', 'ca_plan',
    'Cloudflare building a public Post-Quantum Certificate Authority with Merkle Tree Certificates',
    '2026-09-24', '2027-03-31',
    'https://blog.cloudflare.com/pq-ca-with-mtcs/',
    'Cloudflare announced its own public CA supporting free standard Merkle Tree Certificate issuance, targeting early 2027 inclusion in Chrome''s Quantum-resistant Root Store.',
    '["MTC","Cloudflare CA","Chrome CQRP"]',
    'Potentially serves all proxied Cloudflare portfolio domains once Chrome CQRP enters production.',
    'announced', 'provider_commitment', '2026-12-04T00:00:00.000Z',
    'Monitor Chrome CQRP production launch and upgrade probe stack when PLANTS MTC wire verification is supported.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'letsencrypt-crypto-2026-12-03', 'Let''s Encrypt', 'ca_plan',
    'Let''s Encrypt cryptographic algorithm plans: P-384 ECDSA CAs, RSA intermediate review, ML-DSA MTCs targeting early Feb 2027',
    '2026-12-03', '2027-02-15',
    'https://letsencrypt.org/2026/12/03/crypto-algorithms.html',
    'Let''s Encrypt confirmed its ECDSA roots and intermediates already use P-384 (unaffected by Chrome''s P-256 CA distrust). RSA roots are 4096-bit and RSA intermediates are currently 2048-bit (may upgrade to 3072/4096-bit). Recommends P-384 ECDSA or RSA-3072 leaf keys and aims for ML-DSA Merkle Tree Certificates GA in early February 2027.',
    '["ECDSA P-384","RSA-2048","ML-DSA","MTC","ACME"]',
    'Covers GitHub Pages (YR1 RSA-2048 intermediate) and Cloudflare Let''s Encrypt endpoints (YE1/YE2 P-384 intermediates).',
    'scheduled', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'No action required for March 15, 2027 P-256 CA rule; track Let''s Encrypt RSA intermediate upgrade and Feb 2027 MTC availability.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'letsencrypt-pq-certs-2026-06', 'Let''s Encrypt', 'ca_plan',
    'A Post-Quantum Future for Let''s Encrypt via Merkle Tree Certificates',
    '2026-06-03', NULL,
    'https://letsencrypt.org/2026/06/03/pq-certs',
    'Explains why classical X.509 ML-DSA chains exceed 10 KB per handshake and degrade reliability, committing Let''s Encrypt to Merkle Tree Certificates for post-quantum Web PKI authentication.',
    '["ML-DSA","MTC","Web PKI"]',
    'Background architecture for Let''s Encrypt endpoints across Cloudflare and GitHub Pages.',
    'announced', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Informational reference; no immediate operator action.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'gts-we1-p256-exposure', 'Google Trust Services', 'ca_plan',
    'Google Trust Services WE1 intermediate currently uses ECDSA P-256 key',
    '2026-12-03', '2027-03-15',
    'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
    'Live portfolio probes confirm Cloudflare Universal SSL (Free Website plans) currently issues certificates for 27 portfolio endpoints chaining through Google Trust Services intermediate WE1 (ec/prime256v1) to GTS Root R4 (P-384). Chrome stated it has communicated with all impacted CAs ahead of the March 15, 2027 cutoff.',
    '["GTS WE1","GTS Root R4","ECDSA P-256 CA"]',
    'Critical — affects 27 active custom domains including cflab.aismallbizguru.com, analytics.aismallbizguru.com, elasticbanana.com, birdahead.com, cheapseggs.com, deepcuts.hankmarquardt.com, and others.',
    'announced', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Monitor daily scans for automatic intermediate rotation off WE1. Follow the Dec 2026 -> Jan 15 -> Feb 1 -> Feb 15 -> Mar 1 escalation schedule; do not toggle Universal SSL or modify CAA records.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'github-pages-https-tls', 'GitHub Pages', 'hosting_provider',
    'GitHub Pages automated HTTPS provisioning via Let''s Encrypt (RSA-2048 / Fastly edge)',
    '2026-12-04', NULL,
    'https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https',
    'GitHub Pages automatically provisions HTTPS certificates via Let''s Encrypt for github.io and custom domains without user-selectable key algorithms. Baseline probes verified RSA-2048 leaf + Let''s Encrypt YR1 (RSA-2048) + X25519MLKEM768 hybrid key exchange on Fastly edge.',
    '["GitHub Pages","Let''s Encrypt YR1","X25519MLKEM768"]',
    'Covers hmarquardt.github.io (11+ apps), tophatferals.com, www.tophatferals.com, and stale CNAME karengpt.site.',
    'verified', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Compliant with March 15, 2027 P-256 CA distrust. Review potentially retired asset karengpt.site with operator before altering DNS or GitHub Pages settings.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'ietf-rfc10024-hybrid-mlkem', 'IETF TLS WG', 'standard',
    'RFC 10024: Post-Quantum Traditional (PQ/T) Hybrid Key Agreement Mechanisms for TLS 1.3',
    '2026-08-10', '2026-08-10',
    'https://datatracker.ietf.org/doc/rfc10024/',
    'Proposed Standard (formerly draft-ietf-tls-ecdhe-mlkem) defining X25519MLKEM768, SecP256r1MLKEM768, and SecP384r1MLKEM1024 for TLS 1.3 hybrid post-quantum key exchange.',
    '["TLS 1.3","X25519MLKEM768","ML-KEM"]',
    'Directly testable and verified active on all 42 reachable endpoints in the 2026-12-04 baseline.',
    'verified', 'verified_primary', '2026-12-04T00:00:00.000Z',
    'Monitor continuously and alert immediately if any endpoint regresses from verified hybrid PQ key exchange.',
    1, '2026-12-04T00:00:00.000Z'
  ),
  (
    'ietf-plants-mtc-draft-09', 'IETF PLANTS WG', 'standard',
    'draft-ietf-plants-merkle-tree-certs-09 & Chrome CQRP Draft v0.4.0',
    '2026-12-02', NULL,
    'https://datatracker.ietf.org/doc/draft-ietf-plants-merkle-tree-certs/',
    'Active Standards Track Internet-Draft (updated Dec 2, 2026) specifying Merkle Tree Certificates for compact post-quantum Web PKI authentication. Chrome Quantum-resistant Root Program Policy v0.4.0 [DRAFT] (Oct 28, 2026) provides an opt-in testing root store ahead of early 2027 production launch.',
    '["MTC","ML-DSA","PLANTS WG","Chrome CQRP"]',
    'Experimental ecosystem track; standard OpenSSL/Node TLS clients do not yet negotiate PLANTS MTC wire extensions.',
    'experimental', 'draft_standard', '2026-12-04T00:00:00.000Z',
    'Report MTC capability honestly as probe_insufficient until an MTC-capable TLS probe client is available.',
    1, '2026-12-04T00:00:00.000Z'
  );

-- Seed discovered public-facing portfolio inventory (verified read-only 2026-12-04).
-- Deduplicated by (hostname, port); multi-app shared hosts preserve all app relationships.
INSERT OR IGNORE INTO tls_endpoints (
  id, hostname, port, provider, ownership, discovery_source, applications_json,
  proxy_status, monitoring_eligible, eligibility_reason, active, last_verified_at, notes, created_at, updated_at
) VALUES
  ('aismallbizguru.com:443', 'aismallbizguru.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,gsc,github-repos', '["AI Small Business Guru"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Primary site (aismallbizguru-site Worker).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.aismallbizguru.com:443', 'www.aismallbizguru.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics', '["AI Small Business Guru"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for AI Small Business Guru.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('cflab.aismallbizguru.com:443', 'cflab.aismallbizguru.com', 443, 'cloudflare-workers', 'first-party', 'cflab-wrangler,cflab-console', '["CF Lab","Bitcoin Signals","TLS & Cryptographic Readiness"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Primary CF Lab Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('lab.aismallbizguru.com:443', 'lab.aismallbizguru.com', 443, 'cloudflare-workers', 'first-party', 'cflab-wrangler', '["CF Lab (Legacy Route)"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Legacy zone route forwarded to CF Lab Worker.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('analytics.aismallbizguru.com:443', 'analytics.aismallbizguru.com', 443, 'cloudflare-workers', 'first-party', 'cflab-wrangler,cflab-apps', '["CF Lab Analytics","Analytics Dashboard"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'CF Lab Analytics Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('elasticbanana.com:443', 'elasticbanana.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,gsc,github-repos', '["Elastic Banana"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Elastic Banana primary site.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.elasticbanana.com:443', 'www.elasticbanana.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics', '["Elastic Banana"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Elastic Banana.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('deadreckoning.elasticbanana.com:443', 'deadreckoning.elasticbanana.com', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Dead Reckoning"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Dead Reckoning web custom domain (dead-reckoning-web Worker).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('deadreckoning-artifacts.elasticbanana.com:443', 'deadreckoning-artifacts.elasticbanana.com', 443, 'cloudflare-r2', 'first-party', 'cloudflare-r2', '["Dead Reckoning"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Public R2 custom domain for dead-reckoning-publication bucket.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('birdahead.com:443', 'birdahead.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,gsc,github-repos', '["BirdAhead"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'BirdAhead Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.birdahead.com:443', 'www.birdahead.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,github-repos', '["BirdAhead"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for BirdAhead.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('cheapseggs.com:443', 'cheapseggs.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,github-repos', '["CheapSeggs"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'CheapSeggs Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.cheapseggs.com:443', 'www.cheapseggs.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,github-repos', '["CheapSeggs"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for CheapSeggs.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('turkeyvulturesoftware.com:443', 'turkeyvulturesoftware.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,gsc,github-repos', '["Turkey Vulture Software"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Turkey Vulture Software Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.turkeyvulturesoftware.com:443', 'www.turkeyvulturesoftware.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,github-repos', '["Turkey Vulture Software"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Turkey Vulture Software.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('worthlookingup.com:443', 'worthlookingup.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics,gsc,cloudflare-pages', '["Worth Looking Up"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Worth Looking Up Cloudflare Pages custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.worthlookingup.com:443', 'www.worthlookingup.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics,cloudflare-pages', '["Worth Looking Up"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Worth Looking Up.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('worthlookingup.pages.dev:443', 'worthlookingup.pages.dev', 443, 'cloudflare-pages', 'first-party', 'cloudflare-pages', '["Worth Looking Up"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Cloudflare Pages default hostname.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('roadnaturalist.com:443', 'roadnaturalist.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics,gsc,cloudflare-pages', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Road Naturalist Cloudflare Pages custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.roadnaturalist.com:443', 'www.roadnaturalist.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics,cloudflare-pages', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Road Naturalist.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('roadnaturalist.pages.dev:443', 'roadnaturalist.pages.dev', 443, 'cloudflare-pages', 'first-party', 'cloudflare-pages', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Cloudflare Pages default hostname.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('api.roadnaturalist.com:443', 'api.roadnaturalist.com', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Road Naturalist Investigator Worker API custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('data.roadnaturalist.com:443', 'data.roadnaturalist.com', 443, 'cloudflare-r2', 'first-party', 'cloudflare-r2', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Public R2 custom domain for roadnaturalist-data bucket.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('fruitingforecast.com:443', 'fruitingforecast.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics,gsc,cloudflare-pages', '["Fruiting Forecast"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Fruiting Forecast Cloudflare Pages custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.fruitingforecast.com:443', 'www.fruitingforecast.com', 443, 'cloudflare-pages', 'first-party', 'cflab-analytics', '["Fruiting Forecast"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Fruiting Forecast.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('fruitingforecast.pages.dev:443', 'fruitingforecast.pages.dev', 443, 'cloudflare-pages', 'first-party', 'cloudflare-pages', '["Fruiting Forecast"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Cloudflare Pages default hostname.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('hanksjunkdrawer.com:443', 'hanksjunkdrawer.com', 443, 'cloudflare', 'first-party', 'cloudflare-r2', '["Hank''s Junk Drawer"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Cloudflare-managed apex domain for Junkdrawer.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.hanksjunkdrawer.com:443', 'www.hanksjunkdrawer.com', 443, 'cloudflare', 'first-party', 'cloudflare-r2', '["Hank''s Junk Drawer"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Hank''s Junk Drawer.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('data.hanksjunkdrawer.com:443', 'data.hanksjunkdrawer.com', 443, 'cloudflare-r2', 'first-party', 'cloudflare-r2', '["Fruiting Forecast","Hank''s Junk Drawer"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Public R2 custom domain for fruiting-forecast-data bucket.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('hankmarquardt.com:443', 'hankmarquardt.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,gsc,github-repos,cloudflare-workers-domains', '["Hank Marquardt"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Personal site Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.hankmarquardt.com:443', 'www.hankmarquardt.com', 443, 'cloudflare-workers', 'first-party', 'cflab-analytics,github-repos,cloudflare-workers-domains', '["Hank Marquardt"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Hank Marquardt.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('deepcuts.hankmarquardt.com:443', 'deepcuts.hankmarquardt.com', 443, 'cloudflare-workers', 'first-party', 'cloudflare-workers-domains', '["Deep Cuts"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Deep Cuts Worker custom domain discovered via Cloudflare Workers domains API.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('collectingnichols.com:443', 'collectingnichols.com', 443, 'cloudflare-workers', 'first-party', 'github-repos,cloudflare-workers-domains', '["Collecting Nichols"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Collecting Nichols Worker custom domain.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('tophatferals.com:443', 'tophatferals.com', 443, 'github-pages', 'first-party', 'cflab-analytics,cflab-apps,github-pages', '["Top Hat Ferals"]', 'direct', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'GitHub Pages custom domain (hmarquardt/tophatferals).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('www.tophatferals.com:443', 'www.tophatferals.com', 443, 'github-pages', 'first-party', 'cflab-analytics,cflab-apps,github-pages', '["Top Hat Ferals"]', 'direct', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'www alias for Top Hat Ferals on GitHub Pages.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('hmarquardt.github.io:443', 'hmarquardt.github.io', 443, 'github-pages', 'first-party', 'cflab-analytics,cflab-apps,github-pages', '["Hank''s Junk Drawer","JunkStats Dashboard","Wildlife Field Recorder","Top Hat Ferals (Alias)","Barthel","Batsnake","GroupFBMap","Hunt the Karens","QuackViz","Trash Panda Terror","Vibe Asteroids","WebParty"]', 'direct', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Deduplicated shared GitHub Pages hostname serving 12 associated applications.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('karengpt.site:443', 'karengpt.site', 443, 'github-pages', 'first-party', 'github-pages', '["KarenGPT"]', 'unknown', 1, 'potentially_retired_asset', 1, '2026-12-04T00:00:00.000Z', 'Potentially retired asset requiring operator review: configured as GitHub Pages CNAME on hmarquardt/karengpt, DNS returned NXDOMAIN on 2026-12-04. Do not re-register or modify GitHub Pages settings without operator approval.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('aismallbizguru-site.hmarquardt.workers.dev:443', 'aismallbizguru-site.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos,cloudflare-workers-scripts', '["AI Small Business Guru"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint (workers_dev: true).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('browser-party-line-signaling.hmarquardt.workers.dev:443', 'browser-party-line-signaling.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'cloudflare-workers-scripts', '["Browser Party Line"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint discovered via Cloudflare Workers scripts API (workers_dev: true).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('elasticbanana.hmarquardt.workers.dev:443', 'elasticbanana.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos,cloudflare-workers-scripts', '["Elastic Banana"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint (workers_dev: true).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('elasticbanana-preview.hmarquardt.workers.dev:443', 'elasticbanana-preview.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'cloudflare-workers-scripts', '["Elastic Banana (Preview)"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'Preview Worker workers.dev endpoint discovered via Cloudflare Workers scripts API.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('hankmarquardt.hmarquardt.workers.dev:443', 'hankmarquardt.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Hank Marquardt"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint (workers_dev: true in wrangler.json).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('turkey-vulture-software.hmarquardt.workers.dev:443', 'turkey-vulture-software.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Turkey Vulture Software"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint (workers_dev: true in wrangler.json).', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('dead-reckoning-web.hmarquardt.workers.dev:443', 'dead-reckoning-web.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Dead Reckoning"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint for Dead Reckoning web Worker.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('dead-reckoning-forecast.hmarquardt.workers.dev:443', 'dead-reckoning-forecast.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Dead Reckoning"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint for Dead Reckoning forecast Worker.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('dead-reckoning-ingest.hmarquardt.workers.dev:443', 'dead-reckoning-ingest.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Dead Reckoning"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev endpoint for Dead Reckoning ingest Worker.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  ('roadnaturalist-investigator.hmarquardt.workers.dev:443', 'roadnaturalist-investigator.hmarquardt.workers.dev', 443, 'cloudflare-workers', 'first-party', 'github-repos', '["Road Naturalist"]', 'proxied', 1, NULL, 1, '2026-12-04T00:00:00.000Z', 'workers.dev smoke endpoint for Road Naturalist Investigator Worker.', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

-- Register TLS & Cryptographic Readiness in the operations console metadata.
INSERT OR IGNORE INTO console_services (id, name, kind, status, description, worker, base_url, dashboard_path, updated_at) VALUES
  ('tls-readiness', 'TLS & Cryptographic Readiness', 'admin-console', 'active', 'Permanent TLS, browser certificate policy, post-quantum key exchange, and Merkle Tree Certificate observability across the public portfolio.', 'cflab', 'https://cflab.aismallbizguru.com', '/tls-readiness', '2026-12-04T00:00:00.000Z');

INSERT OR IGNORE INTO console_endpoints (id, service_id, method, path, access, summary) VALUES
  ('tls-page', 'tls-readiness', 'GET', '/tls-readiness', 'administrator', 'TLS & Cryptographic Readiness dashboard shell; loads all data via authenticated admin APIs.'),
  ('tls-summary', 'tls-readiness', 'GET', '/api/admin/tls/summary', 'administrator', 'Executive summary, probe health, deadlines, and coverage denominators.'),
  ('tls-endpoints', 'tls-readiness', 'GET', '/api/admin/tls/endpoints', 'administrator', 'Filterable, sortable endpoint inventory with latest observations and verdicts.'),
  ('tls-endpoint-detail', 'tls-readiness', 'GET', '/api/admin/tls/endpoints/:id', 'administrator', 'Complete presented/validated certificate chains, rule evidence, and change history.'),
  ('tls-trends', 'tls-readiness', 'GET', '/api/admin/tls/trends', 'administrator', 'Daily historical compliance, PQ adoption, and CA distribution trends.'),
  ('tls-intel', 'tls-readiness', 'GET', '/api/admin/tls/intel', 'administrator', 'Curated provider intelligence, standards status, and migration timeline.'),
  ('tls-rescan', 'tls-readiness', 'POST', '/api/admin/tls/rescan', 'administrator', 'Rate-limited, audited on-demand rescan request.'),
  ('tls-export', 'tls-readiness', 'GET', '/api/admin/tls/export', 'administrator', 'Authenticated JSON or CSV portfolio export.'),
  ('tls-probe-targets', 'tls-readiness', 'GET', '/api/tls/targets', 'machine-token', 'Scoped probe target list for external TLS inspection runners.'),
  ('tls-probe-ingest', 'tls-readiness', 'POST', '/api/tls/ingest', 'machine-token', 'Idempotent authenticated ingestion of normalized TLS probe runs.'),
  ('tls-intel-ingest', 'tls-readiness', 'POST', '/api/tls/intel/ingest', 'machine-token', 'Deduplicated ingestion of authoritative provider intelligence into the human review queue.');

INSERT OR IGNORE INTO console_jobs (id, service_id, name, schedule, schedule_timezone, description, history_source, history_key, stale_after_minutes, active) VALUES
  ('tls-observatory-scan', 'tls-readiness', 'TLS & Cryptographic Readiness daily scan', '23 5 * * *', 'UTC', 'Scheduled GitHub Actions TLS probe scanning all eligible public portfolio endpoints and submitting normalized observations to CF Lab.', 'external-workflow', NULL, 2160, 1),
  ('tls-intel-monitor', 'tls-readiness', 'TLS provider intelligence monitor', '11 6 * * *', 'UTC', 'Scheduled GitHub Actions provider intelligence review (weekly normally, daily in final 30 days before enforcement deadlines). Never auto-mutates compliance rules.', 'external-workflow', NULL, 11520, 1);
