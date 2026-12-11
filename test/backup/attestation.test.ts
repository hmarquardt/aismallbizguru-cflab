import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import production from '../../src/index';
import type { Bindings } from '../../src/types';
import { validateAttestation } from '../../src/backup/attestation';
import { readBackupEvidence } from '../../src/backup/evidence';

const bindings = env as unknown as Bindings & {
  TEST_MIGRATIONS: { name: string; queries: string[] }[];
  TEST_SIGNALS_MIGRATIONS: { name: string; queries: string[] }[];
};
const base = 'https://cflab.aismallbizguru.com';
const TOKEN = 'a'.repeat(48);
const DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'];
const REVISION = 'e2e18fe63aa2732b90dde5467c1519a46a5a4545';
const SHA = 'b2ed062ade754abb2f183bd9fdec20ab46ee645981150152c920fb7f20d29d95';

function report(overrides: { checkedAt?: string; statuses?: Record<string, string>; runId?: string; problems?: string[] } = {}) {
  const checkedAt = overrides.checkedAt ?? new Date().toISOString();
  return {
    workflow: { run_id: overrides.runId ?? '48708104487', name: 'production backups', ref: 'hmarquardt/aismallbizguru-cflab/.github/workflows/backup.yml@refs/heads/main', event: 'schedule', repository: 'hmarquardt/aismallbizguru-cflab' },
    revision: REVISION,
    checked_at: checkedAt,
    max_age_hours: 30,
    databases: DATABASES.map(database => ({
      database,
      status: overrides.statuses?.[database] ?? 'fresh',
      captured_at: new Date(Date.parse(checkedAt) - 5 * 60_000).toISOString(),
      bytes: 9_972_712,
      rows: 19_161,
      sha256: SHA,
      verified: true,
      note: null,
    })),
    problems: overrides.problems ?? [],
  };
}

async function post(body: unknown, { token = TOKEN }: { token?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const requestBindings = { ...bindings, CFLAB_BACKUP_ATTESTATION_TOKEN: TOKEN } as unknown as Bindings;
  return await production.fetch(new Request(`${base}/api/backup/attestation`, {
    method: 'POST', headers, body: JSON.stringify(body),
  }), requestBindings);
}

beforeAll(async () => {
  await applyD1Migrations(bindings.DB, bindings.TEST_MIGRATIONS);
  await applyD1Migrations(bindings.BTC_SIGNALS, bindings.TEST_SIGNALS_MIGRATIONS);
});

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await bindings.BTC_SIGNALS.batch([
    bindings.BTC_SIGNALS.prepare('DELETE FROM bs_backup_attestations'),
    bindings.BTC_SIGNALS.prepare('DELETE FROM bs_backup_checks'),
  ]);
});

describe('attestation ingestion authorization', () => {
  it('fails closed when the Worker secret is unset and rejects a wrong token', async () => {
    // No secret configured: the route must not accept anything, because an
    // unauthenticated write path to backup state is worse than no reporting.
    const unconfigured = await production.fetch(new Request(`${base}/api/backup/attestation`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report()),
    }), { ...bindings, CFLAB_BACKUP_ATTESTATION_TOKEN: undefined } as unknown as Bindings);
    expect(unconfigured.status).toBe(503);
    expect((await post(report(), { token: null })).status).toBe(401);
    expect((await post(report(), { token: 'b'.repeat(48) })).status).toBe(401);
    const stored = await bindings.BTC_SIGNALS.prepare('SELECT COUNT(*) AS n FROM bs_backup_attestations').first<{ n: number }>();
    expect(Number(stored?.n)).toBe(0);
  });

  it('does not accept a human session or a project machine token in place of the workflow token', async () => {
    // The route is mounted outside /api/admin on purpose; the only accepted
    // credential is the workflow secret.
    for (const token of [`cfl_${'a'.repeat(64)}`, `cflu_${'b'.repeat(64)}`]) {
      expect((await post(report(), { token })).status).toBe(401);
    }
  });
});


describe('attestation ingestion behaviour', () => {
  it('records a verified report with the workflow identity, revision, and per-database captures', async () => {
    const response = await post(report());
    expect(response.status).toBe(201);
    const body = await response.json<{ recorded: boolean; ok: boolean; partial: boolean; workflow_run_id: string }>();
    expect(body).toMatchObject({ recorded: true, ok: true, partial: false, workflow_run_id: '48708104487' });
    const row = await bindings.BTC_SIGNALS.prepare(
      'SELECT workflow_run_id, git_revision, workflow_event, ok, is_partial, report_json FROM bs_backup_attestations').first<{
        workflow_run_id: string; git_revision: string; workflow_event: string; ok: number; is_partial: number; report_json: string;
      }>();
    expect(row).toMatchObject({ workflow_run_id: '48708104487', git_revision: REVISION, workflow_event: 'schedule', ok: 1, is_partial: 0 });
    const entries = JSON.parse(row!.report_json) as { database: string; captured_at: string; verified: boolean }[];
    expect(entries).toHaveLength(3);
    expect(entries.map(entry => entry.database)).toEqual(DATABASES);
    expect(entries.every(entry => typeof entry.captured_at === 'string' && entry.verified === true)).toBe(true);
  });

  it('is idempotent for one workflow run and records the duplicate as a no-op', async () => {
    expect((await post(report())).status).toBe(201);
    const repeat = await post(report());
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({ recorded: false, duplicate: true });
    const count = await bindings.BTC_SIGNALS.prepare('SELECT COUNT(*) AS n FROM bs_backup_attestations').first<{ n: number }>();
    expect(Number(count?.n)).toBe(1);
  });

  it('refuses a replayed or delayed report that is older than the recorded evidence', async () => {
    const newer = new Date();
    const older = new Date(newer.getTime() - 6 * 3_600_000);
    expect((await post(report({ checkedAt: newer.toISOString(), runId: '48708104488' }))).status).toBe(201);
    const replayed = await post(report({ checkedAt: older.toISOString(), runId: '48708104487' }));
    expect(replayed.status).toBe(409);
    expect(await replayed.json()).toMatchObject({ error: { code: 'replayed_report' } });
    const newest = await bindings.BTC_SIGNALS.prepare('SELECT workflow_run_id FROM bs_backup_attestations ORDER BY checked_at DESC LIMIT 1')
      .first<{ workflow_run_id: string }>();
    expect(newest!.workflow_run_id).toBe('48708104488');
  });

  it('records a partial run as not verified and names the database instead of claiming success', async () => {
    const response = await post(report({ statuses: { 'cflab-bitcoin-signals': 'missing' }, problems: ['cflab-bitcoin-signals: isolated restore did not pass'] }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ ok: false, partial: true });
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.ok).toBe(false);
    expect(evidence.partial).toBe(true);
    expect(evidence.missing).toEqual(['cflab-bitcoin-signals']);
    expect(evidence.note).toContain('cflab-bitcoin-signals');
    expect(evidence.workflow?.run_id).toBe('48708104487');
  });

  it('prefers the newest evidence across the workflow and manual paths', async () => {
    const now = Date.now();
    await bindings.BTC_SIGNALS.prepare(
      `INSERT INTO bs_backup_checks (id, checked_at, source, max_age_hours, ok, report_json, recorded_at, recorded_by_user_id)
       VALUES ('manual', ?, 'manual-test', 30, 1, ?, ?, 'admin')`)
      .bind(new Date(now - 3_600_000).toISOString(),
        JSON.stringify(DATABASES.map(database => ({ database, status: 'fresh', captured_at: new Date(now - 3_600_000).toISOString() }))),
        new Date(now - 3_600_000).toISOString()).run();
    expect((await readBackupEvidence(bindings.BTC_SIGNALS)).evidence).toBe('manual');
    await post(report({ checkedAt: new Date(now).toISOString() }));
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.evidence).toBe('workflow');
    expect(evidence.ok).toBe(true);
  });

  it('recomputes freshness so an aged-out capture can never stay verified', async () => {
    const capturedAt = new Date(Date.now() - 29 * 3_600_000).toISOString();
    expect((await post(report({ checkedAt: capturedAt }))).status).toBe(201);
    expect((await readBackupEvidence(bindings.BTC_SIGNALS)).ok).toBe(true);
    // Three hours later the same stored record is stale without being rewritten.
    expect((await readBackupEvidence(bindings.BTC_SIGNALS, new Date(Date.parse(capturedAt) + 32 * 3_600_000))).ok).toBe(false);
  });

  it('never reports ok when the run itself reported a problem, even if every listed database looks fresh', async () => {
    // A contradictory report must fail closed: the stored verdict and the
    // recomputed view agree that a reported problem means "not verified".
    const response = await post(report({ problems: ['cflab-analytics: upload not confirmed'] }));
    expect(await response.json()).toMatchObject({ ok: false, partial: true });
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.ok).toBe(false);
    expect(evidence.problems).toEqual(['cflab-analytics: upload not confirmed']);
  });

describe('attestation validation', () => {
  it('rejects a missing workflow, an unknown field, and a revision that is not a commit SHA', () => {
    expect(validateAttestation({})).toMatchObject({ ok: false, reason: 'invalid_workflow' });
    const extra = report() as unknown as Record<string, unknown>;
    extra.assumed_ok = true;
    expect(validateAttestation(extra)).toMatchObject({ ok: false, reason: 'unsupported_field' });
    const badRevision = report() as unknown as Record<string, unknown>;
    badRevision.revision = 'e2e18fe';
    expect(validateAttestation(badRevision)).toMatchObject({ ok: false, reason: 'invalid_revision' });
    const badRun = report() as unknown as Record<string, unknown>;
    badRun.workflow = { ...(badRun.workflow as object), run_id: 'run-abc' };
    expect(validateAttestation(badRun)).toMatchObject({ ok: false, reason: 'invalid_workflow' });
  });

  it('rejects an incomplete report, a duplicate database, and an unknown database', () => {
    const short = report();
    short.databases.pop();
    expect(validateAttestation(short)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
    const duplicate = report();
    duplicate.databases[1] = { ...duplicate.databases[0]! };
    expect(validateAttestation(duplicate)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
    const unknown = report();
    (unknown.databases[0] as Record<string, unknown>).database = 'cflab-other';
    expect(validateAttestation(unknown)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
  });

  it('rejects a future timestamp and a report older than the evidence window', () => {
    const future = new Date(Date.now() + 30 * 60_000).toISOString();
    expect(validateAttestation(report({ checkedAt: future }))).toMatchObject({ ok: false, reason: 'future_checked_at' });
    const ancient = new Date(Date.now() - 200 * 3_600_000).toISOString();
    expect(validateAttestation(report({ checkedAt: ancient }))).toMatchObject({ ok: false, reason: 'stale_checked_at' });
  });

  it('requires a capture timestamp for a database reported as fresh', () => {
    const body = report() as unknown as { databases: Record<string, unknown>[] };
    body.databases[1]!.captured_at = null;
    expect(validateAttestation(body)).toMatchObject({ ok: false, reason: 'invalid_payload' });
  });

  it('accepts a partial report and keeps the reported reason', () => {
    const validated = validateAttestation(report({ statuses: { cflab: 'stale' }, problems: ['cflab: capture is 44h old'] }));
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.value.problems).toEqual(['cflab: capture is 44h old']);
    expect(validated.value.databases.find(entry => entry.database === 'cflab')?.status).toBe('stale');
  });
});

});
