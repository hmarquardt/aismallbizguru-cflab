// Idempotent D1 persistence for TLS probe runs, deduplicated certificates/chains,
// timestamped observations, and daily portfolio summary rollups.

import { hashToken } from '../shared/crypto';
import { ApiError } from '../http';
import { evaluateObservation } from './compliance';
import { BUILTIN_POLICY, DEFAULT_THRESHOLDS } from './policy';
import type {
  ComplianceThresholds,
  EndpointRow,
  NormalizedCertificate,
  PolicyDefinition,
  ProbeObservationInput,
  ProbeRunSubmission,
} from './types';

const MAX_OBSERVATIONS_PER_RUN = 500;
const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export function normalizeEndpointId(hostname: string, port = 443): string {
  const cleanHost = hostname.trim().toLowerCase();
  if (!HOSTNAME_RE.test(cleanHost)) {
    throw new ApiError(400, 'invalid_hostname', `Invalid hostname: ${hostname}`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ApiError(400, 'invalid_port', `Invalid port: ${port}`);
  }
  return `${cleanHost}:${port}`;
}

export async function loadActivePolicy(db: D1Database): Promise<PolicyDefinition> {
  const row = await db.prepare(
    'SELECT version, name, verified_at, internal_target_date, rules_json, notes, active FROM tls_policies WHERE active = 1 ORDER BY verified_at DESC, version DESC LIMIT 1',
  ).first<{
    version: string; name: string; verified_at: string; internal_target_date: string | null;
    rules_json: string; notes: string | null; active: number;
  }>();
  if (!row) return BUILTIN_POLICY;
  try {
    const parsed = JSON.parse(row.rules_json);
    if (!Array.isArray(parsed)) return BUILTIN_POLICY;
    return {
      version: row.version,
      name: row.name,
      verified_at: row.verified_at,
      internal_target_date: row.internal_target_date,
      rules: parsed,
      notes: row.notes,
      active: !!row.active,
    };
  } catch {
    return BUILTIN_POLICY;
  }
}

export async function loadThresholds(db: D1Database): Promise<ComplianceThresholds> {
  const row = await db.prepare("SELECT value_json FROM tls_settings WHERE key = 'thresholds'")
    .first<{ value_json: string }>();
  if (!row) return { ...DEFAULT_THRESHOLDS };
  try {
    const parsed = JSON.parse(row.value_json);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_THRESHOLDS };
    return { ...DEFAULT_THRESHOLDS, ...(parsed as Partial<ComplianceThresholds>) };
  } catch {
    return { ...DEFAULT_THRESHOLDS };
  }
}

async function upsertCertificate(db: D1Database, cert: NormalizedCertificate, seenAt: string): Promise<void> {
  await db.prepare(
    `INSERT INTO tls_certificates (
       fingerprint_sha256, subject_cn, subject_o, subject_dn, issuer_cn, issuer_o, issuer_dn,
       serial_number, not_before, not_after, validity_days, is_ca, is_self_signed,
       public_key_algorithm, public_key_curve, public_key_bits, signature_algorithm,
       san_json, eku_json, sct_count, sct_json, first_seen_at, last_seen_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(fingerprint_sha256) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  ).bind(
    cert.fingerprint_sha256,
    cert.subject_cn ?? null,
    cert.subject_o ?? null,
    cert.subject_dn || '',
    cert.issuer_cn ?? null,
    cert.issuer_o ?? null,
    cert.issuer_dn || '',
    cert.serial_number ?? null,
    cert.not_before,
    cert.not_after,
    Number.isFinite(cert.validity_days) ? cert.validity_days : 0,
    cert.is_ca ? 1 : 0,
    cert.is_self_signed ? 1 : 0,
    cert.public_key_algorithm || 'UNKNOWN',
    cert.public_key_curve ?? null,
    cert.public_key_bits ?? null,
    cert.signature_algorithm || 'unknown',
    JSON.stringify(cert.san ?? []),
    JSON.stringify(cert.eku ?? []),
    Number(cert.sct_count ?? 0),
    JSON.stringify(cert.scts ?? []),
    seenAt,
    seenAt,
  ).run();
}

async function upsertChain(
  db: D1Database,
  chainKind: 'presented' | 'validated' | 'alternate',
  certs: NormalizedCertificate[],
  seenAt: string,
): Promise<string | null> {
  if (!certs.length) return null;
  for (const cert of certs) {
    await upsertCertificate(db, cert, seenAt);
  }
  const fingerprints = certs.map(c => c.fingerprint_sha256);
  const chainFp = await hashToken(`${chainKind}:${fingerprints.join(',')}`);
  const leaf = certs[0]!;
  const issuer = certs[1] ?? null;
  const anchor = certs[certs.length - 1]!;
  const issuerName = issuer
    ? `${issuer.issuer_o || issuer.subject_o || ''} ${issuer.subject_cn || ''}`.trim()
    : (leaf.issuer_o || leaf.issuer_cn || null);

  await db.prepare(
    `INSERT OR IGNORE INTO tls_chains (
       chain_fingerprint, chain_kind, leaf_fingerprint, issuer_ca_name,
       trust_anchor_cn, trust_anchor_fingerprint, length, fingerprints_json, first_seen_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    chainFp,
    chainKind,
    leaf.fingerprint_sha256,
    issuerName,
    anchor.subject_cn ?? anchor.subject_o ?? null,
    anchor.fingerprint_sha256,
    certs.length,
    JSON.stringify(fingerprints),
    seenAt,
  ).run();
  return chainFp;
}

export function validateRunSubmission(body: unknown): ProbeRunSubmission {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_payload', 'Probe submission must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  const runId = typeof raw.run_id === 'string' ? raw.run_id.trim() : '';
  const probeLocation = typeof raw.probe_location === 'string' ? raw.probe_location.trim() : '';
  const probeVersion = typeof raw.probe_version === 'string' ? raw.probe_version.trim() : '';
  const startedAt = typeof raw.started_at === 'string' ? raw.started_at.trim() : '';
  const trigger = raw.trigger;
  if (!runId || runId.length > 128) throw new ApiError(400, 'invalid_payload', 'run_id is required (1-128 chars)');
  if (!probeLocation || probeLocation.length > 80) throw new ApiError(400, 'invalid_payload', 'probe_location is required');
  if (!probeVersion || probeVersion.length > 40) throw new ApiError(400, 'invalid_payload', 'probe_version is required');
  if (!startedAt || Number.isNaN(Date.parse(startedAt))) throw new ApiError(400, 'invalid_payload', 'started_at must be an ISO timestamp');
  if (trigger !== 'scheduled' && trigger !== 'manual' && trigger !== 'ci' && trigger !== 'local') {
    throw new ApiError(400, 'invalid_payload', 'trigger must be scheduled, manual, ci, or local');
  }
  if (!Array.isArray(raw.observations)) {
    throw new ApiError(400, 'invalid_payload', 'observations must be an array');
  }
  if (raw.observations.length > MAX_OBSERVATIONS_PER_RUN) {
    throw new ApiError(400, 'invalid_payload', `observations exceeds maximum batch size of ${MAX_OBSERVATIONS_PER_RUN}`);
  }
  const caps = (raw.capabilities && typeof raw.capabilities === 'object' && !Array.isArray(raw.capabilities))
    ? raw.capabilities as ProbeRunSubmission['capabilities']
    : {
      probe_version: probeVersion,
      supports_pq_kex_probe: false,
      supports_pq_auth_x509_inspection: true,
      supports_mtc_handshake: false,
    };

  return {
    run_id: runId,
    probe_location: probeLocation,
    probe_version: probeVersion,
    node_version: typeof raw.node_version === 'string' ? raw.node_version : null,
    openssl_version: typeof raw.openssl_version === 'string' ? raw.openssl_version : null,
    capabilities: caps,
    trigger,
    started_at: startedAt,
    finished_at: typeof raw.finished_at === 'string' ? raw.finished_at : null,
    detail: typeof raw.detail === 'string' ? raw.detail.slice(0, 500) : null,
    observations: raw.observations as ProbeObservationInput[],
  };
}

export interface IngestResult {
  run_id: string;
  policy_version: string;
  observations_ingested: number;
  observations_skipped: number;
  unknown_endpoints_registered: number;
  summary_day: string;
}

export async function ingestProbeRun(
  db: D1Database,
  submission: ProbeRunSubmission,
  options: { now?: Date } = {},
): Promise<IngestResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const policy = await loadActivePolicy(db);
  const thresholds = await loadThresholds(db);

  // Ensure policy row exists (important for isolated test DBs with minimal seeds).
  await db.prepare(
    `INSERT OR IGNORE INTO tls_policies (version, name, verified_at, internal_target_date, rules_json, notes, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
  ).bind(
    policy.version,
    policy.name,
    policy.verified_at,
    policy.internal_target_date,
    JSON.stringify(policy.rules),
    policy.notes,
    nowIso,
  ).run();

  const total = submission.observations.length;
  const succeeded = submission.observations.filter(o => o.dns_ok && o.tls_ok).length;
  const failed = total - succeeded;
  const runStatus = total === 0 ? 'failed' : failed === 0 ? 'ok' : succeeded > 0 ? 'partial' : 'failed';

  await db.prepare(
    `INSERT OR IGNORE INTO tls_probe_runs (
       id, probe_location, probe_version, node_version, openssl_version,
       capabilities_json, trigger, started_at, finished_at, status,
       targets_total, targets_succeeded, targets_failed, detail, ingested_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    submission.run_id,
    submission.probe_location,
    submission.probe_version,
    submission.node_version ?? null,
    submission.openssl_version ?? null,
    JSON.stringify(submission.capabilities),
    submission.trigger,
    submission.started_at,
    submission.finished_at ?? nowIso,
    runStatus,
    total,
    succeeded,
    failed,
    submission.detail ?? null,
    nowIso,
  ).run();

  const existingEndpoints = await db.prepare('SELECT * FROM tls_endpoints').all<EndpointRow>();
  const endpointMap = new Map<string, EndpointRow>();
  for (const row of existingEndpoints.results) endpointMap.set(row.id, row);

  let ingested = 0;
  let skipped = 0;
  let unknownRegistered = 0;

  for (const rawObs of submission.observations) {
    const port = Number(rawObs.port ?? 443);
    const endpointId = normalizeEndpointId(rawObs.hostname, port);
    const hostname = rawObs.hostname.trim().toLowerCase();
    const observedAt = rawObs.observed_at && !Number.isNaN(Date.parse(rawObs.observed_at))
      ? rawObs.observed_at
      : submission.started_at;
    const probeLocation = (rawObs.probe_location || submission.probe_location).trim();
    const probeVersion = (rawObs.probe_version || submission.probe_version).trim();

    let endpoint = endpointMap.get(endpointId);
    if (!endpoint) {
      // Probe ingest may register a previously unseen hostname, but it can never
      // touch an existing endpoint's lifecycle state: discovering a hostname again
      // must not silently reactivate a paused or retired endpoint.
      await db.prepare(
        `INSERT OR IGNORE INTO tls_endpoints (
           id, hostname, port, provider, ownership, discovery_source, applications_json,
           proxy_status, monitoring_eligible, lifecycle_state, active, last_verified_at, created_at, updated_at
         ) VALUES (?, ?, ?, 'unknown', 'first-party', 'probe-submission', '[]', 'unknown', 1, 'active', 1, ?, ?, ?)`,
      ).bind(endpointId, hostname, port, observedAt, nowIso, nowIso).run();
      unknownRegistered += 1;
      endpoint = {
        id: endpointId, hostname, port, provider: 'unknown', ownership: 'first-party',
        discovery_source: 'probe-submission', applications_json: '[]', proxy_status: 'unknown',
        monitoring_eligible: 1, eligibility_reason: null,
        lifecycle_state: 'active', lifecycle_reason: null, lifecycle_changed_at: null, lifecycle_changed_by: null,
        active: 1,
        last_verified_at: observedAt, notes: null, created_at: nowIso, updated_at: nowIso,
      };
      endpointMap.set(endpointId, endpoint);
    }

    // Deduplicate immutable certificates and chains
    const presented = Array.isArray(rawObs.presented_chain) ? rawObs.presented_chain : [];
    const validated = Array.isArray(rawObs.validated_chain) ? rawObs.validated_chain : [];
    const alternates = Array.isArray(rawObs.alternate_chains) ? rawObs.alternate_chains : [];

    const presentedFp = await upsertChain(db, 'presented', presented, observedAt);
    const validatedFp = await upsertChain(db, 'validated', validated, observedAt);
    const altRefs: { probe_label: string; sigalgs_offered: string; chain_valid: boolean; authorization_error: string | null; chain_fingerprint: string | null }[] = [];
    for (const alt of alternates) {
      const altFp = await upsertChain(db, 'alternate', alt.chain ?? [], observedAt);
      altRefs.push({
        probe_label: alt.probe_label,
        sigalgs_offered: alt.sigalgs_offered,
        chain_valid: Boolean(alt.chain_valid),
        authorization_error: alt.authorization_error ?? null,
        chain_fingerprint: altFp,
      });
    }

    const obsForEval: ProbeObservationInput = {
      ...rawObs,
      endpoint_id: endpointId,
      hostname,
      port,
      observed_at: observedAt,
      probe_location: probeLocation,
      probe_version: probeVersion,
      presented_chain: presented,
      validated_chain: validated,
      alternate_chains: alternates,
      capabilities: rawObs.capabilities ?? submission.capabilities,
    };

    const assessment = evaluateObservation(obsForEval, {
      policy,
      thresholds,
      now: new Date(observedAt),
      monitoringEligible: endpoint.monitoring_eligible === 1,
    });

    const leafFp = validated[0]?.fingerprint_sha256 ?? presented[0]?.fingerprint_sha256 ?? null;
    const obsId = crypto.randomUUID();
    const res = await db.prepare(
      `INSERT OR IGNORE INTO tls_observations (
         id, run_id, endpoint_id, observed_at, probe_location, probe_version, policy_version,
         dns_ok, ipv4_available, ipv6_available, dns_error, tls_ok, tls_error,
         tls_version, supported_tls_versions_json, cipher_suite, key_exchange_group,
         hostname_valid, chain_valid, authorization_error,
         leaf_fingerprint, presented_chain_fp, validated_chain_fp, alternate_chains_json,
         issuing_ca, leaf_not_after, days_until_expiry, sct_count,
         validity_status, policy_status, pq_kex_status, pq_auth_status, mtc_status,
         assessment_json, raw_capabilities_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      obsId,
      submission.run_id,
      endpointId,
      observedAt,
      probeLocation,
      probeVersion,
      assessment.policy_version,
      rawObs.dns_ok ? 1 : 0,
      rawObs.ipv4_available ? 1 : 0,
      rawObs.ipv6_available ? 1 : 0,
      rawObs.dns_error ?? null,
      rawObs.tls_ok ? 1 : 0,
      rawObs.tls_error ?? null,
      rawObs.tls_version ?? null,
      JSON.stringify(rawObs.supported_tls_versions ?? []),
      rawObs.cipher_suite ?? null,
      rawObs.key_exchange_group ?? null,
      rawObs.hostname_valid === null || rawObs.hostname_valid === undefined ? null : (rawObs.hostname_valid ? 1 : 0),
      rawObs.chain_valid === null || rawObs.chain_valid === undefined ? null : (rawObs.chain_valid ? 1 : 0),
      rawObs.authorization_error ?? null,
      leafFp,
      presentedFp,
      validatedFp,
      JSON.stringify(altRefs),
      assessment.issuing_ca,
      assessment.leaf_not_after,
      assessment.days_until_expiry,
      assessment.sct_count,
      assessment.validity_status,
      assessment.policy_status,
      assessment.pq_kex_status,
      assessment.pq_auth_status,
      assessment.mtc_status,
      JSON.stringify(assessment),
      JSON.stringify(obsForEval.capabilities ?? submission.capabilities),
    ).run();

    if (Number(res.meta.changes ?? 0) > 0) {
      ingested += 1;
    } else {
      skipped += 1;
    }
  }

  const summaryDay = submission.started_at.slice(0, 10);
  await rebuildDailySummary(db, summaryDay, policy.version, nowIso);

  return {
    run_id: submission.run_id,
    policy_version: policy.version,
    observations_ingested: ingested,
    observations_skipped: skipped,
    unknown_endpoints_registered: unknownRegistered,
    summary_day: summaryDay,
  };
}

// Rebuilds the daily portfolio rollup for `summaryDay` from each eligible
// endpoint's latest observation on or before the end of that day.
export async function rebuildDailySummary(
  db: D1Database,
  summaryDay: string,
  policyVersion: string,
  nowIso = new Date().toISOString(),
): Promise<void> {
  const dayCutoff = `${summaryDay}T23:59:59.999Z`;
  const endpoints = await db.prepare(
    'SELECT id FROM tls_endpoints WHERE active = 1 AND monitoring_eligible = 1',
  ).all<{ id: string }>();

  const latestRows = await db.prepare(
    `SELECT o.endpoint_id, o.validity_status, o.policy_status, o.pq_kex_status,
            o.pq_auth_status, o.mtc_status, o.issuing_ca
     FROM tls_observations o
     JOIN (
       SELECT endpoint_id, MAX(observed_at) AS max_at
       FROM tls_observations
       WHERE observed_at <= ?
       GROUP BY endpoint_id
     ) latest ON latest.endpoint_id = o.endpoint_id AND latest.max_at = o.observed_at`,
  ).bind(dayCutoff).all<{
    endpoint_id: string;
    validity_status: string;
    policy_status: string;
    pq_kex_status: string;
    pq_auth_status: string;
    mtc_status: string;
    issuing_ca: string | null;
  }>();

  const byEndpoint = new Map(latestRows.results.map(r => [r.endpoint_id, r]));
  const counts = {
    total_eligible: endpoints.results.length,
    validity_valid: 0, validity_expiring_soon: 0, validity_invalid: 0, validity_unreachable: 0, validity_unverified: 0,
    policy_compliant: 0, policy_at_risk: 0, policy_noncompliant: 0, policy_insufficient: 0,
    pq_kex_verified: 0, pq_kex_classical: 0, pq_kex_unknown: 0,
    pq_auth_verified: 0, pq_auth_classical: 0, pq_auth_unknown: 0,
    mtc_verified: 0, mtc_not_observed: 0, mtc_probe_insufficient: 0, mtc_unknown: 0,
  };
  const caDist: Record<string, number> = {};

  for (const ep of endpoints.results) {
    const obs = byEndpoint.get(ep.id);
    if (!obs) {
      counts.validity_unverified += 1;
      counts.policy_insufficient += 1;
      counts.pq_kex_unknown += 1;
      counts.pq_auth_unknown += 1;
      counts.mtc_unknown += 1;
      continue;
    }
    if (obs.validity_status === 'valid') counts.validity_valid += 1;
    else if (obs.validity_status === 'expiring_soon') counts.validity_expiring_soon += 1;
    else if (obs.validity_status === 'invalid') counts.validity_invalid += 1;
    else if (obs.validity_status === 'unreachable') counts.validity_unreachable += 1;
    else counts.validity_unverified += 1;

    if (obs.policy_status === 'compliant') counts.policy_compliant += 1;
    else if (obs.policy_status === 'at_risk') counts.policy_at_risk += 1;
    else if (obs.policy_status === 'noncompliant') counts.policy_noncompliant += 1;
    else counts.policy_insufficient += 1;

    if (obs.pq_kex_status === 'verified_hybrid_pq') counts.pq_kex_verified += 1;
    else if (obs.pq_kex_status === 'classical_only') counts.pq_kex_classical += 1;
    else counts.pq_kex_unknown += 1;

    if (obs.pq_auth_status === 'verified') counts.pq_auth_verified += 1;
    else if (obs.pq_auth_status === 'classical_only') counts.pq_auth_classical += 1;
    else counts.pq_auth_unknown += 1;

    if (obs.mtc_status === 'verified') counts.mtc_verified += 1;
    else if (obs.mtc_status === 'not_observed') counts.mtc_not_observed += 1;
    else if (obs.mtc_status === 'probe_insufficient') counts.mtc_probe_insufficient += 1;
    else counts.mtc_unknown += 1;

    if (obs.issuing_ca) {
      caDist[obs.issuing_ca] = (caDist[obs.issuing_ca] ?? 0) + 1;
    }
  }

  await db.prepare(
    `INSERT INTO tls_daily_summaries (
       summary_day, policy_version, total_eligible,
       validity_valid, validity_expiring_soon, validity_invalid, validity_unreachable, validity_unverified,
       policy_compliant, policy_at_risk, policy_noncompliant, policy_insufficient,
       pq_kex_verified, pq_kex_classical, pq_kex_unknown,
       pq_auth_verified, pq_auth_classical, pq_auth_unknown,
       mtc_verified, mtc_not_observed, mtc_probe_insufficient, mtc_unknown,
       ca_distribution_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(summary_day) DO UPDATE SET
       policy_version = excluded.policy_version,
       total_eligible = excluded.total_eligible,
       validity_valid = excluded.validity_valid,
       validity_expiring_soon = excluded.validity_expiring_soon,
       validity_invalid = excluded.validity_invalid,
       validity_unreachable = excluded.validity_unreachable,
       validity_unverified = excluded.validity_unverified,
       policy_compliant = excluded.policy_compliant,
       policy_at_risk = excluded.policy_at_risk,
       policy_noncompliant = excluded.policy_noncompliant,
       policy_insufficient = excluded.policy_insufficient,
       pq_kex_verified = excluded.pq_kex_verified,
       pq_kex_classical = excluded.pq_kex_classical,
       pq_kex_unknown = excluded.pq_kex_unknown,
       pq_auth_verified = excluded.pq_auth_verified,
       pq_auth_classical = excluded.pq_auth_classical,
       pq_auth_unknown = excluded.pq_auth_unknown,
       mtc_verified = excluded.mtc_verified,
       mtc_not_observed = excluded.mtc_not_observed,
       mtc_probe_insufficient = excluded.mtc_probe_insufficient,
       mtc_unknown = excluded.mtc_unknown,
       ca_distribution_json = excluded.ca_distribution_json,
       updated_at = excluded.updated_at`,
  ).bind(
    summaryDay, policyVersion, counts.total_eligible,
    counts.validity_valid, counts.validity_expiring_soon, counts.validity_invalid, counts.validity_unreachable, counts.validity_unverified,
    counts.policy_compliant, counts.policy_at_risk, counts.policy_noncompliant, counts.policy_insufficient,
    counts.pq_kex_verified, counts.pq_kex_classical, counts.pq_kex_unknown,
    counts.pq_auth_verified, counts.pq_auth_classical, counts.pq_auth_unknown,
    counts.mtc_verified, counts.mtc_not_observed, counts.mtc_probe_insufficient, counts.mtc_unknown,
    JSON.stringify(caDist), nowIso,
  ).run();
}

// Prunes detailed observations older than `detailed_retention_days`, while always
// preserving the latest observation per endpoint and all `tls_daily_summaries`.
export async function pruneDetailedObservations(db: D1Database, now = new Date()): Promise<number> {
  const thresholds = await loadThresholds(db);
  const cutoff = new Date(now.getTime() - thresholds.detailed_retention_days * 86_400_000).toISOString();
  const res = await db.prepare(
    `DELETE FROM tls_observations
     WHERE observed_at < ?
       AND id NOT IN (
         SELECT o.id FROM tls_observations o
         JOIN (
           SELECT endpoint_id, MAX(observed_at) AS max_at FROM tls_observations GROUP BY endpoint_id
         ) latest ON latest.endpoint_id = o.endpoint_id AND latest.max_at = o.observed_at
       )`,
  ).bind(cutoff).run();
  return Number(res.meta.changes ?? 0);
}
