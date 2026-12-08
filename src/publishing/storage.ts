// D1 persistence and query layer for the CFLab Publishing Console.
// Keeps static registry snapshots strictly separate from dynamic operational
// observations. Never mutates unrelated CFLab, Analytics, Signals, or TLS tables.

import { computeRegistryDigest, validateRegistryDocument } from './schema';
import type {
  Classification,
  MonitorRunSummary,
  ObservationRecord,
  ObservationStatus,
  PublishingSettings,
  RegistryDestination,
  RegistryDocument,
  SnapshotSummary,
} from './types';

interface SnapshotRow {
  id: string;
  schema_version: number;
  registry_revision: string;
  content_sha256: string;
  source_repo: string;
  source_branch: string;
  source_commit: string;
  destination_count: number;
  ingested_by: string;
  ingested_at: string;
  is_active: number;
}

interface ObservationRow {
  id: string;
  run_id: string | null;
  destination_id: string;
  observed_at: string;
  source_type: ObservationRecord['source_type'];
  probe_url: string | null;
  status: ObservationStatus;
  http_status: number | null;
  duration_ms: number | null;
  latest_editorial_published_at: string | null;
  latest_editorial_title: string | null;
  latest_editorial_url: string | null;
  latest_deployment_at: string | null;
  latest_deployment_revision: string | null;
  latest_data_refresh_at: string | null;
  expected_next_publication_at: string | null;
  expected_next_prep_at: string | null;
  outstanding_reviews_count: number | null;
  evidence_summary: string;
  error_code: string | null;
  raw_evidence_json: string;
}

interface RunRow {
  id: string;
  trigger: MonitorRunSummary['trigger'];
  started_at: string;
  finished_at: string | null;
  status: MonitorRunSummary['status'];
  targets_total: number;
  targets_probed: number;
  targets_healthy: number;
  targets_stale: number;
  targets_failed: number;
  targets_unknown: number;
  targets_not_applicable: number;
  triggered_by: string | null;
  notes: string | null;
}

interface SettingsRow {
  monitoring_enabled: number;
  notifications_enabled: number;
  notification_email: string | null;
  max_concurrency: number;
  probe_timeout_ms: number;
  max_response_bytes: number;
  updated_at: string;
  updated_by: string | null;
}

function mapSnapshot(row: SnapshotRow): SnapshotSummary {
  return {
    id: row.id,
    schema_version: row.schema_version,
    registry_revision: row.registry_revision,
    content_sha256: row.content_sha256,
    source_repo: row.source_repo,
    source_branch: row.source_branch,
    source_commit: row.source_commit,
    destination_count: row.destination_count,
    ingested_by: row.ingested_by,
    ingested_at: row.ingested_at,
    is_active: row.is_active === 1,
  };
}

function mapObservation(row: ObservationRow): ObservationRecord {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.raw_evidence_json) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  return {
    id: row.id,
    run_id: row.run_id,
    destination_id: row.destination_id,
    observed_at: row.observed_at,
    source_type: row.source_type,
    probe_url: row.probe_url,
    status: row.status,
    http_status: row.http_status,
    duration_ms: row.duration_ms,
    latest_editorial_published_at: row.latest_editorial_published_at,
    latest_editorial_title: row.latest_editorial_title,
    latest_editorial_url: row.latest_editorial_url,
    latest_deployment_at: row.latest_deployment_at,
    latest_deployment_revision: row.latest_deployment_revision,
    latest_data_refresh_at: row.latest_data_refresh_at,
    expected_next_publication_at: row.expected_next_publication_at,
    expected_next_prep_at: row.expected_next_prep_at,
    outstanding_reviews_count: row.outstanding_reviews_count,
    evidence_summary: row.evidence_summary,
    error_code: row.error_code,
    raw_evidence: raw,
  };
}

export async function getPublishingSettings(db: D1Database): Promise<PublishingSettings> {
  const row = await db.prepare(
    'SELECT monitoring_enabled, notifications_enabled, notification_email, max_concurrency, probe_timeout_ms, max_response_bytes, updated_at, updated_by FROM pub_settings WHERE id = 1',
  ).first<SettingsRow>();
  if (!row) {
    return {
      monitoring_enabled: false,
      notifications_enabled: false,
      notification_email: null,
      max_concurrency: 4,
      probe_timeout_ms: 8000,
      max_response_bytes: 262144,
      updated_at: '2026-12-07T00:00:00.000Z',
      updated_by: null,
    };
  }
  return {
    monitoring_enabled: row.monitoring_enabled === 1,
    notifications_enabled: row.notifications_enabled === 1,
    notification_email: row.notification_email,
    max_concurrency: row.max_concurrency,
    probe_timeout_ms: row.probe_timeout_ms,
    max_response_bytes: row.max_response_bytes,
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  };
}

export async function updatePublishingSettings(
  db: D1Database,
  patch: { monitoring_enabled?: boolean; max_concurrency?: number; probe_timeout_ms?: number },
  actor: string,
  now = new Date(),
): Promise<PublishingSettings> {
  const current = await getPublishingSettings(db);
  const monitoring = patch.monitoring_enabled !== undefined ? (patch.monitoring_enabled ? 1 : 0) : (current.monitoring_enabled ? 1 : 0);
  const concurrency = patch.max_concurrency !== undefined ? Math.min(6, Math.max(1, Math.round(patch.max_concurrency))) : current.max_concurrency;
  const timeout = patch.probe_timeout_ms !== undefined ? Math.min(15000, Math.max(1000, Math.round(patch.probe_timeout_ms))) : current.probe_timeout_ms;
  // Notifications stay disabled in Phase 4 by policy (opt-in delivery is future work).
  await db.prepare(
    `INSERT INTO pub_settings (id, monitoring_enabled, notifications_enabled, notification_email, max_concurrency, probe_timeout_ms, max_response_bytes, updated_at, updated_by)
     VALUES (1, ?, 0, NULL, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       monitoring_enabled = excluded.monitoring_enabled,
       notifications_enabled = 0,
       max_concurrency = excluded.max_concurrency,
       probe_timeout_ms = excluded.probe_timeout_ms,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).bind(monitoring, concurrency, timeout, current.max_response_bytes, now.toISOString(), actor).run();
  return getPublishingSettings(db);
}

export async function getActiveSnapshot(db: D1Database): Promise<SnapshotSummary | null> {
  const row = await db.prepare(
    `SELECT id, schema_version, registry_revision, content_sha256, source_repo, source_branch,
            source_commit, destination_count, ingested_by, ingested_at, is_active
     FROM pub_registry_snapshots WHERE is_active = 1 ORDER BY ingested_at DESC LIMIT 1`,
  ).first<SnapshotRow>();
  return row ? mapSnapshot(row) : null;
}

export async function listSnapshots(db: D1Database, limit = 20): Promise<SnapshotSummary[]> {
  const rows = await db.prepare(
    `SELECT id, schema_version, registry_revision, content_sha256, source_repo, source_branch,
            source_commit, destination_count, ingested_by, ingested_at, is_active
     FROM pub_registry_snapshots ORDER BY ingested_at DESC LIMIT ?`,
  ).bind(Math.min(50, Math.max(1, limit))).all<SnapshotRow>();
  return rows.results.map(mapSnapshot);
}

export async function ingestRegistrySnapshot(
  db: D1Database,
  params: {
    document: unknown;
    source_repo: string;
    source_branch: string;
    source_commit: string;
    expected_sha256?: string | null;
    ingested_by: string;
    now?: Date;
  },
): Promise<{ ok: true; snapshot: SnapshotSummary; deduplicated: boolean } | { ok: false; code: string; errors: string[] }> {
  const validated = validateRegistryDocument(params.document);
  if (!validated.ok) {
    return { ok: false, code: 'invalid_registry_snapshot', errors: validated.errors };
  }
  const doc: RegistryDocument = validated.document;
  const digest = await computeRegistryDigest(doc);
  if (params.expected_sha256 && params.expected_sha256.toLowerCase() !== digest) {
    return {
      ok: false,
      code: 'digest_mismatch',
      errors: [`expected_sha256 '${params.expected_sha256}' did not match computed '${digest}'`],
    };
  }

  const nowIso = (params.now ?? new Date()).toISOString();
  const existing = await db.prepare(
    `SELECT id, schema_version, registry_revision, content_sha256, source_repo, source_branch,
            source_commit, destination_count, ingested_by, ingested_at, is_active
     FROM pub_registry_snapshots WHERE content_sha256 = ?`,
  ).bind(digest).first<SnapshotRow>();

  const snapshotId = existing ? existing.id : crypto.randomUUID();
  const statements: D1PreparedStatement[] = [];

  statements.push(db.prepare('UPDATE pub_registry_snapshots SET is_active = 0 WHERE is_active = 1'));

  if (existing) {
    statements.push(db.prepare('UPDATE pub_registry_snapshots SET is_active = 1 WHERE id = ?').bind(snapshotId));
  } else {
    statements.push(
      db.prepare(
        `INSERT INTO pub_registry_snapshots
          (id, schema_version, registry_revision, content_sha256, source_repo, source_branch,
           source_commit, destination_count, raw_json, ingested_by, ingested_at, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      ).bind(
        snapshotId,
        doc.schema_version,
        doc.registry_revision,
        digest,
        params.source_repo,
        params.source_branch,
        params.source_commit,
        doc.destinations.length,
        JSON.stringify(doc),
        params.ingested_by,
        nowIso,
      ),
    );
  }

  for (const dest of doc.destinations) {
    statements.push(
      db.prepare(
        `INSERT INTO pub_destinations (
          id, snapshot_id, name, parent_brand, category, lifecycle_status, classification,
          visibility, canonical_url, repository_full_name, publishing_mechanism,
          cadence_mode, cadence_schedule, expected_interval_hours, stale_after_hours,
          prep_cadence_mode, prep_cadence_schedule, analytics_status, analytics_site_id,
          analytics_site_slug, evidence_status, purpose, routing_guidance, record_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          snapshot_id = excluded.snapshot_id,
          name = excluded.name,
          parent_brand = excluded.parent_brand,
          category = excluded.category,
          lifecycle_status = excluded.lifecycle_status,
          classification = excluded.classification,
          visibility = excluded.visibility,
          canonical_url = excluded.canonical_url,
          repository_full_name = excluded.repository_full_name,
          publishing_mechanism = excluded.publishing_mechanism,
          cadence_mode = excluded.cadence_mode,
          cadence_schedule = excluded.cadence_schedule,
          expected_interval_hours = excluded.expected_interval_hours,
          stale_after_hours = excluded.stale_after_hours,
          prep_cadence_mode = excluded.prep_cadence_mode,
          prep_cadence_schedule = excluded.prep_cadence_schedule,
          analytics_status = excluded.analytics_status,
          analytics_site_id = excluded.analytics_site_id,
          analytics_site_slug = excluded.analytics_site_slug,
          evidence_status = excluded.evidence_status,
          purpose = excluded.purpose,
          routing_guidance = excluded.routing_guidance,
          record_json = excluded.record_json,
          updated_at = excluded.updated_at`,
      ).bind(
        dest.id,
        snapshotId,
        dest.name,
        dest.parent_brand,
        dest.category,
        dest.lifecycle_status,
        dest.classification,
        dest.visibility,
        dest.canonical_url,
        dest.repository?.full_name ?? null,
        dest.publishing_mechanism,
        dest.publishing_cadence.mode,
        dest.publishing_cadence.schedule,
        dest.publishing_cadence.expected_interval_hours,
        dest.publishing_cadence.stale_after_hours,
        dest.editorial_preparation_cadence.mode,
        dest.editorial_preparation_cadence.schedule,
        dest.analytics.status,
        dest.analytics.site_id,
        dest.analytics.site_slug,
        dest.evidence.status,
        dest.purpose,
        dest.routing_guidance,
        JSON.stringify(dest),
        nowIso,
      ),
    );
  }

  await db.batch(statements);
  const active = await getActiveSnapshot(db);
  return { ok: true, snapshot: active!, deduplicated: Boolean(existing) };
}

export async function getActiveDestinationsRaw(db: D1Database): Promise<{ snapshot: SnapshotSummary | null; destinations: RegistryDestination[] }> {
  const snapshot = await getActiveSnapshot(db);
  if (!snapshot) return { snapshot: null, destinations: [] };
  const rows = await db.prepare(
    'SELECT record_json FROM pub_destinations WHERE snapshot_id = ? ORDER BY classification, parent_brand, name',
  ).bind(snapshot.id).all<{ record_json: string }>();
  const destinations: RegistryDestination[] = [];
  for (const row of rows.results) {
    try {
      destinations.push(JSON.parse(row.record_json) as RegistryDestination);
    } catch {
      // Skip corrupt row defensively
    }
  }
  return { snapshot, destinations };
}

async function loadAnalyticsSiteIds(analyticsDb?: D1Database): Promise<Map<string, { slug: string; name: string; active: boolean }>> {
  const map = new Map<string, { slug: string; name: string; active: boolean }>();
  if (!analyticsDb) return map;
  try {
    const res = await analyticsDb.prepare(
      'SELECT public_id, slug, name, active FROM analytics_sites',
    ).all<{ public_id: string; slug: string; name: string; active: number }>();
    for (const row of res.results) {
      map.set(row.public_id, { slug: row.slug, name: row.name, active: row.active === 1 });
    }
  } catch {
    // Analytics table may not be migrated in isolated tests; return empty map cleanly.
  }
  return map;
}

export async function getLatestObservationsByDestination(db: D1Database): Promise<Map<string, ObservationRecord>> {
  const rows = await db.prepare(
    `SELECT o.* FROM pub_observations o
     INNER JOIN (
       SELECT destination_id, MAX(observed_at) AS max_at
       FROM pub_observations
       GROUP BY destination_id
     ) latest ON o.destination_id = latest.destination_id AND o.observed_at = latest.max_at`,
  ).all<ObservationRow>();
  const map = new Map<string, ObservationRecord>();
  for (const row of rows.results) {
    map.set(row.destination_id, mapObservation(row));
  }
  return map;
}

export async function listMonitorRuns(db: D1Database, limit = 15): Promise<MonitorRunSummary[]> {
  const rows = await db.prepare(
    `SELECT id, trigger, started_at, finished_at, status, targets_total, targets_probed,
            targets_healthy, targets_stale, targets_failed, targets_unknown,
            targets_not_applicable, triggered_by, notes
     FROM pub_monitor_runs ORDER BY started_at DESC LIMIT ?`,
  ).bind(Math.min(50, Math.max(1, limit))).all<RunRow>();
  return rows.results;
}

export interface DestinationListItem {
  id: string;
  name: string;
  parent_brand: string;
  category: string;
  lifecycle_status: string;
  classification: Classification;
  visibility: string;
  canonical_url: string | null;
  repository: RegistryDestination['repository'];
  publishing_mechanism: string;
  deployment_platform: string;
  cadence_mode: string;
  cadence_schedule: string | null;
  prep_cadence_mode: string;
  prep_cadence_schedule: string | null;
  analytics: {
    status: string;
    site_id: string | null;
    site_slug: string | null;
    verified_in_cflab_analytics: boolean | null;
  };
  evidence_status: string;
  observation: {
    status: ObservationStatus;
    observed_at: string | null;
    latest_editorial_published_at: string | null;
    latest_editorial_title: string | null;
    latest_deployment_at: string | null;
    latest_deployment_revision: string | null;
    latest_data_refresh_at: string | null;
    expected_next_publication_at: string | null;
    expected_next_prep_at: string | null;
    outstanding_reviews_count: number | null;
    evidence_summary: string;
  };
}

function defaultObservationStatus(dest: RegistryDestination): ObservationStatus {
  if (
    dest.lifecycle_status === 'retired'
    || dest.lifecycle_status === 'dormant'
    || dest.category === 'social_channel'
    || (dest.category === 'media_channel' && dest.endpoints.feeds.length === 0)
  ) {
    return 'not_applicable';
  }
  return 'unknown';
}

function buildListItem(
  dest: RegistryDestination,
  obs: ObservationRecord | undefined,
  analyticsMap: Map<string, { slug: string; name: string; active: boolean }>,
): DestinationListItem {
  const verifiedAnalytics = dest.analytics.site_id
    ? (analyticsMap.size > 0 ? Boolean(analyticsMap.get(dest.analytics.site_id)?.active) : null)
    : null;
  const fallbackStatus = defaultObservationStatus(dest);
  return {
    id: dest.id,
    name: dest.name,
    parent_brand: dest.parent_brand,
    category: dest.category,
    lifecycle_status: dest.lifecycle_status,
    classification: dest.classification,
    visibility: dest.visibility,
    canonical_url: dest.canonical_url,
    repository: dest.repository,
    publishing_mechanism: dest.publishing_mechanism,
    deployment_platform: dest.deployment_workflow.platform,
    cadence_mode: dest.publishing_cadence.mode,
    cadence_schedule: dest.publishing_cadence.schedule,
    prep_cadence_mode: dest.editorial_preparation_cadence.mode,
    prep_cadence_schedule: dest.editorial_preparation_cadence.schedule,
    analytics: {
      status: dest.analytics.status,
      site_id: dest.analytics.site_id,
      site_slug: dest.analytics.site_slug,
      verified_in_cflab_analytics: verifiedAnalytics,
    },
    evidence_status: dest.evidence.status,
    observation: obs
      ? {
          status: obs.status,
          observed_at: obs.observed_at,
          latest_editorial_published_at: obs.latest_editorial_published_at,
          latest_editorial_title: obs.latest_editorial_title,
          latest_deployment_at: obs.latest_deployment_at,
          latest_deployment_revision: obs.latest_deployment_revision,
          latest_data_refresh_at: obs.latest_data_refresh_at,
          expected_next_publication_at: obs.expected_next_publication_at,
          expected_next_prep_at: obs.expected_next_prep_at,
          outstanding_reviews_count: obs.outstanding_reviews_count,
          evidence_summary: obs.evidence_summary,
        }
      : {
          status: fallbackStatus,
          observed_at: null,
          latest_editorial_published_at: null,
          latest_editorial_title: null,
          latest_deployment_at: null,
          latest_deployment_revision: null,
          latest_data_refresh_at: null,
          expected_next_publication_at: null,
          expected_next_prep_at: null,
          outstanding_reviews_count: null,
          evidence_summary: fallbackStatus === 'not_applicable'
            ? 'Not applicable for automated polling (manual, dormant, or retired).'
            : 'No live observation recorded yet.',
        },
  };
}

export async function getPublishingOverview(
  db: D1Database,
  analyticsDb: D1Database | undefined,
  caller: { email: string; is_admin: boolean },
  now = new Date(),
) {
  const [{ snapshot, destinations }, latestObs, runs, settings, analyticsMap] = await Promise.all([
    getActiveDestinationsRaw(db),
    getLatestObservationsByDestination(db),
    listMonitorRuns(db, 5),
    getPublishingSettings(db),
    loadAnalyticsSiteIds(analyticsDb),
  ]);

  const byClassification: Record<string, number> = {
    'Active editorial publication': 0,
    'Active research publication': 0,
    'Active artifact library': 0,
    'Active application': 0,
    'Social distribution channel': 0,
    'Internal infrastructure': 0,
    'Development or preview environment': 0,
    'Dormant project': 0,
    'Retired property': 0,
    'Unverified candidate': 0,
  };

  const pubHealth = { healthy: 0, stale: 0, failed: 0, unknown: 0, not_applicable: 0, denominator: destinations.length };
  const deployHealth = { observed: 0, with_revision: 0, healthy: 0, failed: 0, unknown: 0, not_applicable: 0, denominator: destinations.length };
  let unverifiedDestinations = 0;
  let observableReviews = 0;
  let totalOutstandingReviews = 0;
  let unknownReviews = 0;
  const analyticsCov = { registered: 0, verified_live: 0, unregistered: 0, not_applicable: 0, unverified: 0 };

  for (const dest of destinations) {
    byClassification[dest.classification] = (byClassification[dest.classification] ?? 0) + 1;
    if (dest.evidence.status === 'unverified' || dest.lifecycle_status === 'unverified_candidate') {
      unverifiedDestinations += 1;
    }

    const item = buildListItem(dest, latestObs.get(dest.id), analyticsMap);
    pubHealth[item.observation.status] += 1;

    if (dest.deployment_workflow.platform === 'none' || dest.deployment_workflow.platform === 'manual_external' || dest.lifecycle_status === 'retired') {
      deployHealth.not_applicable += 1;
    } else if (item.observation.latest_deployment_revision || item.observation.latest_deployment_at) {
      deployHealth.observed += 1;
      if (item.observation.latest_deployment_revision) deployHealth.with_revision += 1;
      if (item.observation.status === 'failed') deployHealth.failed += 1;
      else deployHealth.healthy += 1;
    } else if (item.observation.status === 'failed') {
      deployHealth.failed += 1;
    } else {
      deployHealth.unknown += 1;
    }

    if (dest.category === 'editorial_publication' && dest.lifecycle_status === 'active') {
      if (item.observation.outstanding_reviews_count !== null) {
        observableReviews += 1;
        totalOutstandingReviews += item.observation.outstanding_reviews_count;
      } else {
        unknownReviews += 1;
      }
    }

    if (dest.analytics.status === 'registered') {
      analyticsCov.registered += 1;
      if (item.analytics.verified_in_cflab_analytics === true) analyticsCov.verified_live += 1;
    } else if (dest.analytics.status === 'unregistered') {
      analyticsCov.unregistered += 1;
    } else if (dest.analytics.status === 'not_applicable') {
      analyticsCov.not_applicable += 1;
    } else {
      analyticsCov.unverified += 1;
    }
  }

  return {
    generated_at: now.toISOString(),
    caller,
    active_snapshot: snapshot,
    totals: {
      total_destinations: destinations.length,
      active_editorial: byClassification['Active editorial publication'],
      active_research: byClassification['Active research publication'],
      active_artifact_library: byClassification['Active artifact library'],
      active_applications: byClassification['Active application'],
      social_channels: byClassification['Social distribution channel'],
      internal_infrastructure: byClassification['Internal infrastructure'],
      preview_environments: byClassification['Development or preview environment'],
      dormant_projects: byClassification['Dormant project'],
      retired_properties: byClassification['Retired property'],
      unverified_candidates: byClassification['Unverified candidate'],
      unverified_destinations: unverifiedDestinations,
    },
    counts_by_classification: byClassification,
    publication_health: pubHealth,
    deployment_health: deployHealth,
    outstanding_editorial_reviews: {
      observable_destinations: observableReviews,
      total_outstanding: observableReviews > 0 ? totalOutstandingReviews : null,
      unknown_destinations: unknownReviews,
      note: observableReviews === 0
        ? 'Editorial review queues reside in private source repositories and are not yet ingested by read-only public probes.'
        : `${observableReviews} editorial destination(s) reported observable review counts; ${unknownReviews} remain unobservable.`,
    },
    analytics_coverage: analyticsCov,
    last_run: runs[0] ?? null,
    recent_runs: runs,
    settings,
  };
}

export async function listPublishingDestinations(
  db: D1Database,
  analyticsDb: D1Database | undefined,
  filters: {
    q?: string;
    classification?: string;
    category?: string;
    lifecycle_status?: string;
    visibility?: string;
    cadence_mode?: string;
    status?: string;
    brand?: string;
    analytics_status?: string;
  },
) {
  const [{ snapshot, destinations }, latestObs, analyticsMap] = await Promise.all([
    getActiveDestinationsRaw(db),
    getLatestObservationsByDestination(db),
    loadAnalyticsSiteIds(analyticsDb),
  ]);

  const brands = [...new Set(destinations.map(d => d.parent_brand))].sort();
  const classifications = [...new Set(destinations.map(d => d.classification))].sort();

  const q = (filters.q ?? '').trim().toLowerCase();
  const items: DestinationListItem[] = [];

  for (const dest of destinations) {
    const item = buildListItem(dest, latestObs.get(dest.id), analyticsMap);
    if (filters.classification && item.classification !== filters.classification) continue;
    if (filters.category && item.category !== filters.category) continue;
    if (filters.lifecycle_status && item.lifecycle_status !== filters.lifecycle_status) continue;
    if (filters.visibility && item.visibility !== filters.visibility) continue;
    if (filters.cadence_mode && item.cadence_mode !== filters.cadence_mode) continue;
    if (filters.status && item.observation.status !== filters.status) continue;
    if (filters.brand && item.parent_brand !== filters.brand) continue;
    if (filters.analytics_status && item.analytics.status !== filters.analytics_status) continue;
    if (q) {
      const hay = [
        dest.id,
        dest.name,
        dest.parent_brand,
        dest.classification,
        dest.canonical_url ?? '',
        dest.repository?.full_name ?? '',
        dest.purpose,
        dest.routing_guidance,
        dest.publishing_mechanism,
        ...dest.tags,
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
    }
    items.push(item);
  }

  return {
    active_snapshot: snapshot,
    total_registered: destinations.length,
    total_filtered: items.length,
    filters_available: { brands, classifications },
    destinations: items,
  };
}

export async function getDestinationDetail(
  db: D1Database,
  analyticsDb: D1Database | undefined,
  id: string,
) {
  const [{ snapshot, destinations }, analyticsMap] = await Promise.all([
    getActiveDestinationsRaw(db),
    loadAnalyticsSiteIds(analyticsDb),
  ]);
  const byId = new Map(destinations.map(d => [d.id, d]));
  const dest = byId.get(id);
  if (!dest) return null;

  const obsRows = await db.prepare(
    `SELECT * FROM pub_observations WHERE destination_id = ? ORDER BY observed_at DESC LIMIT 20`,
  ).bind(id).all<ObservationRow>();
  const observations = obsRows.results.map(mapObservation);
  const latest = observations[0];

  const distributionTargets = dest.social_distribution_targets.map(tid => {
    const target = byId.get(tid);
    return {
      id: tid,
      name: target?.name ?? tid,
      canonical_url: target?.canonical_url ?? null,
      classification: target?.classification ?? 'Unknown',
      manual_only: true,
    };
  });

  const distributedFrom = destinations
    .filter(other => other.social_distribution_targets.includes(dest.id))
    .map(other => ({
      id: other.id,
      name: other.name,
      canonical_url: other.canonical_url,
      classification: other.classification,
    }));

  const limitations: string[] = [];
  if (dest.category === 'social_channel' || dest.deployment_workflow.platform === 'manual_external') {
    limitations.push('Manual external channel: automatic social posting is permanently disabled and live posting state is not scraped.');
  }
  if (
    dest.endpoints.feeds.length === 0
    && dest.endpoints.sitemaps.length === 0
    && !dest.endpoints.version
    && !dest.endpoints.health
    && dest.endpoints.manifests.length === 0
  ) {
    limitations.push('No public feed, sitemap, manifest, version, or health endpoint is declared in the registry.');
  }
  if (dest.visibility === 'authenticated' || dest.visibility === 'private') {
    limitations.push(`Access boundary is '${dest.visibility}': read-only public probes cannot inspect authenticated content or private review queues.`);
  }
  if (dest.publishing_cadence.mode === 'on_demand') {
    limitations.push('On-demand cadence: quiet periods are normal and are never classified as stale.');
  }
  if (dest.evidence.status !== 'verified') {
    limitations.push(`Verification status is '${dest.evidence.status}': treat unverified fields as unknown.`);
  }

  const publicationHistory = observations
    .filter(o => o.latest_editorial_published_at || o.latest_data_refresh_at)
    .map(o => ({
      observed_at: o.observed_at,
      published_at: o.latest_editorial_published_at,
      title: o.latest_editorial_title,
      url: o.latest_editorial_url,
      data_refresh_at: o.latest_data_refresh_at,
      source_type: o.source_type,
      probe_url: o.probe_url,
    }));

  const deploymentHistory = observations
    .filter(o => o.latest_deployment_revision || o.latest_deployment_at)
    .map(o => ({
      observed_at: o.observed_at,
      deployed_at: o.latest_deployment_at,
      revision: o.latest_deployment_revision,
      probe_url: o.probe_url,
    }));

  return {
    active_snapshot: snapshot,
    destination: dest,
    summary: buildListItem(dest, latest, analyticsMap),
    latest_observation: latest ?? null,
    observations,
    publication_history: publicationHistory,
    deployment_history: deploymentHistory,
    distribution_relationships: {
      targets: distributionTargets,
      inbound_sources: distributedFrom,
    },
    known_limitations: limitations,
  };
}

export async function getRoutingReference(db: D1Database, query = '', category = '') {
  const { snapshot, destinations } = await getActiveDestinationsRaw(db);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const publishable = destinations.filter(d => d.lifecycle_status === 'active');
  const excluded = destinations.filter(d => d.lifecycle_status !== 'active');

  const scored = publishable
    .filter(d => !category || d.category === category)
    .map(dest => {
      let score = 0;
      if (terms.length > 0) {
        const hay = [
          dest.id,
          dest.name,
          dest.parent_brand,
          dest.purpose,
          dest.routing_guidance,
          dest.authoring_workflow,
          ...dest.tags,
        ].join(' ').toLowerCase();
        for (const t of terms) {
          if (dest.tags.includes(t)) score += 4;
          else if (dest.name.toLowerCase().includes(t) || dest.id.includes(t)) score += 3;
          else if (hay.includes(t)) score += 1;
        }
      }
      return { dest, score };
    })
    .filter(entry => terms.length === 0 || entry.score > 0)
    .sort((a, b) => b.score - a.score || a.dest.classification.localeCompare(b.dest.classification) || a.dest.name.localeCompare(b.dest.name));

  return {
    active_snapshot: snapshot,
    advisory_notice: 'Routing reference only — consulting this guide never publishes, deploys, or posts to social channels.',
    query: query.trim(),
    matches: scored.map(({ dest, score }) => ({
      id: dest.id,
      name: dest.name,
      parent_brand: dest.parent_brand,
      category: dest.category,
      classification: dest.classification,
      visibility: dest.visibility,
      canonical_url: dest.canonical_url,
      purpose: dest.purpose,
      routing_guidance: dest.routing_guidance,
      authoring_workflow: dest.authoring_workflow,
      content_source_paths: dest.content_source_paths,
      validation_commands: dest.validation_commands,
      approval_requirements: dest.approval_requirements,
      social_distribution_targets: dest.social_distribution_targets,
      documentation_refs: dest.documentation_refs,
      tags: dest.tags,
      match_score: terms.length > 0 ? score : null,
    })),
    do_not_publish_destinations: excluded.map(d => ({
      id: d.id,
      name: d.name,
      classification: d.classification,
      lifecycle_status: d.lifecycle_status,
      reason: d.routing_guidance,
    })),
  };
}
