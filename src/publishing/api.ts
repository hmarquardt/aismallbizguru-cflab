// Authenticated administration API for the CFLab Publishing Console.
// Mounted inside /api/admin/* so requireHumanAdmin runs before every handler.
// Never accepts arbitrary operator-supplied URLs for network probing, never
// publishes or posts to social channels, and keeps notifications disabled.

import { Hono } from 'hono';
import type { ContextEnv } from '../types';
import { ApiError, jsonBody } from '../http';
import {
  getActiveDestinationsRaw,
  getDestinationDetail,
  getPublishingOverview,
  getPublishingSettings,
  getRoutingReference,
  ingestRegistrySnapshot,
  listMonitorRuns,
  listPublishingDestinations,
  listSnapshots,
  updatePublishingSettings,
} from './storage';
import { runPublishingMonitor } from './monitor';

const DEST_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_RE = /^(?:[a-f0-9]{7,40}|local)$/;

export const PUBLISHING_SNAPSHOT_MAX_BYTES = 256 * 1024;
const SNAPSHOT_SIZE_LIMIT_MESSAGE = 'Publishing registry snapshot exceeds the 256 KiB request body limit. Minify the JSON or remove non-registry data before retrying.';

export const publishingAdminRoutes = new Hono<ContextEnv>();

publishingAdminRoutes.get('/overview', async c => {
  const user = c.get('user')!;
  const view = await getPublishingOverview(c.env.DB, c.env.ANALYTICS, {
    email: user.email,
    is_admin: user.is_admin,
  });
  return c.json(view);
});

publishingAdminRoutes.get('/destinations', async c => {
  const res = await listPublishingDestinations(c.env.DB, c.env.ANALYTICS, {
    q: c.req.query('q'),
    classification: c.req.query('classification'),
    category: c.req.query('category'),
    lifecycle_status: c.req.query('lifecycle_status'),
    visibility: c.req.query('visibility'),
    cadence_mode: c.req.query('cadence_mode'),
    status: c.req.query('status'),
    brand: c.req.query('brand'),
    analytics_status: c.req.query('analytics_status'),
  });
  return c.json(res);
});

publishingAdminRoutes.get('/destinations/:id', async c => {
  const id = c.req.param('id');
  if (!DEST_ID_RE.test(id)) {
    throw new ApiError(400, 'invalid_destination_id', 'Destination identifier is invalid');
  }
  const detail = await getDestinationDetail(c.env.DB, c.env.ANALYTICS, id);
  if (!detail) {
    throw new ApiError(404, 'destination_not_found', 'Destination not found in active registry snapshot');
  }
  return c.json(detail);
});

publishingAdminRoutes.get('/routing', async c => {
  const q = c.req.query('q') ?? '';
  const category = c.req.query('category') ?? '';
  return c.json(await getRoutingReference(c.env.DB, q, category));
});

publishingAdminRoutes.get('/snapshots', async c => {
  const snapshots = await listSnapshots(c.env.DB, 20);
  return c.json({ snapshots });
});

publishingAdminRoutes.post('/snapshot', async c => {
  const user = c.get('user')!;
  const body = await jsonBody(c.req.raw, {
    maxBytes: PUBLISHING_SNAPSHOT_MAX_BYTES,
    limitMessage: SNAPSHOT_SIZE_LIMIT_MESSAGE,
  });
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'JSON object body required');
  }
  const sourceRepo = typeof body.source_repo === 'string' ? body.source_repo.trim() : '';
  const sourceBranch = typeof body.source_branch === 'string' ? body.source_branch.trim() : '';
  const sourceCommit = typeof body.source_commit === 'string' ? body.source_commit.trim() : '';
  const expectedSha = typeof body.expected_sha256 === 'string' && body.expected_sha256.trim() !== ''
    ? body.expected_sha256.trim()
    : null;

  if (!REPO_RE.test(sourceRepo)) {
    throw new ApiError(400, 'invalid_provenance', 'source_repo must be owner/repo');
  }
  if (!sourceBranch || sourceBranch.length > 120) {
    throw new ApiError(400, 'invalid_provenance', 'source_branch is required (<= 120 chars)');
  }
  if (!COMMIT_RE.test(sourceCommit)) {
    throw new ApiError(400, 'invalid_provenance', 'source_commit must be a Git SHA or "local"');
  }
  if (expectedSha && !SHA256_RE.test(expectedSha)) {
    throw new ApiError(400, 'invalid_provenance', 'expected_sha256 must be a 64-character hex digest');
  }

  const result = await ingestRegistrySnapshot(c.env.DB, {
    document: body.document,
    source_repo: sourceRepo,
    source_branch: sourceBranch,
    source_commit: sourceCommit,
    expected_sha256: expectedSha,
    ingested_by: user.email,
  });

  if (!result.ok) {
    return c.json(
      { error: { code: result.code, message: result.errors[0] ?? 'Invalid registry snapshot', details: result.errors.slice(0, 20) } },
      400,
    );
  }
  return c.json({ snapshot: result.snapshot, deduplicated: result.deduplicated }, result.deduplicated ? 200 : 201);
});

publishingAdminRoutes.get('/runs', async c => {
  const runs = await listMonitorRuns(c.env.DB, 20);
  return c.json({ runs });
});

publishingAdminRoutes.post('/monitor/run', async c => {
  const user = c.get('user')!;
  let body: Record<string, unknown> = {};
  const rawText = await c.req.raw.text();
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ApiError(400, 'invalid_body', 'Body must be a JSON object');
      }
      body = parsed as Record<string, unknown>;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'invalid_json', 'Malformed JSON body');
    }
  }

  // Strictly refuse arbitrary URL probing (SSRF defense in depth)
  for (const forbiddenKey of ['url', 'probe_url', 'target_url', 'endpoint', 'host', 'hostname']) {
    if (forbiddenKey in body) {
      throw new ApiError(
        400,
        'arbitrary_url_forbidden',
        'Arbitrary URLs are not accepted; probes run strictly against the reviewed registry allowlist.',
      );
    }
  }

  let destinationId: string | null = null;
  if (body.destination_id !== undefined && body.destination_id !== null && body.destination_id !== '') {
    if (typeof body.destination_id !== 'string' || !DEST_ID_RE.test(body.destination_id)) {
      throw new ApiError(400, 'invalid_destination_id', 'destination_id is invalid');
    }
    destinationId = body.destination_id;
  }

  const { snapshot, destinations } = await getActiveDestinationsRaw(c.env.DB);
  if (!snapshot) {
    throw new ApiError(409, 'no_active_snapshot', 'Ingest a reviewed publishing registry snapshot before running monitoring.');
  }
  if (destinationId && !destinations.some(d => d.id === destinationId)) {
    throw new ApiError(404, 'destination_not_found', 'Destination not found in active registry snapshot');
  }

  const result = await runPublishingMonitor(c.env.DB, {
    trigger: 'manual',
    triggered_by: user.email,
    destination_id: destinationId,
  });
  return c.json({
    run: result.run,
    observations_recorded: result.observations.length,
  });
});

publishingAdminRoutes.get('/settings', async c => {
  const settings = await getPublishingSettings(c.env.DB);
  return c.json({
    settings,
    notification_policy: 'Notification delivery is disabled in Phase 4; future opt-in alerting is documented in docs/PUBLISHING-CONSOLE.md.',
  });
});

publishingAdminRoutes.patch('/settings', async c => {
  const user = c.get('user')!;
  const body = await jsonBody(c.req.raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'JSON object required');
  }
  if (body.notifications_enabled === true) {
    throw new ApiError(
      400,
      'notifications_disabled_by_policy',
      'Notification delivery is intentionally disabled in Phase 4.',
    );
  }
  const patch: { monitoring_enabled?: boolean; max_concurrency?: number; probe_timeout_ms?: number } = {};
  if (typeof body.monitoring_enabled === 'boolean') patch.monitoring_enabled = body.monitoring_enabled;
  if (typeof body.max_concurrency === 'number' && Number.isFinite(body.max_concurrency)) patch.max_concurrency = body.max_concurrency;
  if (typeof body.probe_timeout_ms === 'number' && Number.isFinite(body.probe_timeout_ms)) patch.probe_timeout_ms = body.probe_timeout_ms;

  const updated = await updatePublishingSettings(c.env.DB, patch, user.email);
  return c.json({ settings: updated });
});
