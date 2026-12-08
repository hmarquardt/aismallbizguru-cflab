import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { createSession, requireHumanAdmin } from '../../src/auth/human';
import { buildWeeklyReport, evaluateTlsAlerts, runTlsDailyMaintenance } from '../../src/tls/alerts';
import type { Bindings, EmailMessageBuilder } from '../../src/types';
import {
  CERT_GTS_ROOT_R4,
  CERT_GTS_WE1_P256_CA,
  CERT_ISRG_ROOT_X1,
  CERT_LE_YR1_RSA_CA,
  DEFAULT_CAPS,
  makeCert,
  makeObservation,
} from './fixtures';

const app = createApp(requireHumanAdmin);
const PROBE_SECRET = 'tls-probe-test-secret-token-0123456789abcdef';
const rawBindings = env as unknown as Bindings & {
  TEST_MIGRATIONS: { name: string; queries: string[] }[];
};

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

async function seedUser(isAdmin: boolean) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const email = `${isAdmin ? 'admin' : 'member'}-${id.slice(0, 8)}@example.com`;
  await rawBindings.DB.prepare('INSERT INTO users (id, email, password_hash, active, is_admin, created_at, updated_at) VALUES (?, ?, NULL, 1, ?, ?, ?)')
    .bind(id, email, isAdmin ? 1 : 0, now, now).run();
  const issued = await createSession(testBindings(), id);
  return { user: { id, email }, token: issued.token };
}

beforeAll(async () => {
  await applyD1Migrations(rawBindings.DB, rawBindings.TEST_MIGRATIONS);
});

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

// Pin wall-clock Date to the fixture baseline (2026-12-04T12:30Z) so tests that
// ingest 2026-12-04 probe runs do not spuriously trip the 36h stale-monitoring
// alert rule as calendar time advances.
const FIXTURE_NOW = new Date('2026-12-04T12:30:00.000Z');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: FIXTURE_NOW });
  sentEmails = [];
  // Clean dynamic TLS run/alert tables while keeping seeded inventory/policies/intel intact.
  await rawBindings.DB.batch([
    rawBindings.DB.prepare('DELETE FROM tls_notifications'),
    rawBindings.DB.prepare('DELETE FROM tls_alerts'),
    rawBindings.DB.prepare('DELETE FROM tls_acknowledgments'),
    rawBindings.DB.prepare('DELETE FROM tls_rescan_requests'),
    rawBindings.DB.prepare('DELETE FROM tls_observations'),
    rawBindings.DB.prepare('DELETE FROM tls_daily_summaries'),
    rawBindings.DB.prepare('DELETE FROM tls_probe_runs'),
    rawBindings.DB.prepare('DELETE FROM tls_chains'),
    rawBindings.DB.prepare('DELETE FROM tls_certificates'),
    rawBindings.DB.prepare("UPDATE tls_settings SET value_json = '{\"enabled\":false,\"email_to\":\"\",\"weekly_digest_day_utc\":1,\"weekly_digest_hour_utc\":7,\"immediate_alerts\":true,\"recovery_alerts\":true}' WHERE key = 'notifications'"),
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TLS Observatory API, persistence, auth, alerting, and recovery', () => {
  it('enforces authentication and authorization boundaries strictly', async () => {
    const nonAdmin = await seedUser(false);
    // Unauthenticated rejected
    expect((await req('/api/admin/tls/summary')).status).toBe(401);
    expect((await req('/api/admin/tls/export')).status).toBe(401);
    expect((await req('/api/tls/targets')).status).toBe(401);
    expect((await req('/api/tls/ingest', { method: 'POST', body: {} })).status).toBe(401);

    // Non-admin human user rejected
    expect((await req('/api/admin/tls/summary', { token: nonAdmin.token })).status).toBe(403);
    expect((await req('/api/admin/tls/endpoints', { token: nonAdmin.token })).status).toBe(403);

    // Unconfigured probe token fails closed (503)
    const noSecret = testBindings({ TLS_PROBE_INGEST_TOKEN: '' });
    expect((await req('/api/tls/targets', { token: PROBE_SECRET, bindings: noSecret })).status).toBe(503);

    // Wrong probe token rejected
    expect((await req('/api/tls/targets', { token: 'wrong-token' })).status).toBe(401);

    // Probe token cannot access admin routes
    expect((await req('/api/admin/tls/summary', { token: PROBE_SECRET })).status).toBe(401);

    // Valid probe token works on /api/tls/targets
    const okTargets = await req('/api/tls/targets', { token: PROBE_SECRET });
    expect(okTargets.status).toBe(200);
    const data = await okTargets.json<{ targets: { id: string; hostname: string }[] }>();
    expect(data.targets.length).toBeGreaterThanOrEqual(40);
    expect(data.targets.some(t => t.hostname === 'cflab.aismallbizguru.com')).toBe(true);
    expect(data.targets.some(t => t.hostname === 'hmarquardt.github.io')).toBe(true);
  });

  it('ingests probe runs idempotently, deduplicates certificates/chains, and exposes full detail', async () => {
    const admin = await seedUser(true);
    const runPayload = {
      run_id: 'run-idempotent-1',
      probe_location: 'github-actions-us',
      probe_version: '1.0.0',
      node_version: 'v24.0.0',
      openssl_version: '3.5.0',
      capabilities: DEFAULT_CAPS,
      trigger: 'scheduled',
      started_at: '2026-12-04T12:00:00.000Z',
      finished_at: '2026-12-04T12:00:10.000Z',
      observations: [
        makeObservation({ hostname: 'hanksjunkdrawer.com' }),
        makeObservation({
          hostname: 'cflab.aismallbizguru.com',
          presented_chain: [makeCert({ fingerprint_sha256: 'leaf_cflab_' + '1'.repeat(53), subject_cn: 'aismallbizguru.com' }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
          validated_chain: [makeCert({ fingerprint_sha256: 'leaf_cflab_' + '1'.repeat(53), subject_cn: 'aismallbizguru.com' }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
        }),
      ],
    };

    const first = await req('/api/tls/ingest', { method: 'POST', token: PROBE_SECRET, body: runPayload });
    expect(first.status).toBe(201);
    const firstJson = await first.json<{ observations_ingested: number; observations_skipped: number }>();
    expect(firstJson.observations_ingested).toBe(2);
    expect(firstJson.observations_skipped).toBe(0);

    // Duplicate submission of identical run_id is a clean no-op
    const second = await req('/api/tls/ingest', { method: 'POST', token: PROBE_SECRET, body: runPayload });
    expect(second.status).toBe(201);
    const secondJson = await second.json<{ observations_ingested: number; observations_skipped: number }>();
    expect(secondJson.observations_ingested).toBe(0);
    expect(secondJson.observations_skipped).toBe(2);

    // Summary exposes explicit denominators and unknown counts
    const summaryRes = await req('/api/admin/tls/summary', { token: admin.token });
    expect(summaryRes.status).toBe(200);
    const summary = await summaryRes.json<{
      coverage: { denominator: number; pq_kex: { verified: number; unknown_total: number }; mtc: { probe_insufficient: number } };
      compliance: { compliant: number; noncompliant: number };
    }>();
    expect(summary.coverage.denominator).toBeGreaterThanOrEqual(40);
    expect(summary.coverage.pq_kex.verified).toBe(2);
    expect(summary.coverage.pq_kex.unknown_total).toBe(summary.coverage.denominator - 2);
    expect(summary.compliance.compliant).toBe(1);
    expect(summary.compliance.noncompliant).toBe(1);

    // Endpoint detail exposes presented vs validated chain and rule evidence
    const detailRes = await req('/api/admin/tls/endpoints/cflab.aismallbizguru.com:443', { token: admin.token });
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json<{
      presented_chain: { subject_cn: string }[];
      validated_chain: { subject_cn: string }[];
      latest_observation: { policy_status: string; mtc_status: string };
    }>();
    expect(detail.latest_observation.policy_status).toBe('noncompliant');
    expect(detail.latest_observation.mtc_status).toBe('probe_insufficient');
    expect(detail.validated_chain.some(c => c.subject_cn === 'WE1')).toBe(true);
  });

  it('tracks compliance regression, deduplicates emails, and sends recovery notification on resolution', async () => {
    const admin = await seedUser(true);
    // Enable email notifications explicitly
    const setRes = await req('/api/admin/tls/settings', {
      method: 'PUT',
      token: admin.token,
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
    expect(setRes.status).toBe(200);

    const b = testBindings();

    // Run 1: compliant on hanksjunkdrawer.com
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-r1', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T10:00:00.000Z',
        observations: [makeObservation({ hostname: 'hanksjunkdrawer.com', observed_at: '2026-12-04T10:00:00.000Z' })],
      },
    });
    expect(sentEmails).toHaveLength(0);

    // Run 2: regresses to GTS WE1 (noncompliant) + drops PQ KEX to X25519
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-r2', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T11:00:00.000Z',
        observations: [makeObservation({
          hostname: 'hanksjunkdrawer.com',
          observed_at: '2026-12-04T11:00:00.000Z',
          key_exchange_group: 'X25519',
          presented_chain: [makeCert({ fingerprint_sha256: 'leaf_reg_' + '2'.repeat(55) }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
          validated_chain: [makeCert({ fingerprint_sha256: 'leaf_reg_' + '2'.repeat(55) }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
        })],
      },
    });
    const emailsAfterRegression = sentEmails.length;
    expect(emailsAfterRegression).toBeGreaterThanOrEqual(2); // noncompliance + regression + PQ KEX loss + CA change

    // Run 3: same bad state -> deduplicated, zero additional emails sent!
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-r3', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T11:30:00.000Z',
        observations: [makeObservation({
          hostname: 'hanksjunkdrawer.com',
          observed_at: '2026-12-04T11:30:00.000Z',
          key_exchange_group: 'X25519',
          presented_chain: [makeCert({ fingerprint_sha256: 'leaf_reg_' + '2'.repeat(55) }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
          validated_chain: [makeCert({ fingerprint_sha256: 'leaf_reg_' + '2'.repeat(55) }), CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
        })],
      },
    });
    expect(sentEmails.length).toBe(emailsAfterRegression);

    // Run 4: recovers back to compliant Let's Encrypt YE2 + X25519MLKEM768 -> sends RESOLVED recovery email!
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-r4', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T12:00:00.000Z',
        observations: [makeObservation({ hostname: 'hanksjunkdrawer.com', observed_at: '2026-12-04T12:00:00.000Z' })],
      },
    });
    expect(sentEmails.some(m => m.subject.includes('RESOLVED'))).toBe(true);
  });

  it('respects retry threshold for transient probe failures and alerts only on streak', async () => {
    const b = testBindings();
    // Single failure -> no probe-failure-streak alert (default threshold = 2)
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-f1', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T10:00:00.000Z',
        observations: [makeObservation({ hostname: 'karengpt.site', observed_at: '2026-12-04T10:00:00.000Z', dns_ok: false, tls_ok: false, dns_error: 'ENOTFOUND', presented_chain: [], validated_chain: [] })],
      },
    });
    const afterOne = await rawBindings.DB.prepare("SELECT COUNT(*) AS n FROM tls_alerts WHERE rule_id = 'probe-failure-streak'").first<{ n: number }>();
    expect(Number(afterOne?.n ?? 0)).toBe(0);

    // Second consecutive failure -> opens alert!
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-f2', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T11:00:00.000Z',
        observations: [makeObservation({ hostname: 'karengpt.site', observed_at: '2026-12-04T11:00:00.000Z', dns_ok: false, tls_ok: false, dns_error: 'ENOTFOUND', presented_chain: [], validated_chain: [] })],
      },
    });
    const afterTwo = await rawBindings.DB.prepare("SELECT COUNT(*) AS n FROM tls_alerts WHERE rule_id = 'probe-failure-streak' AND status = 'open'").first<{ n: number }>();
    expect(Number(afterTwo?.n ?? 0)).toBe(1);
  });

  it('enforces rescan rate limits, exports CSV/JSON safely, and builds the weekly report', async () => {
    const admin = await seedUser(true);
    for (let i = 0; i < 4; i += 1) {
      const res = await req('/api/admin/tls/rescan', { method: 'POST', token: admin.token, body: { endpoint_id: 'cflab.aismallbizguru.com:443' } });
      expect(res.status).toBe(202);
    }
    const fifth = await req('/api/admin/tls/rescan', { method: 'POST', token: admin.token, body: {} });
    expect(fifth.status).toBe(429);

    const csvRes = await req('/api/admin/tls/export?format=csv', { token: admin.token });
    expect(csvRes.status).toBe(200);
    const csv = await csvRes.text();
    expect(csv).toContain('hostname,port,provider,applications');
    expect(csv).toContain('cflab.aismallbizguru.com');

    const jsonRes = await req('/api/admin/tls/export?format=json', { token: admin.token });
    expect(jsonRes.status).toBe(200);

    const report = await buildWeeklyReport(testBindings(), new Date('2026-12-07T07:00:00.000Z'));
    expect(report.subject).toBe('CF Lab — TLS & Cryptographic Readiness Report');
    expect(report.text).toContain('Overall Portfolio Health');
    expect(report.text).toContain('Upcoming Operational Milestones & Policy Deadlines');
    expect(report.text).toContain('Post-Quantum Adoption Progress');
    expect(report.text).toContain('https://cflab.aismallbizguru.com/tls-readiness');

    // Daily maintenance runs cleanly on Monday UTC without error when notifications disabled
    const maint = await runTlsDailyMaintenance(testBindings(), new Date('2026-12-07T07:00:00.000Z'));
    expect(maint.weekly_digest_sent).toBe(false);
    expect(await evaluateTlsAlerts(testBindings())).toBeDefined();
  });

  it('records and revokes operator acknowledgments and supports routine same-CA renewal without alert spam', async () => {
    const admin = await seedUser(true);
    const ackRes = await req('/api/admin/tls/acknowledgments', {
      method: 'POST', token: admin.token,
      body: { endpoint_id: 'cflab.aismallbizguru.com:443', rule_id: 'policy-noncompliant', kind: 'acknowledged', reason: 'Tracking GTS WE1 rotation' },
    });
    expect(ackRes.status).toBe(201);
    const ack = await ackRes.json<{ id: string }>();

    const delRes = await req(`/api/admin/tls/acknowledgments/${ack.id}`, { method: 'DELETE', token: admin.token });
    expect(delRes.status).toBe(200);

    // Same-CA renewal (different leaf fingerprint, identical Let's Encrypt YR1 CA) raises no ca-chain-change alert
    const leaf1 = makeCert({ fingerprint_sha256: 'leaf_ren1_' + '7'.repeat(54), public_key_algorithm: 'RSA', public_key_curve: null, public_key_bits: 2048 });
    const leaf2 = makeCert({ fingerprint_sha256: 'leaf_ren2_' + '8'.repeat(54), public_key_algorithm: 'RSA', public_key_curve: null, public_key_bits: 2048 });
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET,
      body: {
        run_id: 'run-ren1', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T08:00:00.000Z',
        observations: [makeObservation({ hostname: 'tophatferals.com', observed_at: '2026-12-04T08:00:00.000Z', presented_chain: [leaf1, CERT_LE_YR1_RSA_CA], validated_chain: [leaf1, CERT_LE_YR1_RSA_CA, CERT_ISRG_ROOT_X1] })],
      },
    });
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET,
      body: {
        run_id: 'run-ren2', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T09:00:00.000Z',
        observations: [makeObservation({ hostname: 'tophatferals.com', observed_at: '2026-12-04T09:00:00.000Z', presented_chain: [leaf2, CERT_LE_YR1_RSA_CA], validated_chain: [leaf2, CERT_LE_YR1_RSA_CA, CERT_ISRG_ROOT_X1] })],
      },
    });
    const caAlerts = await rawBindings.DB.prepare("SELECT COUNT(*) AS n FROM tls_alerts WHERE rule_id = 'ca-chain-change'").first<{ n: number }>();
    expect(Number(caAlerts?.n ?? 0)).toBe(0);
  });

  it('correlates provider-wide CA exposure into ONE incident and notifies on partial and complete recovery', async () => {
    const admin = await seedUser(true);
    await req('/api/admin/tls/settings', {
      method: 'PUT', token: admin.token,
      body: {
        notifications: {
          enabled: true, email_to: 'operator@example.com',
          weekly_digest_day_utc: 1, weekly_digest_hour_utc: 7,
          immediate_alerts: true, recovery_alerts: true,
        },
      },
    });
    const b = testBindings();

    const makeWe1Obs = (hostname: string, observedAt: string) => {
      const leaf = makeCert({ fingerprint_sha256: `leaf_${hostname.slice(0, 8)}_` + '9'.repeat(45), subject_cn: hostname });
      return makeObservation({
        hostname, observed_at: observedAt,
        presented_chain: [leaf, CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
        validated_chain: [leaf, CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
      });
    };

    // Run 1: 3 endpoints all share GTS WE1 -> MUST create ONE correlated incident and send ONE email (not 3!)
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-corr-1', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T10:00:00.000Z',
        observations: [
          makeWe1Obs('cflab.aismallbizguru.com', '2026-12-04T10:00:00.000Z'),
          makeWe1Obs('analytics.aismallbizguru.com', '2026-12-04T10:00:00.000Z'),
          makeWe1Obs('deepcuts.hankmarquardt.com', '2026-12-04T10:00:00.000Z'),
        ],
      },
    });
    const openIncidents = await rawBindings.DB.prepare("SELECT id, title, affected_count, affected_endpoints_json FROM tls_alerts WHERE rule_id = 'policy-noncompliant' AND status = 'open'").all<{ id: string; title: string; affected_count: number; affected_endpoints_json: string }>();
    expect(openIncidents.results).toHaveLength(1);
    expect(openIncidents.results[0]!.affected_count).toBe(3);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.subject).toContain('3 endpoints');

    // Run 2: 1 of 3 rotates off WE1 -> partial recovery update (count 3 -> 2)
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-corr-2', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T11:00:00.000Z',
        observations: [
          makeObservation({ hostname: 'deepcuts.hankmarquardt.com', observed_at: '2026-12-04T11:00:00.000Z' }),
          makeWe1Obs('cflab.aismallbizguru.com', '2026-12-04T11:00:00.000Z'),
          makeWe1Obs('analytics.aismallbizguru.com', '2026-12-04T11:00:00.000Z'),
        ],
      },
    });
    expect(sentEmails.some(e => e.subject.includes('PARTIAL RECOVERY'))).toBe(true);

    // Run 3: remaining 2 rotate off WE1 -> complete recovery (RESOLVED)
    await req('/api/tls/ingest', {
      method: 'POST', token: PROBE_SECRET, bindings: b,
      body: {
        run_id: 'run-corr-3', probe_location: 'us', probe_version: '1.0.0', capabilities: DEFAULT_CAPS,
        trigger: 'scheduled', started_at: '2026-12-04T12:00:00.000Z',
        observations: [
          makeObservation({ hostname: 'cflab.aismallbizguru.com', observed_at: '2026-12-04T12:00:00.000Z' }),
          makeObservation({ hostname: 'analytics.aismallbizguru.com', observed_at: '2026-12-04T12:00:00.000Z' }),
        ],
      },
    });
    expect(sentEmails.some(e => e.subject.includes('RESOLVED'))).toBe(true);
    const remainingOpen = await rawBindings.DB.prepare("SELECT COUNT(*) AS n FROM tls_alerts WHERE rule_id = 'policy-noncompliant' AND status = 'open'").first<{ n: number }>();
    expect(Number(remainingOpen?.n ?? 0)).toBe(0);
  });

  it('ingests provider intelligence deduplicated into pending_review without mutating policies and supports configurable milestones', async () => {
    const admin = await seedUser(true);
    const item = {
      provider: 'Cloudflare',
      category: 'hosting_provider',
      title: 'Cloudflare WE1 migration update',
      published_at: '2026-12-04',
      effective_date: null,
      source_url: 'https://blog.cloudflare.com/we1-migration-test-2026/',
      summary: 'Status update on Universal SSL intermediate rotation.',
      affected_technologies: ['GTS', 'ECDSA P-256'],
      portfolio_applicability: 'Applies to Cloudflare Free Website zones.',
      capability_state: 'announced',
      confidence: 'provider_commitment',
    };
    const r1 = await req('/api/tls/intel/ingest', { method: 'POST', token: PROBE_SECRET, body: { items: [item] } });
    expect(r1.status).toBe(201);
    expect((await r1.json<{ items_added: number }>()).items_added).toBe(1);

    // Duplicate is skipped
    const r2 = await req('/api/tls/intel/ingest', { method: 'POST', token: PROBE_SECRET, body: { items: [item] } });
    expect(r2.status).toBe(201);
    expect((await r2.json<{ items_skipped: number }>()).items_skipped).toBe(1);

    // Appears as pending_review; admin can review it
    const intel = await (await req('/api/admin/tls/intel', { token: admin.token })).json<{
      pending_review_count: number;
      operational_milestones: { id: string; date: string }[];
      provider_intel: { id: string; review_status: string; source_url: string }[];
    }>();
    expect(intel.pending_review_count).toBeGreaterThanOrEqual(1);
    expect(intel.operational_milestones).toHaveLength(6);
    const added = intel.provider_intel.find(i => i.source_url === item.source_url)!;
    expect(added.review_status).toBe('pending_review');

    const rev = await req(`/api/admin/tls/intel/${added.id}/review`, {
      method: 'POST', token: admin.token, body: { review_status: 'reviewed' },
    });
    expect(rev.status).toBe(200);
  });

  it('accumulates multi-day historical summaries and detects/recovers stale probe monitoring', async () => {
    vi.setSystemTime(new Date('2026-12-07T06:00:00.000Z'));
    const admin = await seedUser(true);
    const { evaluateTlsAlerts } = await import('../../src/tls/alerts');
    const { summaryView } = await import('../../src/tls/queries');

    // Day 1 scheduled run
    const r1 = await req('/api/tls/ingest', {
      method: 'POST',
      token: PROBE_SECRET,
      body: {
        run_id: 'sched-day-1',
        probe_location: 'github-actions-ubuntu-24.04',
        probe_version: '1.0.0',
        capabilities: { supports_hybrid_mlkem: true, supports_mtc_handshake: false, supports_pq_auth_verification: false },
        trigger: 'scheduled',
        started_at: '2026-12-05T05:23:00.000Z',
        observations: [
          makeObservation({ hostname: 'cflab.aismallbizguru.com', observed_at: '2026-12-05T05:23:10.000Z' }),
        ],
      },
    });
    expect(r1.status).toBe(201);

    // 40 hours later (> default 36h stale_after_hours) — stale detection triggers
    const staleNow = new Date('2026-12-06T21:23:00.000Z');
    await evaluateTlsAlerts(rawBindings, { now: staleNow });
    const staleAlert = await rawBindings.DB.prepare(
      "SELECT status, severity, title FROM tls_alerts WHERE rule_id = 'stale-monitoring' AND status = 'open'",
    ).first<{ status: string; severity: string; title: string }>();
    expect(staleAlert?.status).toBe('open');
    expect(staleAlert?.severity).toBe('warning');

    const staleSummary = await summaryView(rawBindings.DB, staleNow);
    expect(staleSummary.probe_health.stale).toBe(true);

    // Day 2 fresh scheduled run — accumulates 2nd daily summary and resolves stale-monitoring alert
    const r2 = await req('/api/tls/ingest', {
      method: 'POST',
      token: PROBE_SECRET,
      body: {
        run_id: 'sched-day-2',
        probe_location: 'github-actions-ubuntu-24.04',
        probe_version: '1.0.0',
        capabilities: { supports_hybrid_mlkem: true, supports_mtc_handshake: false, supports_pq_auth_verification: false },
        trigger: 'scheduled',
        started_at: '2026-12-07T05:23:00.000Z',
        observations: [
          makeObservation({ hostname: 'cflab.aismallbizguru.com', observed_at: '2026-12-07T05:23:10.000Z' }),
        ],
      },
    });
    expect(r2.status).toBe(201);
    await evaluateTlsAlerts(rawBindings, { now: new Date('2026-12-07T05:24:00.000Z') });

    const resolvedStale = await rawBindings.DB.prepare(
      "SELECT status FROM tls_alerts WHERE rule_id = 'stale-monitoring'",
    ).first<{ status: string }>();
    expect(resolvedStale?.status).toBe('resolved');

    const trends = await (await req('/api/admin/tls/trends?days=30', { token: admin.token })).json<{
      points: { summary_day: string; total_eligible: number }[];
    }>();
    const days = trends.points.map(p => p.summary_day);
    expect(days).toContain('2026-12-05');
    expect(days).toContain('2026-12-07');

    // Settings exposes non-hardcoded scan_schedule matching workflow cron
    const settings = await (await req('/api/admin/tls/settings', { token: admin.token })).json<{
      scan_schedule: { cron: string; label: string; workflow_file: string };
    }>();
    expect(settings.scan_schedule.cron).toBe('23 5 * * *');
    expect(settings.scan_schedule.label).toBe('Daily 05:23 UTC');
    expect(settings.scan_schedule.workflow_file).toBe('.github/workflows/tls-observatory.yml');
  });
});
