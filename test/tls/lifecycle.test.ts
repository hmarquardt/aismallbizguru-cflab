// Regression tests for TLS endpoint lifecycle management: confirmed retirement,
// temporary pause, reactivation, advisory acknowledgment, scheduled target
// selection, alert resolution semantics, historical preservation, inventory
// rediscovery protection, and authorization boundaries.

import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { createSession, requireHumanAdmin } from '../../src/auth/human';
import { summaryView, endpointsView, endpointDetailView } from '../../src/tls/queries';
import type { Bindings, EmailMessageBuilder } from '../../src/types';
import { CERT_GTS_ROOT_R4, CERT_GTS_WE1_P256_CA, DEFAULT_CAPS, makeCert, makeObservation } from './fixtures';

const app = createApp(requireHumanAdmin);
const PROBE_SECRET = 'tls-probe-test-secret-token-0123456789abcdef';
const rawBindings = env as unknown as Bindings & { TEST_MIGRATIONS: { name: string; queries: string[] }[] };

const RETIRED_HOST = 'karengpt.site';
const RETIRED_ID = `${RETIRED_HOST}:443`;

let sentEmails: EmailMessageBuilder[] = [];

function testBindings(extra: Partial<Bindings> = {}): Bindings {
  return {
    ...rawBindings,
    TLS_PROBE_INGEST_TOKEN: PROBE_SECRET,
    AUTH_PUBLIC_BASE_URL: 'https://cflab.aismallbizguru.com',
    AUTH_FROM_EMAIL: 'noreply@mail.aismallbizguru.com',
    EMAIL: {
      send: async (msg: EmailMessageBuilder) => {
        sentEmails.push(msg);
        return { messageId: `msg-${sentEmails.length}` };
      },
    },
    ...extra,
  };
}

async function seedHuman(isAdmin: boolean) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const email = `${isAdmin ? 'admin' : 'member'}-${id.slice(0, 8)}@example.com`;
  await rawBindings.DB.prepare('INSERT INTO users (id, email, password_hash, active, is_admin, created_at, updated_at) VALUES (?, ?, NULL, 1, ?, ?, ?)')
    .bind(id, email, isAdmin ? 1 : 0, now, now).run();
  const issued = await createSession(testBindings(), id);
  return { id, email, token: issued.token };
}

async function req(
  path: string,
  options: { method?: string; token?: string; body?: unknown; bindings?: Bindings } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return app.fetch(
    new Request(`https://cflab.aismallbizguru.com${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.bindings ?? testBindings(),
  );
}

beforeAll(async () => {
  await applyD1Migrations(rawBindings.DB, rawBindings.TEST_MIGRATIONS);
});

beforeEach(async () => {
  sentEmails = [];
  await rawBindings.DB.batch([
    rawBindings.DB.prepare('DELETE FROM tls_notifications'),
    rawBindings.DB.prepare('DELETE FROM tls_alerts'),
    rawBindings.DB.prepare('DELETE FROM tls_acknowledgments'),
    rawBindings.DB.prepare('DELETE FROM tls_endpoint_lifecycle_events'),
    rawBindings.DB.prepare('DELETE FROM tls_rescan_requests'),
    rawBindings.DB.prepare('DELETE FROM tls_observations'),
    rawBindings.DB.prepare('DELETE FROM tls_daily_summaries'),
    rawBindings.DB.prepare('DELETE FROM tls_probe_runs'),
    rawBindings.DB.prepare('DELETE FROM tls_chains'),
    rawBindings.DB.prepare('DELETE FROM tls_certificates'),
    // Restore the seeded inventory to its un-retired baseline between tests.
    rawBindings.DB.prepare("UPDATE tls_endpoints SET monitoring_eligible = 1, lifecycle_state = 'active', lifecycle_reason = NULL, lifecycle_changed_at = NULL, lifecycle_changed_by = NULL, active = 1"),
    rawBindings.DB.prepare("UPDATE tls_endpoints SET eligibility_reason = NULL WHERE eligibility_reason IN ('confirmed_retired', 'monitoring_paused')"),
    rawBindings.DB.prepare("UPDATE tls_endpoints SET eligibility_reason = 'potentially_retired_asset' WHERE id = ?").bind(RETIRED_ID),
    rawBindings.DB.prepare("UPDATE tls_settings SET value_json = '{\"enabled\":false,\"email_to\":\"\",\"weekly_digest_day_utc\":1,\"weekly_digest_hour_utc\":7,\"immediate_alerts\":true,\"recovery_alerts\":true}' WHERE key = 'notifications'"),
  ]);
});

async function enableNotifications(token: string) {
  const res = await req('/api/admin/tls/settings', {
    method: 'PUT',
    token,
    body: {
      notifications: {
        enabled: true,
        email_to: 'operator@example.com',
        weekly_digest_day_utc: 1,
        weekly_digest_hour_utc: 7,
        immediate_alerts: true,
        recovery_alerts: true,
      },
    },
  });
  expect(res.status).toBe(200);
}

// Two consecutive ENOTFOUND probes reproduce the production alert for a dead host.
async function ingestDeadHost() {
  const runs: [string, string][] = [
    ['run-dead-0', '2026-12-04T16:00:00.000Z'],
    ['run-dead-1', '2026-12-05T05:23:00.000Z'],
  ];
  for (const [runId, startedAt] of runs) {
    const res = await req('/api/tls/ingest', {
      method: 'POST',
      token: PROBE_SECRET,
      body: {
        run_id: runId,
        probe_location: 'github-actions-ubuntu-24.04',
        probe_version: '1.0.0',
        capabilities: DEFAULT_CAPS,
        trigger: 'scheduled',
        started_at: startedAt,
        observations: [makeObservation({
          hostname: RETIRED_HOST,
          observed_at: startedAt,
          dns_ok: false,
          tls_ok: false,
          dns_error: 'ENOTFOUND',
          presented_chain: [],
          validated_chain: [],
        })],
      },
    });
    expect(res.status).toBe(201);
  }
}

async function probeFailureAlert() {
  const row = await rawBindings.DB.prepare(
    "SELECT id, status, resolution_kind, resolution_note FROM tls_alerts WHERE rule_id = 'probe-failure-streak' AND endpoint_id = ?",
  ).bind(RETIRED_ID).first<{ id: string; status: string; resolution_kind: string | null; resolution_note: string | null }>();
  expect(row).toBeTruthy();
  return row!;
}

async function endpointRow() {
  const row = await rawBindings.DB.prepare('SELECT * FROM tls_endpoints WHERE id = ?')
    .bind(RETIRED_ID).first<{
      monitoring_eligible: number; eligibility_reason: string | null; active: number;
      lifecycle_state: string; lifecycle_reason: string | null; notes: string | null;
    }>();
  expect(row).toBeTruthy();
  return row!;
}

async function probeTargetIds(token = PROBE_SECRET) {
  const res = await req('/api/tls/targets', { token });
  expect(res.status).toBe(200);
  const data = await res.json<{ targets: { id: string; hostname: string }[] }>();
  return data.targets.map(t => t.id);
}
describe('TLS endpoint lifecycle: retirement, pause, reactivation, and alert semantics', () => {
  it('rejects unauthenticated, non-administrator, and probe-token lifecycle changes', async () => {
    const member = await seedHuman(false);

    expect((await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', body: { monitoring_status: 'retired', reason: 'should not apply' },
    })).status).toBe(401);

    expect((await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: member.token, body: { monitoring_status: 'retired', reason: 'should not apply' },
    })).status).toBe(403);

    // The scoped probe token can never administer endpoints.
    expect((await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: PROBE_SECRET, body: { monitoring_status: 'retired', reason: 'should not apply' },
    })).status).toBe(401);

    const row = await endpointRow();
    expect(row.lifecycle_state).toBe('active');
    expect(row.monitoring_eligible).toBe(1);
  });

  it('requires an operator reason and a valid lifecycle state', async () => {
    const admin = await seedHuman(true);

    const noReason = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token, body: { monitoring_status: 'retired' },
    });
    expect(noReason.status).toBe(400);
    expect((await noReason.json<{ error: { code: string } }>()).error.code).toBe('reason_required');

    const shortReason = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token, body: { monitoring_status: 'paused', reason: 'ok' },
    });
    expect(shortReason.status).toBe(400);

    const badStatus = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token, body: { monitoring_status: 'deleted', reason: 'invalid state value' },
    });
    expect(badStatus.status).toBe(400);

    const conflicting = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token, body: { monitoring_status: 'retired', monitoring_eligible: false, reason: 'conflicting input' },
    });
    expect(conflicting.status).toBe(400);

    const missing = await req('/api/admin/tls/endpoints/not-a-host:443', {
      method: 'PATCH', token: admin.token, body: { monitoring_status: 'retired', reason: 'unknown endpoint' },
    });
    expect(missing.status).toBe(404);

    const row = await endpointRow();
    expect(row.lifecycle_state).toBe('active');
    const events = await rawBindings.DB.prepare('SELECT COUNT(*) AS n FROM tls_endpoint_lifecycle_events').first<{ n: number }>();
    expect(Number(events?.n ?? 0)).toBe(0);
  });

  it('confirms retirement: excludes probes/denominators, closes alerts administratively, preserves history', async () => {
    const admin = await seedHuman(true);
    await enableNotifications(admin.token);

    await ingestDeadHost();
    const alertBefore = await probeFailureAlert();
    expect(alertBefore.status).toBe('open');
    const emailsBeforeRetirement = sentEmails.length;
    expect(emailsBeforeRetirement).toBeGreaterThanOrEqual(1);
    expect(await probeTargetIds()).toContain(RETIRED_ID);

    const summaryBefore = await summaryView(rawBindings.DB);
    const notesBefore = (await endpointRow()).notes;

    const res = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH',
      token: admin.token,
      body: {
        monitoring_status: 'retired',
        reason: 'Domain karengpt.site intentionally allowed to expire on 2026-12-05; permanently retired.',
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json<{
      lifecycle_state: string; monitoring_eligible: boolean; eligibility_reason: string | null;
      changed: boolean; alerts_resolved: number; recovery_notifications_sent: boolean; lifecycle_event_id: string;
    }>();
    expect(body.changed).toBe(true);
    expect(body.lifecycle_state).toBe('retired');
    expect(body.monitoring_eligible).toBe(false);
    expect(body.eligibility_reason).toBe('confirmed_retired');
    expect(body.alerts_resolved).toBe(1);
    expect(body.recovery_notifications_sent).toBe(false);
    expect(body.lifecycle_event_id).toBeTruthy();

    // Endpoint row: retired, still in the inventory, previous notes preserved.
    const row = await endpointRow();
    expect(row.lifecycle_state).toBe('retired');
    expect(row.monitoring_eligible).toBe(0);
    expect(row.eligibility_reason).toBe('confirmed_retired');
    expect(row.active).toBe(1);
    expect(row.notes).toBe(notesBefore);
    expect(row.lifecycle_reason).toContain('intentionally allowed to expire');

    // The outstanding alert is closed as administrative retirement, not recovery.
    const alertAfter = await probeFailureAlert();
    expect(alertAfter.status).toBe('resolved');
    expect(alertAfter.resolution_kind).toBe('administrative_retirement');
    expect(alertAfter.resolution_note).toContain('administrative retirement');

    // Retirement generates no notification at all — least of all a recovery.
    expect(sentEmails.length).toBe(emailsBeforeRetirement);
    expect(sentEmails.some(m => /RESOLVED|RECOVERY/i.test(m.subject))).toBe(false);

    // Scheduled probe targets no longer include the retired endpoint.
    expect(await probeTargetIds()).not.toContain(RETIRED_ID);

    // Denominators and actionable reporting exclude it.
    const summaryAfter = await summaryView(rawBindings.DB);
    expect(summaryAfter.coverage.denominator).toBe(summaryBefore.coverage.denominator - 1);
    expect(summaryAfter.totals.retired_endpoints).toBe(1);
    expect(summaryAfter.validity.unreachable).toBe(0);

    // Inventory still lists it, clearly labelled and not actionable.
    const inventory = await endpointsView(rawBindings.DB);
    const retiredItem = inventory.endpoints.find(e => e.id === RETIRED_ID)!;
    expect(retiredItem.lifecycle_state).toBe('retired');
    expect(retiredItem.monitored).toBe(false);
    expect(retiredItem.requires_operator_action).toBe(false);
    expect(retiredItem.policy_status).toBe('not_applicable');
    expect(retiredItem.recommended_action).toMatch(/Retired/);

    // Historical observations and the audit trail remain readable.
    const detail = await endpointDetailView(rawBindings.DB, RETIRED_ID);
    expect(detail).toBeTruthy();
    expect(detail!.endpoint.monitoring_eligible).toBe(false);
    expect(detail!.endpoint.monitoring_status).toBe('retired');
    expect(detail!.recent_observations.length).toBe(2);
    expect(detail!.latest_observation?.dns_error).toBe('ENOTFOUND');
    expect(detail!.lifecycle_events.length).toBe(1);
    expect(detail!.lifecycle_events[0]!.action).toBe('retire');
    expect(detail!.lifecycle_events[0]!.actor_email).toBe(admin.email);
    expect(detail!.lifecycle_events[0]!.alerts_resolved).toBe(1);
  });

  it('pauses and reactivates monitoring and keeps the audit trail complete', async () => {
    const admin = await seedHuman(true);
    await ingestDeadHost();
    expect(await probeTargetIds()).toContain(RETIRED_ID);

    const paused = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'paused', reason: 'Registrar transfer in progress until 2026-12-12.' },
    });
    expect(paused.status).toBe(200);
    expect((await endpointRow()).lifecycle_state).toBe('paused');
    expect((await endpointRow()).eligibility_reason).toBe('monitoring_paused');
    expect(await probeTargetIds()).not.toContain(RETIRED_ID);
    const alertPaused = await probeFailureAlert();
    expect(alertPaused.status).toBe('resolved');
    expect(alertPaused.resolution_kind).toBe('monitoring_paused');

    const reactivated = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'active', reason: 'Registrar transfer complete; monitoring resumes.' },
    });
    expect(reactivated.status).toBe(200);
    const row = await endpointRow();
    expect(row.lifecycle_state).toBe('active');
    expect(row.monitoring_eligible).toBe(1);
    expect(row.eligibility_reason).toBeNull();
    expect(await probeTargetIds()).toContain(RETIRED_ID);

    // Both transitions are audited, in order, with reasons and actors.
    const events = await rawBindings.DB.prepare(
      'SELECT action, previous_lifecycle_state, new_lifecycle_state, reason, actor_email FROM tls_endpoint_lifecycle_events WHERE endpoint_id = ? ORDER BY created_at ASC',
    ).bind(RETIRED_ID).all<{ action: string; previous_lifecycle_state: string; new_lifecycle_state: string; reason: string; actor_email: string }>();
    expect(events.results).toHaveLength(2);
    expect(events.results[0]!.action).toBe('pause');
    expect(events.results[0]!.new_lifecycle_state).toBe('paused');
    expect(events.results[1]!.action).toBe('reactivate');
    expect(events.results[1]!.new_lifecycle_state).toBe('active');
    expect(events.results[1]!.reason).toContain('monitoring resumes');
    expect(events.results[1]!.actor_email).toBe(admin.email);
  });

  it('prevents inventory rediscovery from silently reactivating a retired endpoint', async () => {
    const admin = await seedHuman(true);
    await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'retired', reason: 'Domain expired intentionally; permanently retired.' },
    });

    // Discovery/manual upsert without an explicit lifecycle request is preserved.
    const upsert = await req('/api/admin/tls/endpoints', {
      method: 'POST', token: admin.token,
      body: {
        hostname: RETIRED_HOST,
        port: 443,
        provider: 'github-pages',
        applications: ['KarenGPT'],
        discovery_source: 'github-pages',
        monitoring_eligible: true,
      },
    });
    expect(upsert.status).toBe(201);
    const upsertBody = await upsert.json<{ lifecycle_preserved: boolean; lifecycle_state: string; monitoring_eligible: boolean }>();
    expect(upsertBody.lifecycle_preserved).toBe(true);
    expect(upsertBody.lifecycle_state).toBe('retired');
    expect(upsertBody.monitoring_eligible).toBe(false);

    const row = await endpointRow();
    expect(row.lifecycle_state).toBe('retired');
    expect(row.monitoring_eligible).toBe(0);
    const preserved = await rawBindings.DB.prepare(
      "SELECT action, reason FROM tls_endpoint_lifecycle_events WHERE endpoint_id = ? AND action = 'rediscovery_preserved'",
    ).bind(RETIRED_ID).first<{ action: string; reason: string }>();
    expect(preserved?.action).toBe('rediscovery_preserved');

    // Probe ingest for the retired hostname also cannot revive it.
    await ingestDeadHost();
    expect((await endpointRow()).lifecycle_state).toBe('retired');
    expect(await probeTargetIds()).not.toContain(RETIRED_ID);

    // Only an explicit, reasoned operator request reactivates it.
    const explicit = await req('/api/admin/tls/endpoints', {
      method: 'POST', token: admin.token,
      body: { hostname: RETIRED_HOST, port: 443, monitoring_status: 'active', reason: 'Domain re-registered; resume monitoring.' },
    });
    expect(explicit.status).toBe(201);
    expect((await endpointRow()).lifecycle_state).toBe('active');
    expect(await probeTargetIds()).toContain(RETIRED_ID);
  });

  it('advisory acknowledgment alone never changes monitoring or closes an open alert', async () => {
    const admin = await seedHuman(true);
    await enableNotifications(admin.token);
    await ingestDeadHost();
    expect((await probeFailureAlert()).status).toBe('open');
    const emailsBeforeAck = sentEmails.length;
    const summaryBefore = await summaryView(rawBindings.DB);

    const ack = await req('/api/admin/tls/acknowledgments', {
      method: 'POST', token: admin.token,
      body: {
        endpoint_id: RETIRED_ID,
        rule_id: 'probe-failure-streak',
        kind: 'acknowledged',
        reason: 'Acknowledged the unreachable host while confirming retirement.',
      },
    });
    expect(ack.status).toBe(201);

    // The acknowledgment is recorded, but monitoring and alert state are untouched.
    const row = await endpointRow();
    expect(row.monitoring_eligible).toBe(1);
    expect(row.lifecycle_state).toBe('active');
    expect((await probeFailureAlert()).status).toBe('open');
    expect(await probeTargetIds()).toContain(RETIRED_ID);
    const summaryAfter = await summaryView(rawBindings.DB);
    expect(summaryAfter.coverage.denominator).toBe(summaryBefore.coverage.denominator);
    expect(sentEmails.length).toBe(emailsBeforeAck);

    // Confirmed retirement is what actually excludes the endpoint.
    const retire = await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'retired', reason: 'Confirmed intentional domain expiration 2026-12-05.' },
    });
    expect(retire.status).toBe(200);
    expect((await probeFailureAlert()).resolution_kind).toBe('administrative_retirement');

    // The acknowledgment record itself is preserved as history.
    const acks = await rawBindings.DB.prepare(
      'SELECT rule_id, reason, revoked_at FROM tls_acknowledgments WHERE endpoint_id = ?',
    ).bind(RETIRED_ID).all<{ rule_id: string; reason: string; revoked_at: string | null }>();
    expect(acks.results).toHaveLength(1);
    expect(acks.results[0]!.rule_id).toBe('probe-failure-streak');
    expect(acks.results[0]!.revoked_at).toBeNull();
  });

  it('reducing a correlated policy incident by retirement never reports a partial recovery', async () => {
    const admin = await seedHuman(true);
    await enableNotifications(admin.token);
    const b = testBindings();

    const we1Observation = (hostname: string, observedAt: string) => {
      const fp = `leaf_${hostname.slice(0, 6)}_` + '9'.repeat(45);
      return makeObservation({
        hostname,
        observed_at: observedAt,
        presented_chain: [makeCert({ fingerprint_sha256: fp, subject_cn: hostname }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
        validated_chain: [makeCert({ fingerprint_sha256: fp, subject_cn: hostname }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
      });
    };

    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-correlated-1', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T10:00:00.000Z',
        observations: [
          we1Observation('cflab.aismallbizguru.com', '2026-12-04T10:00:00.000Z'),
          we1Observation('analytics.aismallbizguru.com', '2026-12-04T10:00:00.000Z'),
        ],
      },
    });
    const emailsAfterIncident = sentEmails.length;
    expect(emailsAfterIncident).toBeGreaterThanOrEqual(1);
    const openBefore = await rawBindings.DB.prepare(
      "SELECT affected_count FROM tls_alerts WHERE rule_id = 'policy-noncompliant' AND status = 'open'",
    ).first<{ affected_count: number }>();
    expect(openBefore?.affected_count).toBe(2);

    // Retiring one affected endpoint shrinks the incident without emailing a "recovery".
    const retireOne = await req('/api/admin/tls/endpoints/cflab.aismallbizguru.com:443', {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'retired', reason: 'Operator confirmed this host is retired.' },
    });
    expect(retireOne.status).toBe(200);
    expect(sentEmails.length).toBe(emailsAfterIncident);
    expect(sentEmails.some(m => /PARTIAL RECOVERY|RESOLVED/i.test(m.subject))).toBe(false);
    const openAfter = await rawBindings.DB.prepare(
      "SELECT affected_count FROM tls_alerts WHERE rule_id = 'policy-noncompliant' AND status = 'open'",
    ).first<{ affected_count: number }>();
    expect(openAfter?.affected_count).toBe(1);

    // Excluding the last affected endpoint closes the incident administratively.
    const retireTwo = await req('/api/admin/tls/endpoints/analytics.aismallbizguru.com:443', {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'retired', reason: 'Operator confirmed this host is retired too.' },
    });
    expect(retireTwo.status).toBe(200);
    const closed = await rawBindings.DB.prepare(
      "SELECT status, resolution_kind FROM tls_alerts WHERE rule_id = 'policy-noncompliant'",
    ).first<{ status: string; resolution_kind: string | null }>();
    expect(closed?.status).toBe('resolved');
    expect(['monitoring_disabled', 'administrative_retirement']).toContain(closed?.resolution_kind);
    expect(sentEmails.some(m => /PARTIAL RECOVERY|RESOLVED/i.test(m.subject))).toBe(false);
  });

  it('exports lifecycle state in the CSV so retired endpoints are never counted as healthy', async () => {
    const admin = await seedHuman(true);
    await req(`/api/admin/tls/endpoints/${RETIRED_ID}`, {
      method: 'PATCH', token: admin.token,
      body: { monitoring_status: 'retired', reason: 'Domain intentionally expired; permanently retired.' },
    });
    const csvRes = await req('/api/admin/tls/export?format=csv', { token: admin.token });
    expect(csvRes.status).toBe(200);
    const csv = await csvRes.text();
    const lines = csv.split('\n');
    expect(lines[0]).toContain('lifecycle_state');
    const retiredLine = lines.find(line => line.startsWith(`${RETIRED_HOST},`));
    expect(retiredLine).toBeTruthy();
    expect(retiredLine).toContain(',retired,false,');
  });
});

