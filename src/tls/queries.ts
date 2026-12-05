// Read-only dashboard queries, detail views, trends, provider intel, and CSV/JSON exports.

import { MIGRATION_TIMELINE, daysUntilDate } from './policy';
import { loadOperationalMilestones } from './alerts';
import { lifecycleGuidance, lifecycleStateOf } from './lifecycle';
import { loadActivePolicy, loadThresholds } from './storage';
import type { EndpointLifecycleEventRow, EndpointLifecycleState, EndpointRow, NormalizedCertificate, ProviderIntelRow } from './types';

interface LatestObsRow {
  id: string;
  run_id: string;
  endpoint_id: string;
  observed_at: string;
  probe_location: string;
  probe_version: string;
  policy_version: string;
  dns_ok: number;
  ipv4_available: number;
  ipv6_available: number;
  dns_error: string | null;
  tls_ok: number;
  tls_error: string | null;
  tls_version: string | null;
  supported_tls_versions_json: string;
  cipher_suite: string | null;
  key_exchange_group: string | null;
  hostname_valid: number | null;
  chain_valid: number | null;
  authorization_error: string | null;
  leaf_fingerprint: string | null;
  presented_chain_fp: string | null;
  validated_chain_fp: string | null;
  alternate_chains_json: string;
  issuing_ca: string | null;
  leaf_not_after: string | null;
  days_until_expiry: number | null;
  sct_count: number | null;
  validity_status: string;
  policy_status: string;
  pq_kex_status: string;
  pq_auth_status: string;
  mtc_status: string;
  assessment_json: string;
  raw_capabilities_json: string;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

async function latestObservationsByEndpoint(db: D1Database): Promise<Map<string, LatestObsRow>> {
  const { results } = await db.prepare(
    `SELECT o.*
     FROM tls_observations o
     JOIN (
       SELECT endpoint_id, MAX(observed_at) AS max_at FROM tls_observations GROUP BY endpoint_id
     ) latest ON latest.endpoint_id = o.endpoint_id AND latest.max_at = o.observed_at`,
  ).all<LatestObsRow>();
  const map = new Map<string, LatestObsRow>();
  for (const row of results) map.set(row.endpoint_id, row);
  return map;
}

export async function summaryView(db: D1Database, now = new Date()) {
  const nowIso = now.toISOString();
  const [policy, thresholds, milestones, endpointsRes, latestMap, lastRunsRes, openAlertsRes] = await Promise.all([
    loadActivePolicy(db),
    loadThresholds(db),
    loadOperationalMilestones(db),
    db.prepare('SELECT * FROM tls_endpoints WHERE active = 1 ORDER BY hostname').all<EndpointRow>(),
    latestObservationsByEndpoint(db),
    db.prepare('SELECT id, probe_location, probe_version, trigger, started_at, finished_at, status, targets_total, targets_succeeded, targets_failed, detail FROM tls_probe_runs ORDER BY started_at DESC LIMIT 8').all<{
      id: string; probe_location: string; probe_version: string; trigger: string;
      started_at: string; finished_at: string | null; status: string;
      targets_total: number; targets_succeeded: number; targets_failed: number; detail: string | null;
    }>(),
    db.prepare("SELECT id, rule_id, endpoint_id, severity, status, title, detail, affected_count, affected_endpoints_json, first_detected_at, last_seen_at FROM tls_alerts WHERE status IN ('open', 'acknowledged') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 50").all<Record<string, unknown>>(),
  ]);

  const eligible = endpointsRes.results.filter(e => e.monitoring_eligible === 1);
  const excluded = endpointsRes.results.length - eligible.length;
  const lifecycleCounts: Record<EndpointLifecycleState, number> = { active: 0, paused: 0, retired: 0 };
  for (const ep of endpointsRes.results) lifecycleCounts[lifecycleStateOf(ep)] += 1;

  const validity = { valid: 0, expiring_soon: 0, invalid: 0, unreachable: 0, unverified: 0 };
  const compliance = { compliant: 0, at_risk: 0, noncompliant: 0, insufficient_evidence: 0, not_applicable: excluded };
  const pqKex = { verified_hybrid_pq: 0, classical_only: 0, unsupported_by_probe: 0, unknown: 0 };
  const pqAuth = { verified: 0, classical_only: 0, unsupported_by_probe: 0, unknown: 0 };
  const mtc = { verified: 0, not_observed: 0, probe_insufficient: 0, unknown: 0 };

  let staleCount = 0;
  let attentionCount = 0;
  let futureExposureCount = 0;
  const upcomingExpirations: { endpoint_id: string; hostname: string; not_after: string; days_remaining: number; issuing_ca: string | null }[] = [];
  const caCounts: Record<string, number> = {};
  const providerCounts: Record<string, number> = {};

  for (const ep of eligible) {
    providerCounts[ep.provider] = (providerCounts[ep.provider] ?? 0) + 1;
    const obs = latestMap.get(ep.id);
    if (!obs) {
      validity.unverified += 1;
      compliance.insufficient_evidence += 1;
      pqKex.unknown += 1;
      pqAuth.unknown += 1;
      mtc.unknown += 1;
      staleCount += 1;
      attentionCount += 1;
      continue;
    }

    const ageHours = (now.getTime() - Date.parse(obs.observed_at)) / 3_600_000;
    const isStale = !Number.isFinite(ageHours) || ageHours > thresholds.stale_after_hours;
    if (isStale) staleCount += 1;

    if (obs.validity_status in validity) validity[obs.validity_status as keyof typeof validity] += 1;
    else validity.unverified += 1;

    if (obs.policy_status in compliance) compliance[obs.policy_status as keyof typeof compliance] += 1;
    else compliance.insufficient_evidence += 1;

    if (obs.pq_kex_status in pqKex) pqKex[obs.pq_kex_status as keyof typeof pqKex] += 1;
    else pqKex.unknown += 1;

    if (obs.pq_auth_status in pqAuth) pqAuth[obs.pq_auth_status as keyof typeof pqAuth] += 1;
    else pqAuth.unknown += 1;

    if (obs.mtc_status in mtc) mtc[obs.mtc_status as keyof typeof mtc] += 1;
    else mtc.unknown += 1;

    if (obs.issuing_ca) caCounts[obs.issuing_ca] = (caCounts[obs.issuing_ca] ?? 0) + 1;

    if (obs.leaf_not_after && obs.days_until_expiry !== null) {
      const daysLeft = Math.round(((Date.parse(obs.leaf_not_after) - now.getTime()) / 86_400_000) * 10) / 10;
      if (daysLeft <= 45) {
        upcomingExpirations.push({
          endpoint_id: ep.id,
          hostname: ep.hostname,
          not_after: obs.leaf_not_after,
          days_remaining: daysLeft,
          issuing_ca: obs.issuing_ca,
        });
      }
    }

    const assessment = safeJson<{ requires_operator_action?: boolean; future_policy_exposure?: boolean }>(obs.assessment_json, {});
    if (assessment.future_policy_exposure) futureExposureCount += 1;
    if (assessment.requires_operator_action || isStale) attentionCount += 1;
  }

  upcomingExpirations.sort((a, b) => a.days_remaining - b.days_remaining);

  const runs = lastRunsRes.results;
  const lastSuccessfulRun = runs.find(r => r.status === 'ok' || r.status === 'partial') ?? null;
  const lastRunAgeHours = lastSuccessfulRun
    ? Math.round(((now.getTime() - Date.parse(lastSuccessfulRun.started_at)) / 3_600_000) * 10) / 10
    : null;
  const probeStale = lastRunAgeHours === null || lastRunAgeHours > thresholds.stale_after_hours;

  const denom = eligible.length;
  const pct = (n: number) => (denom > 0 ? Math.round((n / denom) * 1000) / 10 : null);

  return {
    generated_at: nowIso,
    policy_version: policy.version,
    policy_name: policy.name,
    policy_verified_at: policy.verified_at,
    thresholds,
    totals: {
      total_active: endpointsRes.results.length,
      monitored_eligible: denom,
      excluded_ineligible: excluded,
      paused_endpoints: lifecycleCounts.paused,
      retired_endpoints: lifecycleCounts.retired,
      requiring_attention: attentionCount,
      unverified_or_stale: staleCount,
    },
    validity,
    compliance: {
      ...compliance,
      future_policy_exposure: futureExposureCount,
    },
    coverage: {
      denominator: denom,
      pq_kex: {
        verified: pqKex.verified_hybrid_pq,
        classical_only: pqKex.classical_only,
        unsupported_by_probe: pqKex.unsupported_by_probe,
        unknown: pqKex.unknown,
        unknown_total: pqKex.unknown + pqKex.unsupported_by_probe,
        verified_pct: pct(pqKex.verified_hybrid_pq),
      },
      pq_auth: {
        verified: pqAuth.verified,
        classical_only: pqAuth.classical_only,
        unsupported_by_probe: pqAuth.unsupported_by_probe,
        unknown: pqAuth.unknown,
        unknown_total: pqAuth.unknown + pqAuth.unsupported_by_probe,
        verified_pct: pct(pqAuth.verified),
      },
      mtc: {
        verified: mtc.verified,
        not_observed: mtc.not_observed,
        probe_insufficient: mtc.probe_insufficient,
        unknown: mtc.unknown,
        unknown_total: mtc.unknown + mtc.probe_insufficient,
        verified_pct: pct(mtc.verified),
      },
    },
    deadlines: {
      internal_target_date: thresholds.internal_target_date,
      days_to_internal_target: daysUntilDate(thresholds.internal_target_date, now),
      google_enforcement_date: '2027-03-15',
      days_to_google_enforcement: daysUntilDate('2027-03-15', now),
      operational_milestones: milestones.map(m => ({ ...m, days_remaining: daysUntilDate(m.date, now) })),
    },
    upcoming_expirations: upcomingExpirations.slice(0, 15),
    ca_distribution: caCounts,
    provider_distribution: providerCounts,
    probe_health: {
      last_successful_scan_at: lastSuccessfulRun?.started_at ?? null,
      last_run: runs[0] ?? null,
      age_hours: lastRunAgeHours,
      stale: probeStale,
      recent_runs: runs,
    },
    open_alerts: openAlertsRes.results.map(a => ({
      ...a,
      affected_endpoints: safeJson<string[]>(a.affected_endpoints_json as string, []),
    })),
    five_questions: {
      q1_valid_now: validity.invalid === 0 && validity.unreachable === 0 && validity.unverified === 0 && denom > 0
        ? `Yes — all ${denom} monitored endpoints presented valid, trusted certificates.`
        : `${validity.valid}/${denom} valid today (${validity.expiring_soon} expiring soon, ${validity.invalid} invalid, ${validity.unreachable} unreachable, ${validity.unverified} unverified).`,
      q2_browser_policies: compliance.noncompliant === 0 && compliance.at_risk === 0 && compliance.insufficient_evidence === 0 && denom > 0
        ? `Yes — all ${denom} monitored endpoints comply with policy ${policy.version}.`
        : `${compliance.compliant}/${denom} compliant; ${futureExposureCount} future-policy exposure (valid today, Chrome cutoff 2027-03-15); ${compliance.noncompliant - futureExposureCount} active noncompliant; ${compliance.at_risk} at risk; ${compliance.insufficient_evidence} insufficient evidence.`,
      q3_pq_kex: `${pqKex.verified_hybrid_pq}/${denom} verified hybrid ML-KEM (${pqKex.classical_only} classical only, ${pqKex.unknown + pqKex.unsupported_by_probe} unknown/unsupported).`,
      q4_pq_auth_mtc: `PQ auth: ${pqAuth.verified}/${denom} verified (${pqAuth.classical_only} classical, ${pqAuth.unknown + pqAuth.unsupported_by_probe} unknown). MTC: ${mtc.verified}/${denom} verified (${mtc.probe_insufficient} probe-capability-insufficient, ${mtc.unknown} unknown).`,
      q5_operator_action: attentionCount === 0
        ? 'No operator action is currently required.'
        : `${attentionCount} endpoint(s) require operator review or monitoring ahead of ${thresholds.internal_target_date}.`,
    },
  };
}

export interface EndpointFilters {
  provider?: string;
  policy_status?: string;
  validity_status?: string;
  monitoring_status?: string;
  ca?: string;
  application?: string;
  search?: string;
  sort?: string;
  dir?: 'asc' | 'desc';
}

export async function endpointsView(db: D1Database, filters: EndpointFilters = {}, now = new Date()) {
  const [thresholds, endpointsRes, latestMap, acksRes] = await Promise.all([
    loadThresholds(db),
    db.prepare('SELECT * FROM tls_endpoints WHERE active = 1 ORDER BY hostname').all<EndpointRow>(),
    latestObservationsByEndpoint(db),
    db.prepare('SELECT id, endpoint_id, rule_id, kind, reason, expires_at FROM tls_acknowledgments WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)')
      .bind(now.toISOString()).all<{ id: string; endpoint_id: string; rule_id: string; kind: string; reason: string; expires_at: string | null }>(),
  ]);

  const acksByEp = new Map<string, typeof acksRes.results>();
  for (const ack of acksRes.results) {
    const list = acksByEp.get(ack.endpoint_id) ?? [];
    list.push(ack);
    acksByEp.set(ack.endpoint_id, list);
  }

  const providers = new Set<string>();
  const cas = new Set<string>();
  const apps = new Set<string>();

  let items = endpointsRes.results.map(ep => {
    const applications = safeJson<string[]>(ep.applications_json, []);
    providers.add(ep.provider);
    for (const a of applications) apps.add(a);
    const obs = latestMap.get(ep.id) ?? null;
    if (obs?.issuing_ca) cas.add(obs.issuing_ca);
    const assessment = obs ? safeJson<{ recommended_action?: string; requires_operator_action?: boolean; future_policy_exposure?: boolean }>(obs.assessment_json, {}) : {};
    const ageHours = obs ? Math.round(((now.getTime() - Date.parse(obs.observed_at)) / 3_600_000) * 10) / 10 : null;
    const lifecycle = lifecycleStateOf(ep);
    const monitored = ep.monitoring_eligible === 1 && ep.active === 1;
    const stale = monitored && (ageHours === null || ageHours > thresholds.stale_after_hours);
    const daysLeft = obs?.leaf_not_after
      ? Math.round(((Date.parse(obs.leaf_not_after) - now.getTime()) / 86_400_000) * 10) / 10
      : null;

    return {
      id: ep.id,
      hostname: ep.hostname,
      port: ep.port,
      provider: ep.provider,
      ownership: ep.ownership,
      discovery_source: ep.discovery_source,
      applications,
      proxy_status: ep.proxy_status,
      monitoring_eligible: monitored,
      monitored,
      eligibility_reason: ep.eligibility_reason,
      lifecycle_state: lifecycle,
      monitoring_status: lifecycle,
      lifecycle_reason: ep.lifecycle_reason,
      lifecycle_changed_at: ep.lifecycle_changed_at,
      lifecycle_changed_by: ep.lifecycle_changed_by,
      retired: lifecycle === 'retired',
      paused: lifecycle === 'paused',
      excluded_from_monitoring: !monitored,
      potentially_retired: ep.eligibility_reason === 'potentially_retired_asset',
      last_verified_at: ep.last_verified_at,
      notes: ep.notes,
      issuing_ca: obs?.issuing_ca ?? null,
      leaf_not_after: obs?.leaf_not_after ?? null,
      days_until_expiry: daysLeft,
      tls_version: obs?.tls_version ?? null,
      key_exchange_group: obs?.key_exchange_group ?? null,
      validity_status: monitored ? (obs?.validity_status ?? 'unverified') : 'unverified',
      policy_status: monitored ? (obs?.policy_status ?? 'insufficient_evidence') : 'not_applicable',
      future_policy_exposure: monitored && Boolean(assessment.future_policy_exposure),
      pq_kex_status: obs?.pq_kex_status ?? 'unknown',
      pq_auth_status: obs?.pq_auth_status ?? 'unknown',
      mtc_status: obs?.mtc_status ?? 'unknown',
      last_scan_at: obs?.observed_at ?? null,
      probe_location: obs?.probe_location ?? null,
      age_hours: ageHours,
      stale,
      requires_operator_action: monitored && (Boolean(assessment.requires_operator_action) || stale),
      recommended_action: !monitored
        ? lifecycleGuidance(lifecycle, ep.eligibility_reason, ep.lifecycle_reason)
        : !obs
          ? 'No scan recorded yet — run TLS probe.'
          : (assessment.recommended_action ?? 'No operator action currently required.'),
      acknowledgments: acksByEp.get(ep.id) ?? [],
    };
  });

  if (filters.provider) items = items.filter(i => i.provider === filters.provider);
  if (filters.monitoring_status) items = items.filter(i => i.lifecycle_state === filters.monitoring_status);
  if (filters.policy_status) items = items.filter(i => i.policy_status === filters.policy_status);
  if (filters.validity_status) items = items.filter(i => i.validity_status === filters.validity_status);
  if (filters.ca) items = items.filter(i => (i.issuing_ca ?? '') === filters.ca);
  if (filters.application) {
    const appNeedle = filters.application.toLowerCase();
    items = items.filter(i => i.applications.some(a => a.toLowerCase() === appNeedle));
  }
  if (filters.search) {
    const q = filters.search.trim().toLowerCase();
    items = items.filter(i =>
      i.hostname.toLowerCase().includes(q)
      || i.provider.toLowerCase().includes(q)
      || (i.issuing_ca ?? '').toLowerCase().includes(q)
      || i.applications.some(a => a.toLowerCase().includes(q))
      || i.recommended_action.toLowerCase().includes(q),
    );
  }

  const dir = filters.dir === 'desc' ? -1 : 1;
  const sortField = filters.sort || 'hostname';
  items.sort((a, b) => {
    if (sortField === 'expiry') {
      const av = a.days_until_expiry ?? 99999;
      const bv = b.days_until_expiry ?? 99999;
      return (av - bv) * dir;
    }
    if (sortField === 'policy') return a.policy_status.localeCompare(b.policy_status) * dir;
    if (sortField === 'validity') return a.validity_status.localeCompare(b.validity_status) * dir;
    if (sortField === 'provider') return a.provider.localeCompare(b.provider) * dir;
    if (sortField === 'ca') return (a.issuing_ca ?? '').localeCompare(b.issuing_ca ?? '') * dir;
    if (sortField === 'last_scan') return (a.last_scan_at ?? '').localeCompare(b.last_scan_at ?? '') * dir;
    return a.hostname.localeCompare(b.hostname) * dir;
  });

  return {
    generated_at: now.toISOString(),
    total: items.length,
    filters_available: {
      providers: [...providers].sort(),
      certificate_authorities: [...cas].sort(),
      applications: [...apps].sort(),
      monitoring_statuses: ['active', 'paused', 'retired'],
    },
    endpoints: items,
  };
}

async function hydrateChain(db: D1Database, chainFp: string | null): Promise<NormalizedCertificate[]> {
  if (!chainFp) return [];
  const chainRow = await db.prepare('SELECT fingerprints_json FROM tls_chains WHERE chain_fingerprint = ?')
    .bind(chainFp).first<{ fingerprints_json: string }>();
  if (!chainRow) return [];
  const fps = safeJson<string[]>(chainRow.fingerprints_json, []);
  if (!fps.length) return [];
  const certs: NormalizedCertificate[] = [];
  for (const fp of fps) {
    const c = await db.prepare('SELECT * FROM tls_certificates WHERE fingerprint_sha256 = ?')
      .bind(fp).first<Record<string, unknown>>();
    if (!c) continue;
    certs.push({
      fingerprint_sha256: String(c.fingerprint_sha256),
      subject_cn: c.subject_cn as string | null,
      subject_o: c.subject_o as string | null,
      subject_dn: String(c.subject_dn),
      issuer_cn: c.issuer_cn as string | null,
      issuer_o: c.issuer_o as string | null,
      issuer_dn: String(c.issuer_dn),
      serial_number: c.serial_number as string | null,
      not_before: String(c.not_before),
      not_after: String(c.not_after),
      validity_days: Number(c.validity_days),
      is_ca: Boolean(c.is_ca),
      is_self_signed: Boolean(c.is_self_signed),
      public_key_algorithm: String(c.public_key_algorithm),
      public_key_curve: c.public_key_curve as string | null,
      public_key_bits: c.public_key_bits === null ? null : Number(c.public_key_bits),
      signature_algorithm: String(c.signature_algorithm),
      san: safeJson<string[]>(c.san_json as string, []),
      eku: safeJson<string[]>(c.eku_json as string, []),
      sct_count: Number(c.sct_count ?? 0),
      scts: safeJson(c.sct_json as string, []),
    });
  }
  return certs;
}

export async function endpointDetailView(db: D1Database, endpointId: string, now = new Date()) {
  const endpoint = await db.prepare('SELECT * FROM tls_endpoints WHERE id = ? OR hostname = ? LIMIT 1')
    .bind(endpointId, endpointId).first<EndpointRow>();
  if (!endpoint) return null;

  const [historyRes, acksRes, alertsRes, lifecycleRes] = await Promise.all([
    db.prepare('SELECT * FROM tls_observations WHERE endpoint_id = ? ORDER BY observed_at DESC LIMIT 60')
      .bind(endpoint.id).all<LatestObsRow>(),
    db.prepare('SELECT * FROM tls_acknowledgments WHERE endpoint_id = ? ORDER BY created_at DESC LIMIT 20')
      .bind(endpoint.id).all(),
    db.prepare('SELECT * FROM tls_alerts WHERE endpoint_id = ? ORDER BY last_seen_at DESC LIMIT 20')
      .bind(endpoint.id).all(),
    db.prepare('SELECT * FROM tls_endpoint_lifecycle_events WHERE endpoint_id = ? ORDER BY created_at DESC LIMIT 25')
      .bind(endpoint.id).all<EndpointLifecycleEventRow>(),
  ]);

  const history = historyRes.results;
  const latest = history[0] ?? null;

  const presentedChain = latest ? await hydrateChain(db, latest.presented_chain_fp) : [];
  const validatedChain = latest ? await hydrateChain(db, latest.validated_chain_fp) : [];
  const altMeta = latest ? safeJson<{ probe_label: string; sigalgs_offered: string; chain_valid: boolean; authorization_error: string | null; chain_fingerprint: string | null }[]>(latest.alternate_chains_json, []) : [];
  const alternateChains = await Promise.all(altMeta.map(async alt => ({
    probe_label: alt.probe_label,
    sigalgs_offered: alt.sigalgs_offered,
    chain_valid: alt.chain_valid,
    authorization_error: alt.authorization_error,
    chain: await hydrateChain(db, alt.chain_fingerprint),
  })));

  // Compute historical certificate & compliance transitions (chronological diff)
  const certChanges: { at: string; from_leaf: string | null; to_leaf: string | null; from_ca: string | null; to_ca: string | null }[] = [];
  const complianceChanges: { at: string; from_status: string; to_status: string; policy_version: string }[] = [];
  const chrono = [...history].reverse();
  for (let i = 1; i < chrono.length; i += 1) {
    const prev = chrono[i - 1]!;
    const cur = chrono[i]!;
    if (cur.leaf_fingerprint !== prev.leaf_fingerprint || cur.validated_chain_fp !== prev.validated_chain_fp) {
      certChanges.push({
        at: cur.observed_at,
        from_leaf: prev.leaf_fingerprint,
        to_leaf: cur.leaf_fingerprint,
        from_ca: prev.issuing_ca,
        to_ca: cur.issuing_ca,
      });
    }
    if (cur.policy_status !== prev.policy_status || cur.validity_status !== prev.validity_status) {
      complianceChanges.push({
        at: cur.observed_at,
        from_status: `${prev.validity_status}/${prev.policy_status}`,
        to_status: `${cur.validity_status}/${cur.policy_status}`,
        policy_version: cur.policy_version,
      });
    }
  }

  return {
    generated_at: now.toISOString(),
    endpoint: {
      ...endpoint,
      applications: safeJson<string[]>(endpoint.applications_json, []),
      monitoring_eligible: endpoint.monitoring_eligible === 1 && endpoint.active === 1,
      monitoring_status: lifecycleStateOf(endpoint),
      lifecycle_state: lifecycleStateOf(endpoint),
      lifecycle_reason: endpoint.lifecycle_reason,
      lifecycle_changed_at: endpoint.lifecycle_changed_at,
      lifecycle_changed_by: endpoint.lifecycle_changed_by,
      lifecycle_guidance: lifecycleGuidance(
        lifecycleStateOf(endpoint),
        endpoint.eligibility_reason,
        endpoint.lifecycle_reason,
      ),
      active: endpoint.active === 1,
    },
    lifecycle_events: lifecycleRes.results,
    latest_observation: latest ? {
      id: latest.id,
      run_id: latest.run_id,
      observed_at: latest.observed_at,
      probe_location: latest.probe_location,
      probe_version: latest.probe_version,
      policy_version: latest.policy_version,
      dns_ok: latest.dns_ok === 1,
      ipv4_available: latest.ipv4_available === 1,
      ipv6_available: latest.ipv6_available === 1,
      dns_error: latest.dns_error,
      tls_ok: latest.tls_ok === 1,
      tls_error: latest.tls_error,
      tls_version: latest.tls_version,
      supported_tls_versions: safeJson<string[]>(latest.supported_tls_versions_json, []),
      cipher_suite: latest.cipher_suite,
      key_exchange_group: latest.key_exchange_group,
      hostname_valid: latest.hostname_valid === null ? null : latest.hostname_valid === 1,
      chain_valid: latest.chain_valid === null ? null : latest.chain_valid === 1,
      authorization_error: latest.authorization_error,
      issuing_ca: latest.issuing_ca,
      leaf_not_after: latest.leaf_not_after,
      days_until_expiry: latest.days_until_expiry,
      sct_count: latest.sct_count,
      validity_status: latest.validity_status,
      policy_status: latest.policy_status,
      pq_kex_status: latest.pq_kex_status,
      pq_auth_status: latest.pq_auth_status,
      mtc_status: latest.mtc_status,
      assessment: safeJson(latest.assessment_json, {}),
      capabilities: safeJson(latest.raw_capabilities_json, {}),
    } : null,
    presented_chain: presentedChain,
    validated_chain: validatedChain,
    alternate_chains: alternateChains,
    certificate_changes: certChanges.reverse(),
    compliance_changes: complianceChanges.reverse(),
    recent_observations: history.slice(0, 20).map(h => ({
      observed_at: h.observed_at,
      probe_location: h.probe_location,
      validity_status: h.validity_status,
      policy_status: h.policy_status,
      pq_kex_status: h.pq_kex_status,
      pq_auth_status: h.pq_auth_status,
      mtc_status: h.mtc_status,
      issuing_ca: h.issuing_ca,
      leaf_fingerprint: h.leaf_fingerprint,
      key_exchange_group: h.key_exchange_group,
    })),
    acknowledgments: acksRes.results,
    alerts: alertsRes.results,
  };
}

export async function trendsView(db: D1Database, days = 90) {
  const clamped = Math.max(7, Math.min(365, Math.trunc(days)));
  const { results } = await db.prepare(
    'SELECT * FROM tls_daily_summaries ORDER BY summary_day DESC LIMIT ?',
  ).bind(clamped).all<Record<string, unknown>>();
  return {
    days: clamped,
    points: results.reverse().map(row => ({
      ...row,
      ca_distribution: safeJson<Record<string, number>>(row.ca_distribution_json as string, {}),
    })),
  };
}

export async function intelView(db: D1Database, now = new Date()) {
  const [policy, milestones, policiesRes, intelRes] = await Promise.all([
    loadActivePolicy(db),
    loadOperationalMilestones(db),
    db.prepare('SELECT version, name, verified_at, internal_target_date, rules_json, notes, active FROM tls_policies ORDER BY verified_at DESC, version DESC').all<{
      version: string; name: string; verified_at: string; internal_target_date: string | null;
      rules_json: string; notes: string | null; active: number;
    }>(),
    db.prepare("SELECT * FROM tls_provider_intel WHERE active = 1 AND review_status != 'dismissed' ORDER BY CASE review_status WHEN 'pending_review' THEN 0 ELSE 1 END, published_at DESC, id").all<ProviderIntelRow>(),
  ]);

  const combinedTimeline = [
    ...milestones.map(m => ({
      id: m.id,
      date: m.date,
      kind: m.kind,
      provider: m.kind === 'confirmed_deadline' ? 'Google Chrome & CA/B Forum' : 'CF Lab Escalation Schedule',
      title: m.title,
      detail: m.action,
      source_url: 'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
      verified_at: '2026-12-04',
      days_remaining: daysUntilDate(m.date, now),
    })),
    ...MIGRATION_TIMELINE
      .filter(m => m.kind === 'provider_milestone' || m.id === 'sc081-200d' || m.id === 'sc081-47d')
      .map(m => ({
        ...m,
        days_remaining: daysUntilDate(m.date, now),
      })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  return {
    generated_at: now.toISOString(),
    active_policy: policy,
    operational_milestones: milestones,
    policies: policiesRes.results.map(p => ({
      version: p.version,
      name: p.name,
      verified_at: p.verified_at,
      internal_target_date: p.internal_target_date,
      rules: safeJson(p.rules_json, []),
      notes: p.notes,
      active: !!p.active,
    })),
    timeline: combinedTimeline,
    pending_review_count: intelRes.results.filter(r => r.review_status === 'pending_review').length,
    provider_intel: intelRes.results.map(row => ({
      ...row,
      affected_technologies: safeJson<string[]>(row.affected_technologies_json, []),
      review_status: row.review_status ?? 'reviewed',
      active: !!row.active,
    })),
  };
}

function csvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export async function exportPortfolioCsv(db: D1Database, now = new Date()): Promise<string> {
  const data = await endpointsView(db, {}, now);
  const headers = [
    'hostname', 'port', 'provider', 'applications', 'proxy_status', 'issuing_ca',
    'leaf_not_after', 'days_until_expiry', 'validity_status', 'policy_status',
    'pq_kex_status', 'pq_auth_status', 'mtc_status', 'tls_version',
    'key_exchange_group', 'last_scan_at', 'stale', 'required_action',
    'lifecycle_state', 'monitored', 'lifecycle_reason',
  ];
  const lines = [headers.join(',')];
  for (const ep of data.endpoints) {
    lines.push([
      ep.hostname, ep.port, ep.provider, ep.applications.join('; '), ep.proxy_status,
      ep.issuing_ca ?? '', ep.leaf_not_after ?? '', ep.days_until_expiry ?? '',
      ep.validity_status, ep.policy_status, ep.pq_kex_status, ep.pq_auth_status,
      ep.mtc_status, ep.tls_version ?? '', ep.key_exchange_group ?? '',
      ep.last_scan_at ?? '', ep.stale ? 'true' : 'false', ep.recommended_action,
      ep.lifecycle_state, ep.monitored ? 'true' : 'false', ep.lifecycle_reason ?? '',
    ].map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}
