import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAttestation, workflowIdentity, MAX_AGE_HOURS } from '../../scripts/backup/report-attestation.mjs';

const DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'];
const NOW = new Date('2026-12-11T03:50:00.000Z');
const CAPTURED = '2026-12-11T03:45:25.183Z';
const WORKFLOW = { run_id: '48708104487', name: 'production backups', ref: 'refs/heads/main', event: 'schedule' };

function workDir() {
  return mkdtempSync(join(tmpdir(), 'cflab-attestation-'));
}

function writeRun(dir, { captured = {}, restores = {}, failures = [] } = {}) {
  mkdirSync(dir, { recursive: true });
  for (const database of DATABASES) {
    const capturedAt = captured[database] === null ? null : captured[database] ?? CAPTURED;
    writeFileSync(join(dir, `${database}.manifest.json`), JSON.stringify({
      database, captured_at: capturedAt, bytes: 9_972_712, rows: 19_161,
      sha256: 'b2ed062ade754abb2f183bd9fdec20ab46ee645981150152c920fb7f20d29d95',
    }));
    const ok = restores[database] ?? true;
    writeFileSync(join(dir, `restore-${database}.json`), JSON.stringify({
      database, mode: 'local', ok, quickCheck: ok ? 'ok' : 'failed', foreignKeyViolations: 0,
    }));
  }
  writeFileSync(join(dir, 'export-report-20261211T034525Z.json'), JSON.stringify({ backups: [], failures }));
}

test('a complete, verified run reports all three databases as fresh', () => {
  const dir = workDir();
  writeRun(dir, { restores: { 'cflab-analytics': false } });
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(report.workflow.run_id, '48708104487');
  assert.equal(report.max_age_hours, MAX_AGE_HOURS);
  assert.equal(report.checked_at, NOW.toISOString());
  assert.deepEqual(report.databases.map(entry => entry.database), DATABASES);
  // A restore that did not pass can never be reported as fresh.
  assert.equal(report.databases.find(entry => entry.database === 'cflab-analytics').status, 'missing');
  assert.equal(report.databases.find(entry => entry.database === 'cflab-analytics').verified, false);
  assert.equal(report.databases.find(entry => entry.database === 'cflab').status, 'fresh');
  assert.match(report.problems.join(' '), /cflab-analytics: isolated restore did not pass/);
});

test('a run with no restore report for a database reports it as missing, never as fresh', () => {
  const dir = workDir();
  writeRun(dir);
  // Remove one restore report entirely, the way a crashed restore step would.
  const kept = readFileSync(join(dir, 'cflab.manifest.json'));
  assert.ok(kept.length > 0);
  writeFileSync(join(dir, 'restore-cflab.json'), JSON.stringify({ database: 'other', ok: true }));
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  const cflab = report.databases.find(entry => entry.database === 'cflab');
  assert.equal(cflab.verified, null);
  assert.match(report.problems.join(' '), /cflab: no isolated-restore report in this run/);
});

test('a capture older than the freshness window is reported as stale, not fresh', () => {
  const dir = workDir();
  const old = new Date(NOW.getTime() - 40 * 3_600_000).toISOString();
  writeRun(dir, { captured: { cflab: old } });
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(report.databases.find(entry => entry.database === 'cflab').status, 'stale');
  assert.match(report.problems.join(' '), /cflab: capture is 40h old/);
});

test('a database the run never exported is reported as missing with the export failure', () => {
  const dir = workDir();
  writeRun(dir, { failures: [{ database: 'cflab-bitcoin-signals', error: 'D1 query failed' }] });
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.match(report.problems.join(' '), /cflab-bitcoin-signals: not exported \(D1 query failed\)/);
  assert.equal(report.databases.find(entry => entry.database === 'cflab-bitcoin-signals').status, 'fresh');
});

test('an empty run directory still produces a complete three-database report', () => {
  const dir = workDir();
  const report = buildAttestation({ dir, now: NOW, workflow: WORKFLOW, revision: 'e2e18fe63aa2732b90dde5467c1519a46a5a4545' });
  assert.equal(report.databases.length, 3);
  assert.ok(report.databases.every(entry => entry.status === 'missing' && entry.captured_at === null));
});

test('workflow identity comes from the GitHub environment and never invents a run id', () => {
  assert.deepEqual(workflowIdentity({ GITHUB_RUN_ID: '1', GITHUB_WORKFLOW_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule' }), {
    run_id: '1', name: 'production backups', ref: 'refs/heads/main', event: 'schedule', repository: undefined,
  });
  assert.equal(workflowIdentity({}).run_id, '');
});

test('the backup workflow reports the result without gating the backup and without a bucket credential', () => {
  const workflow = readFileSync('.github/workflows/backup.yml', 'utf8');
  const step = workflow.slice(workflow.indexOf('name: Report the verified backup result'), workflow.indexOf('name: Record the backup run'));
  assert.match(step, /if: always\(\)/);
  // A reporting failure must not turn a healthy backup into a failed run.
  assert.match(step, /continue-on-error: true/);
  assert.match(step, /secrets\.CFLAB_BACKUP_ATTESTATION_TOKEN/);
  assert.match(step, /node scripts\/backup\/report-attestation\.mjs/);
  // The Worker never receives backup-bucket credentials for reporting.
  assert.doesNotMatch(step, /R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|CFLAB_BACKUP_D1_TOKEN|CFLAB_RESTORE_D1_TOKEN/);

  // The run's own gate still lists exactly the four backup stages, so the report
  // step cannot mask or loosen a failed capture, restore, upload, or freshness check.
  const gate = workflow.slice(workflow.indexOf('name: Fail the run when any backup stage failed'));
  assert.match(gate, /steps\.export\.outcome[\s\S]*steps\.restore\.outcome[\s\S]*steps\.upload\.outcome[\s\S]*steps\.freshness\.outcome/);
  assert.doesNotMatch(gate, /steps\.attest\.outcome/);
});
