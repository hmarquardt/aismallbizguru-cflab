import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import production from '../../src/index';
import type { Bindings } from '../../src/types';
import { deriveVerdict, validateAttestation } from '../../src/backup/attestation';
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

interface ReportOptions {
  checkedAt?: string;
  statuses?: Record<string, string>;
  runId?: string;
  runAttempt?: string;
  problems?: string[];
  entry?: (database: string, index: number) => Record<string, unknown>;
  maxAgeHours?: number;
  freshnessOk?: boolean | null;
}

function report(overrides: ReportOptions = {}) {
  const checkedAt = overrides.checkedAt ?? new Date().toISOString();
  const entry = (database: string, index: number) => ({
    database,
    status: overrides.statuses?.[database] ?? 'fresh',
    captured_at: new Date(Date.parse(checkedAt) - 5 * 60_000).toISOString(),
    bytes: 9_972_712,
    rows: 19_161,
    sha256: SHA,
    verified: true,
    stored: true,
    attempt: 'verified',
    note: null,
    ...(overrides.entry ? overrides.entry(database, index) : {}),
  });
  return {
    workflow: {
      run_id: overrides.runId ?? '48708104487',
      run_attempt: overrides.runAttempt ?? '1',
      name: 'production backups',
      ref: 'hmarquardt/aismallbizguru-cflab/.github/workflows/backup.yml@refs/heads/main',
      event: 'schedule',
      repository: 'hmarquardt/aismallbizguru-cflab',
    },
    revision: REVISION,
    checked_at: checkedAt,
    max_age_hours: overrides.maxAgeHours ?? 30,
    freshness_ok: overrides.freshnessOk === undefined ? true : overrides.freshnessOk,
    databases: DATABASES.map(entry),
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
    for (const token of [`cfl_${'a'.repeat(64)}`, `cflu_${'b'.repeat(64)}`]) {
      expect((await post(report(), { token })).status).toBe(401);
    }
  });
});

describe('attestation ingestion behaviour', () => {
  it('records a verified report with identity, revision, attempt, and per-database evidence', async () => {
    const response = await post(report({ runAttempt: '2' }));
    expect(response.status).toBe(201);
    const body = await response.json<{ recorded: boolean; ok: boolean; durable: boolean; attempt_outcome: string }>();
    expect(body).toMatchObject({ recorded: true, ok: true, durable: true, attempt_outcome: 'complete' });
    const row = await bindings.BTC_SIGNALS.prepare(
      'SELECT workflow_run_id, workflow_run_attempt, git_revision, ok, is_partial, durable, attempt_outcome, freshness_ok, report_json FROM bs_backup_attestations')
      .first<{ workflow_run_id: string; workflow_run_attempt: number; git_revision: string; ok: number; is_partial: number; durable: number; attempt_outcome: string; freshness_ok: number; report_json: string }>();
    expect(row).toMatchObject({
      workflow_run_id: '48708104487', workflow_run_attempt: 2, git_revision: REVISION,
      ok: 1, is_partial: 0, durable: 1, attempt_outcome: 'complete', freshness_ok: 1,
    });
    const entries = JSON.parse(row!.report_json) as { database: string; verified: boolean; stored: boolean; attempt: string }[];
    expect(entries.map(entry => entry.database)).toEqual(DATABASES);
    expect(entries.every(entry => entry.verified && entry.stored && entry.attempt === 'verified')).toBe(true);
  });

  it('is idempotent per attempt and answers a duplicate with the stored verdict', async () => {
    expect((await post(report())).status).toBe(201);
    const repeat = await post(report());
    expect(repeat.status).toBe(200);
    // The stored row said ok, and the duplicate repeats that stored verdict — it
    // does not recompute one of its own.
    expect(await repeat.json()).toMatchObject({ recorded: false, duplicate: true, status: 'duplicate', ok: true, durable: true });
    const count = await bindings.BTC_SIGNALS.prepare('SELECT COUNT(*) AS n FROM bs_backup_attestations').first<{ n: number }>();
    expect(Number(count?.n)).toBe(1);
  });

  it('lets a re-run of the same workflow record corrected evidence', async () => {
    expect((await post(report({ runAttempt: '1', checkedAt: new Date().toISOString() }))).status).toBe(201);
    const retry = await post(report({
      runAttempt: '2',
      checkedAt: new Date(Date.now() + 1_000).toISOString(),
      statuses: { 'cflab-bitcoin-signals': 'missing' },
      problems: ['cflab-bitcoin-signals: the bucket freshness report does not cover this database'],
    }));
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ ok: false, durable: false });
    const rows = await bindings.BTC_SIGNALS.prepare('SELECT workflow_run_attempt, ok FROM bs_backup_attestations ORDER BY workflow_run_attempt')
      .all<{ workflow_run_attempt: number; ok: number }>();
    expect(rows.results.map(row => row.workflow_run_attempt)).toEqual([1, 2]);
    // The newest attempt is the one the reader reports.
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS, new Date(Date.now() + 2_000));
    expect(evidence.workflow?.run_attempt).toBe('2');
    expect(evidence.ok).toBe(false);
  });

  it('refuses an out-of-order attempt and a replayed older report', async () => {
    const now = Date.now();
    expect((await post(report({ runAttempt: '2', checkedAt: new Date(now).toISOString() }))).status).toBe(201);
    // Attempt 1 of the same run arriving late must not overwrite attempt 2.
    const older = await post(report({ runAttempt: '1', checkedAt: new Date(now - 60_000).toISOString() }));
    expect(older.status).toBe(409);
    expect(await older.json()).toMatchObject({ error: { code: 'replayed_report' } });
    // An unrelated older run must not move the attestation backwards either.
    const replayed = await post(report({ runId: '48708104486', checkedAt: new Date(now - 3_600_000).toISOString() }));
    expect(replayed.status).toBe(409);
    const stored = await bindings.BTC_SIGNALS.prepare('SELECT workflow_run_id, workflow_run_attempt FROM bs_backup_attestations')
      .all<{ workflow_run_id: string; workflow_run_attempt: number }>();
    expect(stored.results).toEqual([{ workflow_run_id: '48708104487', workflow_run_attempt: 2 }]);
  });

  it('records one row when the same delivery arrives concurrently', async () => {
    const body = report();
    const responses = await Promise.all([post(body), post(body), post(body)]);
    const created = responses.filter(response => response.status === 201);
    const duplicates = responses.filter(response => response.status === 200);
    expect(created).toHaveLength(1);
    expect(duplicates).toHaveLength(2);
    const count = await bindings.BTC_SIGNALS.prepare('SELECT COUNT(*) AS n FROM bs_backup_attestations').first<{ n: number }>();
    expect(Number(count?.n)).toBe(1);
  });
});

describe('strict verification semantics', () => {
  it('rejects a fresh entry that is not verified or not stored', () => {
    // "not false" is not evidence: a fresh entry must state verified and stored,
    // and the verdict requires verified === true.
    const notVerified = validateAttestation(report({ entry: () => ({ verified: false }) }));
    expect(notVerified.ok).toBe(true);
    if (notVerified.ok) expect(deriveVerdict(notVerified.value, new Date()).ok).toBe(false);

    const unknown = validateAttestation(report({ entry: () => ({ verified: null }) }));
    expect(unknown).toMatchObject({ ok: false, reason: 'insufficient_evidence' });

    const notStored = validateAttestation(report({ entry: () => ({ stored: false }) }));
    expect(notStored).toMatchObject({ ok: false, reason: 'insufficient_evidence' });
  });

  it('requires the integrity metadata that makes "the same artifact" meaningful', () => {
    for (const missing of [{ sha256: null }, { bytes: null }, { rows: null }, { captured_at: null }]) {
      const validated = validateAttestation(report({ entry: () => missing }));
      expect(validated, JSON.stringify(missing)).toMatchObject({ ok: false, reason: 'insufficient_evidence' });
    }
  });

  it('enforces the canonical 30-hour window server-side', () => {
    expect(validateAttestation(report({ maxAgeHours: 30 })).ok).toBe(true);
    for (const maxAgeHours of [168, 31, 24, 0]) {
      expect(validateAttestation(report({ maxAgeHours })), String(maxAgeHours))
        .toMatchObject({ ok: false, reason: 'invalid_max_age_hours' });
    }
  });

  it('never reports ok when the run itself reported a problem', async () => {
    const response = await post(report({ problems: ['cflab-analytics: upload not confirmed'] }));
    expect(await response.json()).toMatchObject({ ok: false, durable: true });
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    // Current backups, unproven attempt: the two facts are kept apart.
    expect(evidence.durable).toBe(true);
    expect(evidence.ok).toBe(false);
    expect(evidence.note).toContain('The stored backups are current');
  });

  it('agrees between the stored verdict and the recomputed verdict at every age', async () => {
    // Entries captured at the report time, so the age is unambiguous.
    const capturedAt = new Date().toISOString();
    await post(report({ checkedAt: capturedAt, entry: () => ({ captured_at: capturedAt }) }));
    const stored = await bindings.BTC_SIGNALS.prepare('SELECT ok, is_partial, durable FROM bs_backup_attestations')
      .first<{ ok: number; is_partial: number; durable: number }>();
    expect(Number(stored!.ok)).toBe(1);
    const at = (hours: number) => new Date(Date.parse(capturedAt) + hours * 3_600_000);
    for (const [hours, expected] of [[0, true], [29, true], [31, false], [72, false]] as const) {
      const evidence = await readBackupEvidence(bindings.BTC_SIGNALS, at(hours));
      expect(evidence.ok, `ok at +${hours}h`).toBe(expected);
      expect(evidence.durable, `durable at +${hours}h`).toBe(expected);
      expect(evidence.stale, `stale at +${hours}h`).toBe(!expected);
    }
  });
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
  });

  it('requires a positive numeric attempt and rejects a malformed one', () => {
    expect(validateAttestation(report({ runAttempt: '1' })).ok).toBe(true);
    expect(validateAttestation(report({ runAttempt: '9' })).ok).toBe(true);
    expect(validateAttestation(report({ runAttempt: '0' }))).toMatchObject({ ok: false, reason: 'invalid_workflow' });
    expect(validateAttestation(report({ runAttempt: 'second' }))).toMatchObject({ ok: false, reason: 'invalid_workflow' });
  });

  it('rejects an incomplete report, a duplicate database, and an unknown database', () => {
    const short = report();
    short.databases.pop();
    expect(validateAttestation(short)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
    const duplicate = report();
    duplicate.databases[1] = { ...duplicate.databases[0]! };
    expect(validateAttestation(duplicate)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
    const unknown = report();
    (unknown.databases[0] as unknown as Record<string, unknown>).database = 'cflab-other';
    expect(validateAttestation(unknown)).toMatchObject({ ok: false, reason: 'incomplete_coverage' });
  });

  it('rejects a future timestamp and a report older than the evidence window', () => {
    const future = new Date(Date.now() + 30 * 60_000).toISOString();
    expect(validateAttestation(report({ checkedAt: future }))).toMatchObject({ ok: false, reason: 'future_checked_at' });
    const ancient = new Date(Date.now() - 200 * 3_600_000).toISOString();
    expect(validateAttestation(report({ checkedAt: ancient }))).toMatchObject({ ok: false, reason: 'stale_checked_at' });
  });

  it('accepts a partial report and keeps the reported reason', () => {
    const validated = validateAttestation(report({ statuses: { cflab: 'stale' }, problems: ['cflab: capture is 44h old'] }));
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.value.problems).toEqual(['cflab: capture is 44h old']);
    expect(validated.value.databases.find(entry => entry.database === 'cflab')?.status).toBe('stale');
  });
});

describe('legacy administrator attestation', () => {
  async function seedManual({ capturedAt, databases = DATABASES } = { capturedAt: new Date().toISOString() }) {
    await bindings.BTC_SIGNALS.prepare(
      `INSERT INTO bs_backup_checks (id, checked_at, source, max_age_hours, ok, report_json, recorded_at, recorded_by_user_id)
       VALUES ('manual', ?, 'scripts/backup/backup-status.mjs', 30, 1, ?, ?, 'admin')`)
      .bind(capturedAt, JSON.stringify(databases.map(database => ({ database, status: 'fresh', captured_at: capturedAt }))), capturedAt).run();
  }

  it('is read as documented evidence, labelled as not machine-verified', async () => {
    const capturedAt = new Date().toISOString();
    await seedManual({ capturedAt });
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.evidence).toBe('manual');
    expect(evidence.legacy).toBe(true);
    // The documented legacy rule: a capture timestamp inside the window.
    expect(evidence.ok).toBe(true);
    expect(evidence.durable).toBe(true);
    // It never claims a workflow chain it does not have.
    expect(evidence.databases.every(entry => entry.verified === null && entry.stored === null)).toBe(true);
    expect(evidence.workflow).toBeNull();
  });

  it('expires on its own when the recorded captures age out', async () => {
    const capturedAt = new Date(Date.now() - 29 * 3_600_000).toISOString();
    await seedManual({ capturedAt });
    expect((await readBackupEvidence(bindings.BTC_SIGNALS)).ok).toBe(true);
    const later = new Date(Date.parse(capturedAt) + 31 * 3_600_000);
    expect((await readBackupEvidence(bindings.BTC_SIGNALS, later)).ok).toBe(false);
  });

  it('is superseded by newer workflow evidence, and never presented as workflow-verified', async () => {
    await seedManual({ capturedAt: new Date(Date.now() - 60_000).toISOString() });
    await post(report({ checkedAt: new Date().toISOString() }));
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.evidence).toBe('workflow');
    expect(evidence.legacy).toBe(false);
    expect(evidence.workflow?.run_id).toBe('48708104487');
  });

  it('cannot be upgraded to machine-verified by a malformed stored flag', async () => {
    // The legacy row claims ok=1 and a fresh capture but carries no restore/upload
    // proof; it is reported as documented freshness and nothing more.
    const capturedAt = new Date().toISOString();
    await seedManual({ capturedAt });
    const evidence = await readBackupEvidence(bindings.BTC_SIGNALS);
    expect(evidence.databases.every(entry => entry.verified === null)).toBe(true);
    expect(evidence.note).not.toMatch(/restored in isolation/);
  });
});
