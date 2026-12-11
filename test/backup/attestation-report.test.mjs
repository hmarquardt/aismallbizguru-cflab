import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAttestation, workflowIdentity, resolveAttestationUrl, deliverAttestation,
  DEFAULT_ATTESTATION_URL, MAX_AGE_HOURS, verifyDatabaseChain,
} from '../../scripts/backup/report-attestation.mjs';

const DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'];
const NOW = new Date('2026-12-11T03:50:00.000Z');
const CAPTURED = '2026-12-11T03:45:25.183Z';
const STAMP = '20261211T034525Z';
const SHA = 'b2ed062ade754abb2f183bd9fdec20ab46ee645981150152c920fb7f20d29d95';
const OTHER_SHA = 'f'.repeat(64);
const BYTES = 20_043_624;
const WORKFLOW = { run_id: '48708104487', run_attempt: '2', name: 'production backups', ref: 'refs/heads/main', event: 'schedule' };

const manifestKey = (database) => `d1/${database}/${CAPTURED.slice(0, 10)}/${database}-${STAMP}.manifest.json`;

function workDir() {
  return mkdtempSync(join(tmpdir(), 'cflab-attestation-'));
}

// A run directory that closes the whole loop for every database.
function writeRun(dir, { captured = {}, restores = {}, uploads = 'all', skipped = [], stored = {}, freshness = {}, problems = {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const uploaded = [];
  const freshnessRows = [];
  for (const database of DATABASES) {
    const capturedAt = captured[database] === null ? null : captured[database] ?? CAPTURED;
    const sha256 = problems[database]?.manifestSha ?? SHA;
    writeFileSync(join(dir, `${database}.manifest.json`), JSON.stringify({
      database, captured_at: capturedAt, bytes: BYTES, sha256, stamp: STAMP, file: `${database}-${STAMP}.sql`, row_counts: { apps: 4, files: 10 },
    }));
    if (restores[database] !== false) {
      writeFileSync(join(dir, `restore-${database}.json`), JSON.stringify({
        database, ok: true, quickCheck: 'ok', foreignKeyViolations: 0,
        artifact_sha256: sha256, manifest: { sha256, captured_at: capturedAt },
      }));
    }
    if (uploads === 'all' || (Array.isArray(uploads) && uploads.includes(database))) {
      uploaded.push({
        database, sha256, bytes: BYTES,
        keys: { sql: `d1/${database}/${String(capturedAt).slice(0, 10)}/${database}-${STAMP}.sql`, checksum: 'x', manifest: manifestKey(database) },
      });
    }
    for (const entry of skipped) if (entry.database === database) uploaded.push(undefined);
    const storedStatus = stored[database]?.status ?? 'fresh';
    const storedCaptured = stored[database]?.captured_at ?? capturedAt;
    const storedSha = stored[database]?.sha256 ?? sha256;
    freshnessRows.push({
      database, status: storedStatus, age_hours: 0.1, captured_at: storedCaptured, bytes: BYTES,
      sha256: storedSha, rows: 14, key: manifestKey(database), backups: 3,
    });
  }
  if (uploads !== 'none') {
    writeFileSync(join(dir, 'upload-report.json'), JSON.stringify({
      uploaded: uploaded.filter(Boolean),
      skipped: skipped.map(entry => ({ database: entry.database, reason: entry.reason ?? 'not verified' })),
    }));
  }
  if (freshness !== 'none') {
    writeFileSync(join(dir, 'backup-status.json'), JSON.stringify({
      ok: freshness.ok ?? true, max_age_hours: MAX_AGE_HOURS, report: freshnessRows, problems: [],
    }));
  }
  return dir;
}

function build(options, dir = workDir()) {
  writeRun(dir, options);
  return buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
}

function entry(report, database) {
  return report.databases.find(item => item.database === database);
}

test('a complete run proves every database against the same artifact end to end', () => {
  const report = build({});
  assert.equal(report.max_age_hours, MAX_AGE_HOURS);
  assert.equal(report.freshness_ok, true);
  assert.equal(report.workflow.run_attempt, '2');
  assert.deepEqual(report.problems, []);
  for (const database of DATABASES) {
    const row = entry(report, database);
    assert.equal(row.status, 'fresh', database);
    assert.equal(row.verified, true, database);
    assert.equal(row.stored, true, database);
    assert.equal(row.attempt, 'verified', database);
    assert.equal(row.captured_at, CAPTURED, database);
    assert.equal(row.sha256, SHA, database);
    assert.equal(row.bytes, BYTES, database);
    assert.equal(row.rows, 14, database);
  }
});

test('a missing upload record fails that database closed', () => {
  const report = build({ uploads: ['cflab', 'cflab-analytics'] });
  const row = entry(report, 'cflab-bitcoin-signals');
  assert.equal(row.verified, false);
  assert.equal(row.attempt, 'failed');
  assert.match(report.problems.join(' '), /cflab-bitcoin-signals: no upload record for this database/);
});

test('a partial upload is reported with the skip reason and never counted as verified', () => {
  const report = build({ uploads: ['cflab', 'cflab-analytics'], skipped: [{ database: 'cflab-bitcoin-signals', reason: 'the restore report records ok=false' }] });
  const row = entry(report, 'cflab-bitcoin-signals');
  assert.equal(row.verified, false);
  assert.match(report.problems.join(' '), /cflab-bitcoin-signals: the upload step skipped this database \(the restore report records ok=false\)/);
});

test('a missing upload report is a problem in its own right', () => {
  const report = build({ uploads: 'none' });
  assert.match(report.problems.join(' '), /upload: no upload report in this run/);
  assert.ok(report.databases.every(row => row.verified === false));
});

test('a missing or failed bucket freshness report fails closed', () => {
  const missing = build({ freshness: 'none' });
  assert.equal(missing.freshness_ok, null);
  assert.match(missing.problems.join(' '), /freshness: no bucket freshness report in this run/);
  assert.ok(missing.databases.every(row => row.verified === false && row.attempt === 'failed'));

  const failed = build({ freshness: { ok: false } });
  assert.equal(failed.freshness_ok, false);
  assert.match(failed.problems.join(' '), /freshness: the bucket freshness check did not pass/);
  assert.ok(failed.databases.every(row => row.verified === false));
});

test('a mismatched digest at any step is rejected', () => {
  // The upload reports a different artifact than the manifest.
  const dir = workDir();
  writeRun(dir, {});
  const uploads = JSON.parse(readFileSync(join(dir, 'upload-report.json'), 'utf8'));
  uploads.uploaded[0].sha256 = OTHER_SHA;
  writeFileSync(join(dir, 'upload-report.json'), JSON.stringify(uploads));
  const uploadMismatch = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(entry(uploadMismatch, 'cflab').verified, false);
  assert.match(uploadMismatch.problems.join(' '), /the uploaded artifact digest does not match the manifest/);

  // The stored object reports a different artifact than the manifest.
  const report = build({ stored: { cflab: { sha256: OTHER_SHA } } });
  assert.equal(entry(report, 'cflab').verified, false);
  assert.match(report.problems.join(' '), /the stored artifact digest does not match the manifest/);
});

test('a mismatched capture time or object key is rejected', () => {
  const report = build({ stored: { cflab: { captured_at: '2026-12-11T01:00:00.000Z' } } });
  assert.equal(entry(report, 'cflab').verified, false);
  assert.match(report.problems.join(' '), /the stored capture time does not match the manifest/);

  const dir = workDir();
  writeRun(dir, {});
  const uploads = JSON.parse(readFileSync(join(dir, 'upload-report.json'), 'utf8'));
  uploads.uploaded[0].keys.sql = 'd1/cflab/2026-12-10/cflab-wrong.sql';
  writeFileSync(join(dir, 'upload-report.json'), JSON.stringify(uploads));
  const keyMismatch = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(entry(keyMismatch, 'cflab').verified, false);
  assert.match(keyMismatch.problems.join(' '), /the stored object key does not match the manifest stamp/);
});

test('a failed restore can never be reported as verified', () => {
  const report = build({ restores: { 'cflab-analytics': false }, uploads: ['cflab', 'cflab-bitcoin-signals'] });
  const row = entry(report, 'cflab-analytics');
  assert.equal(row.verified, false);
  assert.match(report.problems.join(' '), /cflab-analytics: no isolated-restore report/);
});

test('a failed latest attempt is reported separately from a stored backup that is still fresh', () => {
  // Yesterday's capture is still inside the window and is the freshest stored
  // object, but this attempt could not re-prove it.
  const previous = '2026-12-10T03:45:25.183Z';
  const report = build({
    uploads: ['cflab-analytics', 'cflab-bitcoin-signals'],
    stored: { cflab: { captured_at: previous, sha256: OTHER_SHA } },
  });
  const row = entry(report, 'cflab');
  assert.equal(row.status, 'fresh', 'the stored backup is still fresh');
  assert.equal(row.verified, false, 'but this attempt did not prove it');
  assert.equal(row.stored, true);
  assert.equal(row.attempt, 'failed');
  assert.equal(row.captured_at, previous, 'identity comes from the stored object, not the unproven manifest');
  assert.match(row.note, /the stored backup from 2026-12-10T03:45:25\.183Z is still fresh, but this attempt did not verify it/);
  // The other two were proven by this run.
  assert.equal(entry(report, 'cflab-analytics').verified, true);
});

test('a stale stored backup is reported stale, with no identity claimed', () => {
  const report = build({ uploads: 'none', freshness: { ok: false }, stored: { cflab: { status: 'stale' } } });
  const row = entry(report, 'cflab');
  assert.equal(row.status, 'stale');
  assert.equal(row.verified, false);
  assert.ok(report.problems.some(problem => problem.includes('the stored backup is stale')));
});

test('a database the run never exported is reported missing', () => {
  const dir = workDir();
  writeRun(dir, {});
  const uploads = JSON.parse(readFileSync(join(dir, 'upload-report.json'), 'utf8'));
  uploads.uploaded = uploads.uploaded.filter(entry => entry.database !== 'cflab');
  writeFileSync(join(dir, 'upload-report.json'), JSON.stringify(uploads));
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.match(report.problems.join(' '), /cflab: no upload record for this database/);
  assert.equal(entry(report, 'cflab').verified, false);
});

test('the chain check names each broken link', () => {
  const manifest = { database: 'cflab', captured_at: CAPTURED, bytes: BYTES, sha256: SHA, stamp: STAMP };
  const restore = { database: 'cflab', ok: true, quickCheck: 'ok', foreignKeyViolations: 0, artifact_sha256: SHA, manifest: { sha256: SHA, captured_at: CAPTURED } };
  const upload = { database: 'cflab', sha256: SHA, bytes: BYTES, keys: { sql: `d1/cflab/${CAPTURED.slice(0, 10)}/cflab-${STAMP}.sql`, manifest: manifestKey('cflab') } };
  const stored = { database: 'cflab', status: 'fresh', captured_at: CAPTURED, sha256: SHA, key: manifestKey('cflab') };
  assert.deepEqual(verifyDatabaseChain({ database: 'cflab', manifest, restore, upload, stored }), []);
  assert.deepEqual(
    verifyDatabaseChain({ database: 'cflab', manifest, restore: { ...restore, quickCheck: 'failed' }, upload, stored }),
    ['the restored copy failed quick_check (failed)'],
  );
  assert.deepEqual(
    verifyDatabaseChain({ database: 'cflab', manifest, restore: { ...restore, foreignKeyViolations: 2 }, upload, stored }),
    ['the restored copy has 2 foreign-key violation(s)'],
  );
});

// A restore report that omits an integrity field is not evidence that it passed.
test('restore evidence must state a passing quick_check and zero foreign-key violations', () => {
  const manifest = { database: 'cflab', captured_at: CAPTURED, bytes: BYTES, sha256: SHA, stamp: STAMP };
  const upload = { database: 'cflab', sha256: SHA, bytes: BYTES, keys: { sql: `d1/cflab/${CAPTURED.slice(0, 10)}/cflab-${STAMP}.sql`, manifest: manifestKey('cflab') } };
  const stored = { database: 'cflab', status: 'fresh', captured_at: CAPTURED, sha256: SHA, key: manifestKey('cflab') };
  const base = { database: 'cflab', ok: true, artifact_sha256: SHA, manifest: { sha256: SHA, captured_at: CAPTURED } };
  const check = restore => verifyDatabaseChain({ database: 'cflab', manifest, restore, upload, stored });

  assert.deepEqual(check({ ...base, quickCheck: 'ok', foreignKeyViolations: 0 }), []);
  // Underscore spellings are accepted, because that is what a JSON artifact uses.
  assert.deepEqual(check({ ...base, quick_check: 'ok', foreign_key_violations: 0 }), []);

  assert.deepEqual(check({ ...base, foreignKeyViolations: 0 }), ['the restore report does not record a quick_check result']);
  assert.deepEqual(check({ ...base, quickCheck: 'ok' }), ['the restore report does not record foreign-key violations']);
  assert.deepEqual(check(base), [
    'the restore report does not record a quick_check result',
    'the restore report does not record foreign-key violations',
  ]);
  assert.deepEqual(check({ ...base, quickCheck: 'OK', foreignKeyViolations: 0 }), ['the restored copy failed quick_check (OK)']);
  assert.deepEqual(check({ ...base, quickCheck: 'ok', foreignKeyViolations: '0' }), ['the restore report does not record foreign-key violations']);
});

// The full report must fail closed when the restore report omits either field.
test('a run whose restore report omits integrity evidence is reported as unverified', () => {
  const dir = workDir();
  writeRun(dir);
  const report = JSON.parse(readFileSync(join(dir, 'restore-cflab.json'), 'utf8'));
  delete report.quickCheck;
  delete report.foreignKeyViolations;
  writeFileSync(join(dir, 'restore-cflab.json'), JSON.stringify(report));
  const built = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(entry(built, 'cflab').verified, false);
  assert.equal(entry(built, 'cflab').attempt, 'failed');
  assert.match(built.problems.join(' '), /cflab: the restore report does not record a quick_check result/);
  assert.match(built.problems.join(' '), /cflab: the restore report does not record foreign-key violations/);
  // The other two databases are unaffected.
  assert.equal(entry(built, 'cflab-analytics').verified, true);
});

test('the endpoint falls back to the default for unset, empty, and whitespace values', () => {
  for (const value of [undefined, null, '', '   ', '\t\n ']) {
    assert.equal(resolveAttestationUrl(value), DEFAULT_ATTESTATION_URL, String(value));
  }
});

test('the endpoint refuses anything but the documented HTTPS route', () => {
  assert.equal(resolveAttestationUrl(DEFAULT_ATTESTATION_URL), DEFAULT_ATTESTATION_URL);
  const rejected = [
    ['http://cflab.aismallbizguru.com/api/backup/attestation', /must use HTTPS/],
    ['https://evil.example/api/backup/attestation', /is not a trusted attestation destination/],
    ['https://cflab.aismallbizguru.com/api/backup/other', /must be exactly/],
    ['https://cflab.aismallbizguru.com/api/backup/attestation?x=1', /must not carry a query/],
    ['https://user:pw@cflab.aismallbizguru.com/api/backup/attestation', /must not carry credentials/],
    ['https://cflab.aismallbizguru.com:8443/api/backup/attestation', /must not use an explicit port/],
    ['not a url', /not a valid absolute URL/],
  ];
  for (const [value, pattern] of rejected) {
    assert.throws(() => resolveAttestationUrl(value), pattern, value);
  }
});

test('delivery refuses a redirect and reports the status it received', async () => {
  const seen = [];
  const redirect = await deliverAttestation({
    url: DEFAULT_ATTESTATION_URL, token: 't'.repeat(40), report: {},
    fetchImpl: async (url, init) => { seen.push(init); return new Response('', { status: 302 }); },
  });
  assert.equal(redirect.ok, false);
  assert.match(redirect.body, /redirect/);
  assert.equal(seen[0].redirect, 'error', 'the credential is never forwarded across a redirect');
  assert.equal(seen[0].headers.Authorization, `Bearer ${'t'.repeat(40)}`);

  const rejected = await deliverAttestation({
    url: DEFAULT_ATTESTATION_URL, token: 't'.repeat(40), report: {},
    fetchImpl: async () => new Response('{"error":{"code":"attestation_unconfigured"}}', { status: 503 }),
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 503);

  const accepted = await deliverAttestation({
    url: DEFAULT_ATTESTATION_URL, token: 't'.repeat(40), report: {},
    fetchImpl: async () => new Response('{"recorded":true}', { status: 201 }),
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.status, 201);
});

test('the workflow attempt defaults to 1 and is otherwise taken from the environment', () => {
  assert.equal(workflowIdentity({ GITHUB_RUN_ID: '1' }).run_attempt, '1');
  assert.equal(workflowIdentity({ GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '3' }).run_attempt, '3');
  assert.equal(workflowIdentity({ GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '  ' }).run_attempt, '1');
  assert.equal(workflowIdentity({ GITHUB_RUN_ID: ' 42 ' }).run_id, '42');
});

test('an empty report directory produces a complete three-database report that proves nothing', () => {
  const report = buildAttestation({ dir: workDir(), now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(report.databases.length, 3);
  assert.ok(report.databases.every(row => row.verified === false && row.status === 'missing' && row.captured_at === null));
  assert.ok(report.problems.length >= 2);
});

test('the workflow captures machine-readable stage output without weakening its gate', () => {
  const workflow = readFileSync('.github/workflows/backup.yml', 'utf8');

  // The freshness step must leave the machine-readable result behind for the
  // attestation step, and must still fail the run when a database is stale.
  const freshness = workflow.slice(workflow.indexOf('name: Report backup freshness'), workflow.indexOf('name: Report the verified backup result'));
  assert.match(freshness, /backups\/backup-status\.json/);
  assert.match(freshness, /exit \$status/);

  const step = workflow.slice(workflow.indexOf('name: Report the verified backup result'), workflow.indexOf('name: Record the backup run'));
  assert.match(step, /if: always\(\)/);
  // A reporting failure must not turn a healthy backup into a failed run.
  assert.match(step, /continue-on-error: true/);
  assert.match(step, /secrets\.CFLAB_BACKUP_ATTESTATION_TOKEN/);
  assert.match(step, /GITHUB_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
  assert.match(step, /node scripts\/backup\/report-attestation\.mjs/);
  // The Worker never receives backup-bucket credentials for reporting.
  assert.doesNotMatch(step, /R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|CFLAB_BACKUP_D1_TOKEN|CFLAB_RESTORE_D1_TOKEN/);

  // The run's own gate still lists exactly the four backup stages, so the report
  // step cannot mask or loosen a failed capture, restore, upload, or freshness check.
  const gate = workflow.slice(workflow.indexOf('name: Fail the run when any backup stage failed'));
  assert.match(gate, /steps\.export\.outcome[\s\S]*steps\.restore\.outcome[\s\S]*steps\.upload\.outcome[\s\S]*steps\.freshness\.outcome/);
  assert.doesNotMatch(gate, /steps\.attest\.outcome/);
});
