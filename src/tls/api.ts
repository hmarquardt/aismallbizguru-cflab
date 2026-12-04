// Authenticated HTTP APIs for the TLS & Cryptographic Readiness Observatory.
//
// Two route surfaces with strict authorization separation:
//   * `tlsAdminRoutes` mounted under `/api/admin/tls` (inherits `requireHumanAdmin`
//     from src/app.ts — human administrator sessions only).
//   * `tlsProbeRoutes` mounted under `/api/tls` (constant-time Bearer check
//     against Worker Secret `TLS_PROBE_INGEST_TOKEN`; fails closed when unset).

import { Hono, type MiddlewareHandler } from 'hono';
import type { ContextEnv } from '../types';
import { ApiError } from '../http';
import { hashToken } from '../shared/crypto';
import {
  buildWeeklyReport,
  evaluateTlsAlerts,
  loadNotificationSettings,
  loadOperationalMilestones,
  loadScanSchedule,
  saveTlsSetting,
  validateNotificationSettings,
  validateOperationalMilestones,
  validateThresholds,
} from './alerts';
import {
  endpointDetailView,
  endpointsView,
  exportPortfolioCsv,
  intelView,
  summaryView,
  trendsView,
} from './queries';
import {
  ingestProbeRun,
  loadThresholds,
  normalizeEndpointId,
  validateRunSubmission,
} from './storage';
import { sendTransactionalEmail } from '../auth/email';

const MAX_RESCANS_PER_HOUR = 4;

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([hashToken(a), hashToken(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i += 1) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

const requireProbeToken: MiddlewareHandler<ContextEnv> = async (c, next) => {
  const configured = c.env.TLS_PROBE_INGEST_TOKEN;
  if (!configured || configured.trim().length < 16) {
    throw new ApiError(503, 'probe_ingest_unconfigured', 'TLS probe ingestion token is not configured');
  }
  const header = c.req.header('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) {
    throw new ApiError(401, 'unauthorized', 'Bearer token required');
  }
  const ok = await constantTimeEqual(match[1].trim(), configured.trim());
  if (!ok) {
    throw new ApiError(401, 'unauthorized', 'Invalid probe token');
  }
  await next();
};

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_json', 'Request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

// --- Scoped Machine Probe Routes (`/api/tls/*`) ---
export const tlsProbeRoutes = new Hono<ContextEnv>();
tlsProbeRoutes.use('*', requireProbeToken);

tlsProbeRoutes.get('/targets', async c => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, hostname, port, provider FROM tls_endpoints WHERE active = 1 AND monitoring_eligible = 1 ORDER BY hostname, port',
  ).all<{ id: string; hostname: string; port: number; provider: string }>();
  return c.json({ generated_at: new Date().toISOString(), targets: results });
});

tlsProbeRoutes.post('/ingest', async c => {
  const body = await readJsonBody(c.req.raw);
  const submission = validateRunSubmission(body);
  const ingested = await ingestProbeRun(c.env.DB, submission);
  const alerts = await evaluateTlsAlerts(c.env);
  return c.json({ ...ingested, ...alerts }, 201);
});

// Machine-token deduplicated provider intelligence ingestion into human review queue.
// Never modifies executable compliance rules (`tls_policies`).
tlsProbeRoutes.post('/intel/ingest', async c => {
  const body = await readJsonBody(c.req.raw);
  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length > 100) throw new ApiError(400, 'invalid_payload', 'Maximum 100 intel items per batch');
  const categories = new Set(['browser_policy', 'ca_plan', 'hosting_provider', 'standard', 'milestone']);
  const states = new Set(['announced', 'experimental', 'scheduled', 'deployed', 'verified', 'mandatory_deadline']);
  const confidences = new Set(['verified_primary', 'draft_standard', 'provider_commitment', 'unverified']);
  const nowIso = new Date().toISOString();

  let added = 0;
  let skipped = 0;

  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skipped += 1; continue; }
    const item = raw as Record<string, unknown>;
    const provider = typeof item.provider === 'string' ? item.provider.trim().slice(0, 80) : '';
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '';
    const sourceUrl = typeof item.source_url === 'string' ? item.source_url.trim() : '';
    const summary = typeof item.summary === 'string' ? item.summary.trim().slice(0, 1200) : '';
    const publishedAt = typeof item.published_at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(item.published_at)
      ? item.published_at.slice(0, 10)
      : nowIso.slice(0, 10);
    const sourceHash = typeof item.source_hash === 'string' ? item.source_hash.trim().slice(0, 128) : await hashToken(`${sourceUrl}|${title}|${publishedAt}`);
    if (!provider || !title || !summary || !/^https:\/\//.test(sourceUrl)) { skipped += 1; continue; }

    // Deduplicate against existing entries by source_url OR source_hash
    const existing = await c.env.DB.prepare(
      'SELECT id, source_hash FROM tls_provider_intel WHERE source_url = ? OR source_hash = ? LIMIT 1',
    ).bind(sourceUrl, sourceHash).first<{ id: string; source_hash: string | null }>();
    if (existing) {
      skipped += 1;
      continue;
    }

    const category = typeof item.category === 'string' && categories.has(item.category) ? item.category : 'hosting_provider';
    const state = typeof item.capability_state === 'string' && states.has(item.capability_state) ? item.capability_state : 'announced';
    const confidence = typeof item.confidence === 'string' && confidences.has(item.confidence) ? item.confidence : 'provider_commitment';
    const techs = Array.isArray(item.affected_technologies)
      ? item.affected_technologies.filter((t): t is string => typeof t === 'string').map(t => t.slice(0, 60))
      : [];
    const id = `intel-${sourceHash.slice(0, 16)}`;
    const res = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO tls_provider_intel (
         id, provider, category, title, published_at, effective_date, source_url, summary,
         affected_technologies_json, portfolio_applicability, capability_state, confidence,
         verified_at, recommended_action, review_status, source_hash, active, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, 1, ?)`,
    ).bind(
      id, provider, category, title, publishedAt,
      typeof item.effective_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(item.effective_date) ? item.effective_date.slice(0, 10) : null,
      sourceUrl, summary, JSON.stringify(techs),
      typeof item.portfolio_applicability === 'string' ? item.portfolio_applicability.slice(0, 400) : 'Pending human review',
      state, confidence, nowIso,
      typeof item.recommended_action === 'string' ? item.recommended_action.slice(0, 400) : 'Human review required before updating policies.',
      sourceHash, nowIso,
    ).run();
    if (Number(res.meta.changes ?? 0) > 0) added += 1;
    else skipped += 1;
  }

  return c.json({ items_added: added, items_skipped: skipped }, 201);
});

// --- Human Administrator Routes (`/api/admin/tls/*`) ---
export const tlsAdminRoutes = new Hono<ContextEnv>();

tlsAdminRoutes.get('/summary', async c => {
  return c.json(await summaryView(c.env.DB));
});

tlsAdminRoutes.get('/endpoints', async c => {
  const q = c.req.query();
  return c.json(await endpointsView(c.env.DB, {
    provider: q.provider || undefined,
    policy_status: q.policy_status || undefined,
    validity_status: q.validity_status || undefined,
    ca: q.ca || undefined,
    application: q.application || undefined,
    search: q.search || undefined,
    sort: q.sort || undefined,
    dir: q.dir === 'desc' ? 'desc' : 'asc',
  }));
});

tlsAdminRoutes.post('/endpoints', async c => {
  const body = await readJsonBody(c.req.raw);
  const hostname = typeof body.hostname === 'string' ? body.hostname.trim().toLowerCase() : '';
  const port = body.port === undefined ? 443 : Number(body.port);
  const id = normalizeEndpointId(hostname, port);
  const validProviders = new Set(['cloudflare', 'cloudflare-workers', 'cloudflare-pages', 'cloudflare-r2', 'github-pages', 'external', 'unknown']);
  const provider = typeof body.provider === 'string' && validProviders.has(body.provider) ? body.provider : 'unknown';
  const validProxy = new Set(['proxied', 'dns_only', 'direct', 'unknown']);
  const proxyStatus = typeof body.proxy_status === 'string' && validProxy.has(body.proxy_status) ? body.proxy_status : 'unknown';
  const apps = Array.isArray(body.applications)
    ? body.applications.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map(a => a.trim().slice(0, 80))
    : [];
  const eligible = body.monitoring_eligible === false ? 0 : 1;
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO tls_endpoints (
       id, hostname, port, provider, ownership, discovery_source, applications_json,
       proxy_status, monitoring_eligible, eligibility_reason, active, last_verified_at, notes, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider = excluded.provider,
       applications_json = excluded.applications_json,
       proxy_status = excluded.proxy_status,
       monitoring_eligible = excluded.monitoring_eligible,
       eligibility_reason = excluded.eligibility_reason,
       notes = excluded.notes,
       last_verified_at = excluded.last_verified_at,
       updated_at = excluded.updated_at`,
  ).bind(
    id, hostname, port, provider,
    typeof body.ownership === 'string' ? body.ownership.slice(0, 60) : 'first-party',
    typeof body.discovery_source === 'string' ? body.discovery_source.slice(0, 120) : 'manual',
    JSON.stringify(apps),
    proxyStatus,
    eligible,
    typeof body.eligibility_reason === 'string' ? body.eligibility_reason.slice(0, 200) : null,
    nowIso,
    typeof body.notes === 'string' ? body.notes.slice(0, 500) : null,
    nowIso,
    nowIso,
  ).run();

  return c.json({ id, hostname, port, provider, applications: apps, monitoring_eligible: eligible === 1 }, 201);
});

tlsAdminRoutes.get('/endpoints/:id', async c => {
  const id = decodeURIComponent(c.req.param('id'));
  const detail = await endpointDetailView(c.env.DB, id);
  if (!detail) throw new ApiError(404, 'not_found', 'Endpoint not found');
  return c.json(detail);
});

tlsAdminRoutes.patch('/endpoints/:id', async c => {
  const id = decodeURIComponent(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT id, monitoring_eligible, eligibility_reason, notes, active FROM tls_endpoints WHERE id = ?')
    .bind(id).first<{ id: string; monitoring_eligible: number; eligibility_reason: string | null; notes: string | null; active: number }>();
  if (!existing) throw new ApiError(404, 'not_found', 'Endpoint not found');
  const body = await readJsonBody(c.req.raw);
  const eligible = body.monitoring_eligible === undefined ? existing.monitoring_eligible : (body.monitoring_eligible ? 1 : 0);
  const active = body.active === undefined ? existing.active : (body.active ? 1 : 0);
  const reason = body.eligibility_reason === undefined
    ? existing.eligibility_reason
    : (typeof body.eligibility_reason === 'string' ? body.eligibility_reason.slice(0, 200) : null);
  const notes = body.notes === undefined
    ? existing.notes
    : (typeof body.notes === 'string' ? body.notes.slice(0, 500) : null);
  await c.env.DB.prepare(
    'UPDATE tls_endpoints SET monitoring_eligible = ?, eligibility_reason = ?, notes = ?, active = ?, updated_at = ? WHERE id = ?',
  ).bind(eligible, reason, notes, active, new Date().toISOString(), id).run();
  return c.json({ id, monitoring_eligible: eligible === 1, eligibility_reason: reason, notes, active: active === 1 });
});

tlsAdminRoutes.get('/trends', async c => {
  const days = Number(c.req.query('days') ?? 90);
  return c.json(await trendsView(c.env.DB, Number.isFinite(days) ? days : 90));
});

tlsAdminRoutes.get('/intel', async c => {
  return c.json(await intelView(c.env.DB));
});

tlsAdminRoutes.post('/intel', async c => {
  const body = await readJsonBody(c.req.raw);
  const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 80) : '';
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
  const sourceUrl = typeof body.source_url === 'string' ? body.source_url.trim() : '';
  const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, 1500) : '';
  const publishedAt = typeof body.published_at === 'string' ? body.published_at.trim() : '';
  if (!provider || !title || !summary || !/^https:\/\//.test(sourceUrl) || !/^\d{4}-\d{2}-\d{2}/.test(publishedAt)) {
    throw new ApiError(400, 'invalid_input', 'provider, title, summary, published_at (YYYY-MM-DD), and https source_url are required');
  }
  const categories = new Set(['browser_policy', 'ca_plan', 'hosting_provider', 'standard', 'milestone']);
  const states = new Set(['announced', 'experimental', 'scheduled', 'deployed', 'verified', 'mandatory_deadline']);
  const confidences = new Set(['verified_primary', 'draft_standard', 'provider_commitment', 'unverified']);
  const category = typeof body.category === 'string' && categories.has(body.category) ? body.category : 'hosting_provider';
  const state = typeof body.capability_state === 'string' && states.has(body.capability_state) ? body.capability_state : 'announced';
  const confidence = typeof body.confidence === 'string' && confidences.has(body.confidence) ? body.confidence : 'provider_commitment';
  const nowIso = new Date().toISOString();
  const id = `intel-${crypto.randomUUID().slice(0, 12)}`;
  const techs = Array.isArray(body.affected_technologies)
    ? body.affected_technologies.filter((t): t is string => typeof t === 'string').map(t => t.slice(0, 60))
    : [];

  await c.env.DB.prepare(
    `INSERT INTO tls_provider_intel (
       id, provider, category, title, published_at, effective_date, source_url, summary,
       affected_technologies_json, portfolio_applicability, capability_state, confidence,
       verified_at, recommended_action, active, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).bind(
    id, provider, category, title, publishedAt,
    typeof body.effective_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(body.effective_date) ? body.effective_date : null,
    sourceUrl, summary, JSON.stringify(techs),
    typeof body.portfolio_applicability === 'string' ? body.portfolio_applicability.slice(0, 400) : 'Pending review',
    state, confidence, nowIso,
    typeof body.recommended_action === 'string' ? body.recommended_action.slice(0, 400) : 'Review against active policy before changing compliance rules.',
    nowIso,
  ).run();
  return c.json({ id, provider, title, capability_state: state }, 201);
});

tlsAdminRoutes.post('/intel/:id/review', async c => {
  const id = decodeURIComponent(c.req.param('id'));
  const body = await readJsonBody(c.req.raw);
  const status = body.review_status === 'dismissed' ? 'dismissed' : 'reviewed';
  const effectiveDate = typeof body.effective_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.effective_date)
    ? body.effective_date
    : undefined;
  const nowIso = new Date().toISOString();
  const res = effectiveDate !== undefined
    ? await c.env.DB.prepare('UPDATE tls_provider_intel SET review_status = ?, effective_date = ?, verified_at = ?, updated_at = ? WHERE id = ?')
      .bind(status, effectiveDate, nowIso, nowIso, id).run()
    : await c.env.DB.prepare('UPDATE tls_provider_intel SET review_status = ?, verified_at = ?, updated_at = ? WHERE id = ?')
      .bind(status, nowIso, nowIso, id).run();
  if (Number(res.meta.changes ?? 0) === 0) throw new ApiError(404, 'not_found', 'Provider intelligence item not found');
  return c.json({ id, review_status: status, verified_at: nowIso });
});

tlsAdminRoutes.get('/alerts', async c => {
  const status = c.req.query('status');
  const rows = status && ['open', 'acknowledged', 'resolved'].includes(status)
    ? await c.env.DB.prepare('SELECT * FROM tls_alerts WHERE status = ? ORDER BY last_seen_at DESC LIMIT 100').bind(status).all()
    : await c.env.DB.prepare('SELECT * FROM tls_alerts ORDER BY CASE status WHEN \'open\' THEN 0 WHEN \'acknowledged\' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 100').all();
  const notifs = await c.env.DB.prepare('SELECT * FROM tls_notifications ORDER BY attempted_at DESC LIMIT 50').all();
  return c.json({ alerts: rows.results, notifications: notifs.results });
});

tlsAdminRoutes.post('/alerts/:id/acknowledge', async c => {
  const id = c.req.param('id');
  const user = c.get('user');
  const nowIso = new Date().toISOString();
  const res = await c.env.DB.prepare(
    "UPDATE tls_alerts SET status = 'acknowledged', acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND status = 'open'",
  ).bind(nowIso, user?.email ?? 'admin', id).run();
  if (Number(res.meta.changes ?? 0) === 0) throw new ApiError(404, 'not_found', 'Open alert not found');
  return c.json({ id, status: 'acknowledged', acknowledged_at: nowIso });
});

tlsAdminRoutes.post('/acknowledgments', async c => {
  const body = await readJsonBody(c.req.raw);
  const endpointId = typeof body.endpoint_id === 'string' ? body.endpoint_id.trim() : '';
  const ruleId = typeof body.rule_id === 'string' ? body.rule_id.trim() : '';
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  const kind = body.kind === 'exception' ? 'exception' : 'acknowledged';
  const expiresAt = typeof body.expires_at === 'string' && !Number.isNaN(Date.parse(body.expires_at)) ? body.expires_at : null;
  if (!endpointId || !ruleId || !reason) {
    throw new ApiError(400, 'invalid_input', 'endpoint_id, rule_id, and reason are required');
  }
  const ep = await c.env.DB.prepare('SELECT id FROM tls_endpoints WHERE id = ?').bind(endpointId).first();
  if (!ep) throw new ApiError(404, 'not_found', 'Endpoint not found');
  const user = c.get('user');
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO tls_acknowledgments (id, endpoint_id, rule_id, kind, reason, expires_at, created_by_user_id, created_by_email, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, endpointId, ruleId, kind, reason, expiresAt, user?.id ?? 'admin', user?.email ?? 'admin', nowIso).run();
  return c.json({ id, endpoint_id: endpointId, rule_id: ruleId, kind, reason, expires_at: expiresAt, created_at: nowIso }, 201);
});

tlsAdminRoutes.delete('/acknowledgments/:id', async c => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare('UPDATE tls_acknowledgments SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(new Date().toISOString(), id).run();
  if (Number(res.meta.changes ?? 0) === 0) throw new ApiError(404, 'not_found', 'Active acknowledgment not found');
  return c.json({ id, revoked: true });
});

tlsAdminRoutes.get('/settings', async c => {
  const [notifications, thresholds, milestones, scan_schedule] = await Promise.all([
    loadNotificationSettings(c.env.DB),
    loadThresholds(c.env.DB),
    loadOperationalMilestones(c.env.DB),
    loadScanSchedule(c.env.DB),
  ]);
  const rescans = await c.env.DB.prepare('SELECT * FROM tls_rescan_requests ORDER BY created_at DESC LIMIT 10').all();
  return c.json({
    notifications,
    thresholds,
    milestones,
    scan_schedule,
    probe_ingest_configured: Boolean(c.env.TLS_PROBE_INGEST_TOKEN && c.env.TLS_PROBE_INGEST_TOKEN.length >= 16),
    email_binding_configured: Boolean(c.env.EMAIL),
    github_dispatch_configured: Boolean(c.env.TLS_GITHUB_DISPATCH_TOKEN && c.env.TLS_GITHUB_REPO),
    recent_rescans: rescans.results,
  });
});

tlsAdminRoutes.put('/settings', async c => {
  const body = await readJsonBody(c.req.raw);
  const userId = c.get('user')?.id ?? 'admin';
  const now = new Date();
  if (body.notifications && typeof body.notifications === 'object' && !Array.isArray(body.notifications)) {
    const validated = validateNotificationSettings(body.notifications as Record<string, unknown>);
    await saveTlsSetting(c.env.DB, 'notifications', validated, userId, now);
  }
  if (body.thresholds && typeof body.thresholds === 'object' && !Array.isArray(body.thresholds)) {
    const validated = validateThresholds(body.thresholds as Record<string, unknown>);
    await saveTlsSetting(c.env.DB, 'thresholds', validated, userId, now);
  }
  if (body.milestones !== undefined) {
    const validated = validateOperationalMilestones(body.milestones);
    await saveTlsSetting(c.env.DB, 'milestones', validated, userId, now);
  }
  const [notifications, thresholds, milestones] = await Promise.all([
    loadNotificationSettings(c.env.DB),
    loadThresholds(c.env.DB),
    loadOperationalMilestones(c.env.DB),
  ]);
  return c.json({ notifications, thresholds, milestones });
});

tlsAdminRoutes.get('/report/weekly', async c => {
  return c.json(await buildWeeklyReport(c.env));
});

tlsAdminRoutes.post('/report/test-email', async c => {
  const settings = await loadNotificationSettings(c.env.DB);
  if (!settings.email_to) {
    throw new ApiError(400, 'recipient_required', 'Configure a notification recipient email before sending a test email');
  }
  const report = await buildWeeklyReport(c.env);
  const nowIso = new Date().toISOString();
  const subject = '[TEST] CF Lab — TLS & Cryptographic Readiness Report';
  await sendTransactionalEmail(c.env, {
    to: settings.email_to,
    subject,
    text: `TEST NOTIFICATION — Verifying CF Lab TLS Observatory email delivery.\n\n${report.text}`,
    html: `<p style="padding:8px 12px;background:#eff4ff;border:1px solid #c7d7fe;border-radius:6px"><strong>TEST NOTIFICATION</strong> — Verifying CF Lab TLS &amp; Cryptographic Readiness Observatory email delivery.</p>${report.html}`,
  });
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO tls_notifications (id, kind, alert_id, dedupe_key, recipient, subject, status, error_code, attempted_at)
     VALUES (?, 'weekly_digest', NULL, ?, ?, ?, 'sent', NULL, ?)`,
  ).bind(crypto.randomUUID(), `test:${nowIso}`, settings.email_to, subject, nowIso).run();
  return c.json({ sent: true, test: true, recipient: settings.email_to, subject });
});

tlsAdminRoutes.post('/report/weekly/send', async c => {
  const settings = await loadNotificationSettings(c.env.DB);
  if (!settings.email_to) {
    throw new ApiError(400, 'recipient_required', 'Configure a notification recipient email before sending a report');
  }
  const report = await buildWeeklyReport(c.env);
  const nowIso = new Date().toISOString();
  await sendTransactionalEmail(c.env, {
    to: settings.email_to,
    subject: report.subject,
    text: report.text,
    html: report.html,
  });
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO tls_notifications (id, kind, alert_id, dedupe_key, recipient, subject, status, error_code, attempted_at)
     VALUES (?, 'weekly_digest', NULL, ?, ?, ?, 'sent', NULL, ?)`,
  ).bind(crypto.randomUUID(), `manual:${nowIso}`, settings.email_to, report.subject, nowIso).run();
  return c.json({ sent: true, recipient: settings.email_to, subject: report.subject });
});

tlsAdminRoutes.post('/rescan', async c => {
  const body = await readJsonBody(c.req.raw).catch(() => ({} as Record<string, unknown>));
  const endpointId = typeof body.endpoint_id === 'string' && body.endpoint_id.trim() ? body.endpoint_id.trim() : null;
  if (endpointId) {
    const exists = await c.env.DB.prepare('SELECT id, hostname FROM tls_endpoints WHERE id = ?').bind(endpointId).first<{ id: string; hostname: string }>();
    if (!exists) throw new ApiError(404, 'not_found', 'Endpoint not found');
  }

  // Rate limit: max 4 on-demand rescans per hour across the portfolio.
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const recentCount = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM tls_rescan_requests WHERE created_at >= ?',
  ).bind(hourAgo).first<{ n: number }>();
  if (Number(recentCount?.n ?? 0) >= MAX_RESCANS_PER_HOUR) {
    throw new ApiError(429, 'rate_limited', `On-demand rescan limit reached (${MAX_RESCANS_PER_HOUR} per hour).`);
  }

  const user = c.get('user');
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const hostname = endpointId ? endpointId.split(':')[0] : null;
  const cliHint = hostname
    ? `node scripts/tls/probe.mjs --host ${hostname} --api-url https://cflab.aismallbizguru.com --submit`
    : 'node scripts/tls/probe.mjs --api-url https://cflab.aismallbizguru.com --submit';

  let status: 'queued' | 'dispatched' | 'failed' = 'queued';
  let dispatchMode = 'manual-runner';
  let detail = `Rescan queued (Cloudflare Workers cannot perform raw TLS handshake inspection). Run via GitHub Actions workflow_dispatch or CLI: ${cliHint}`;

  if (c.env.TLS_GITHUB_DISPATCH_TOKEN && c.env.TLS_GITHUB_REPO) {
    dispatchMode = 'github-actions-dispatch';
    try {
      const dispatchUrl = `https://api.github.com/repos/${c.env.TLS_GITHUB_REPO}/actions/workflows/tls-observatory.yml/dispatches`;
      const res = await fetch(dispatchUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${c.env.TLS_GITHUB_DISPATCH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'cflab-tls-observatory',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main', inputs: hostname ? { hostname } : {} }),
      });
      if (res.ok) {
        status = 'dispatched';
        detail = `Dispatched tls-observatory.yml on ${c.env.TLS_GITHUB_REPO}${hostname ? ` for ${hostname}` : ' (full portfolio)'}.`;
      } else {
        status = 'failed';
        detail = `GitHub Actions workflow_dispatch returned HTTP ${res.status}. Fallback CLI: ${cliHint}`;
      }
    } catch {
      status = 'failed';
      detail = `GitHub Actions workflow_dispatch request failed. Fallback CLI: ${cliHint}`;
    }
  }

  await c.env.DB.prepare(
    `INSERT INTO tls_rescan_requests (id, endpoint_id, requested_by_user_id, requested_by_email, status, dispatch_mode, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, endpointId, user?.id ?? 'admin', user?.email ?? 'admin', status, dispatchMode, detail, nowIso).run();

  return c.json({ id, endpoint_id: endpointId, status, dispatch_mode: dispatchMode, detail, created_at: nowIso }, 202);
});

tlsAdminRoutes.post('/ingest', async c => {
  const body = await readJsonBody(c.req.raw);
  const submission = validateRunSubmission(body);
  const ingested = await ingestProbeRun(c.env.DB, submission);
  const alerts = await evaluateTlsAlerts(c.env);
  return c.json({ ...ingested, ...alerts }, 201);
});

tlsAdminRoutes.get('/export', async c => {
  const format = (c.req.query('format') || 'json').toLowerCase();
  if (format === 'csv') {
    const csv = await exportPortfolioCsv(c.env.DB);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="cflab-tls-readiness.csv"',
      },
    });
  }
  const [summary, endpoints, intel] = await Promise.all([
    summaryView(c.env.DB),
    endpointsView(c.env.DB),
    intelView(c.env.DB),
  ]);
  return new Response(JSON.stringify({ summary, endpoints: endpoints.endpoints, policy: intel.active_policy, timeline: intel.timeline }, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="cflab-tls-readiness.json"',
    },
  });
});
