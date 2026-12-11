#!/usr/bin/env node
// Report the verified result of the `production backups` workflow to the Worker.
//
// Why this exists: the workflow already exports, restores, verifies, and uploads
// all three databases, but that proof stopped at the workflow log. The
// operations Console could only show an administrator-recorded attestation, so a
// green backup run still surfaced as "attestation older than 30h" (see
// docs/PRODUCTION-HEALTH-2026-12-11.md).
//
// This script reads the run's own artifacts and POSTs one bounded report to
// `POST /api/backup/attestation`. The Worker holds no backup-bucket credential:
// it authenticates the caller with the Worker Secret
// `CFLAB_BACKUP_ATTESTATION_TOKEN` (sent here as a bearer token from a GitHub
// Actions secret) and writes one row. Freshness is recomputed on the Worker from
// the per-database capture timestamps, so a report cannot assert its own verdict.
//
// Behaviour that matters:
//   * nothing is captured, restored, uploaded, or deleted here — this step is
//     read-only on the run's artifacts;
//   * a database whose export or restore did not pass is reported as
//     `missing`/`stale` with a note, never omitted, so a partial run is visible;
//   * without a token the step says so loudly and succeeds, because a missing
//     reporting credential is a telemetry gap, not a backup failure — the
//     Console then reports a missing attestation instead of a false "fresh";
//   * re-running the same workflow run is idempotent (the Worker keys on the run
//     id), and a replayed older report is refused by the Worker.
//
// Usage:
//   node scripts/backup/report-attestation.mjs --dir backups [--dry-run]
//
// Environment: CFLAB_BACKUP_ATTESTATION_TOKEN, CFLAB_ATTESTATION_URL (defaults to
// the production origin), GITHUB_RUN_ID, GITHUB_WORKFLOW_REF, GITHUB_EVENT_NAME,
// GITHUB_SHA, GITHUB_REPOSITORY.

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_ATTESTATION_URL = 'https://cflab.aismallbizguru.com/api/backup/attestation';
export const MAX_AGE_HOURS = 30;
const DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'];

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function list(dir, suffix) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.endsWith(suffix)).map(name => join(dir, name)).sort();
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Builds the report from the run's artifacts. Exported so the behaviour is
// testable without a network or a workflow.
export function buildAttestation({ dir, now = new Date(), workflow, revision, maxAgeHours = MAX_AGE_HOURS }) {
  const manifests = list(dir, '.manifest.json').map(readJson).filter(Boolean);
  const restores = list(dir, '.json')
    .filter(path => /restore-[^/]*\.json$/.test(path))
    .map(readJson).filter(Boolean);
  const exports = list(dir, '.json')
    .filter(path => /export-report-[^/]*\.json$/.test(path))
    .map(readJson).filter(Boolean);

  const problems = [];
  for (const report of exports) {
    for (const failure of report.failures ?? []) {
      problems.push(`${failure.database}: not exported (${String(failure.error ?? 'unknown error').slice(0, 120)})`);
    }
  }

  const databases = DATABASES.map(database => {
    const manifest = manifests.find(entry => entry.database === database) ?? null;
    const restore = restores.find(entry => entry.database === database) ?? null;
    if (!manifest) {
      problems.push(`${database}: no manifest in this run`);
      return { database, status: 'missing', captured_at: null, bytes: null, rows: null, sha256: null, verified: null, note: 'no manifest in this run' };
    }
    const capturedAt = typeof manifest.captured_at === 'string' ? manifest.captured_at : null;
    const captured = Date.parse(capturedAt ?? '');
    const ageHours = Number.isFinite(captured) ? (now.getTime() - captured) / 3_600_000 : null;
    // A restore that did not pass means the capture was never uploaded
    // (`upload-backups.mjs --verified-only`), so it cannot be fresh.
    const verified = restore ? restore.ok === true : null;
    const withinWindow = ageHours !== null && ageHours >= 0 && ageHours <= maxAgeHours;
    const status = verified === false || capturedAt === null ? 'missing' : withinWindow ? 'fresh' : 'stale';
    if (!restore) problems.push(`${database}: no isolated-restore report in this run`);
    else if (verified !== true) problems.push(`${database}: isolated restore did not pass`);
    if (status === 'missing') problems.push(`${database}: no verified capture to report`);
    if (status === 'stale') problems.push(`${database}: capture is ${Math.round(ageHours)}h old`);
    const note = status === 'fresh' ? null
      : !restore ? 'no isolated-restore report in this run'
      : verified !== true ? 'isolated restore did not pass'
      : 'capture is outside the freshness window';
    const rows = Object.values(manifest.row_counts ?? {}).reduce((sum, count) => sum + (Number(count) || 0), 0);
    return {
      database, status, captured_at: capturedAt,
      bytes: finiteOrNull(manifest.bytes),
      // Same total `backup-status.mjs` reports, so the two never disagree.
      rows: Object.keys(manifest.row_counts ?? {}).length ? rows : finiteOrNull(manifest.rows),
      sha256: typeof manifest.sha256 === 'string' ? manifest.sha256 : null,
      verified,
      note,
    };
  });

  return {
    workflow,
    revision,
    checked_at: new Date(now.getTime()).toISOString(),
    max_age_hours: maxAgeHours,
    databases,
    problems: [...new Set(problems)].slice(0, 20).map(problem => problem.slice(0, 200)),
  };
}

export function workflowIdentity(env = process.env) {
  return {
    run_id: String(env.GITHUB_RUN_ID ?? ''),
    name: String(env.GITHUB_WORKFLOW_NAME ?? 'production backups'),
    ref: String(env.GITHUB_WORKFLOW_REF ?? env.GITHUB_REF ?? 'refs/heads/main'),
    event: String(env.GITHUB_EVENT_NAME ?? 'schedule'),
    repository: env.GITHUB_REPOSITORY ? String(env.GITHUB_REPOSITORY) : undefined,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let dir = 'backups';
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--dir') { dir = args[index + 1] ?? dir; index += 1; }
    else if (args[index] === '--dry-run') dryRun = true;
  }

  const env = process.env;
  const token = (env.CFLAB_BACKUP_ATTESTATION_TOKEN ?? '').trim();
  const workflow = workflowIdentity(env);
  const revision = String(env.GITHUB_SHA ?? '').trim().toLowerCase();
  const report = buildAttestation({ dir, workflow, revision });

  console.log(`report: ${report.databases.map(entry => `${entry.database}=${entry.status}`).join(' ')}`);
  for (const problem of report.problems) console.log(`problem: ${problem}`);

  if (dryRun) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  if (!/^[0-9a-f]{40}$/.test(revision)) {
    // Without a commit SHA the report cannot be tied to a revision, so it is not
    // sent at all.
    console.log('::warning title=Backup attestation not reported::GITHUB_SHA is not a commit SHA, so the report was not sent');
    return 0;
  }
  if (!token) {
    console.log('::warning title=Backup attestation not reported::CFLAB_BACKUP_ATTESTATION_TOKEN is not set. Provision the GitHub secret so the Console attests backup freshness automatically; until then an administrator can record the output of scripts/backup/backup-status.mjs --json in Bitcoin Signals Settings.');
    return 0;
  }
  // A run id that is not numeric would be rejected by the Worker as an
  // idempotency key, so it is reported here instead of as a 400.
  if (!/^\d{1,20}$/.test(workflow.run_id)) {
    console.log('::warning title=Backup attestation not reported::GITHUB_RUN_ID is not available, so the report was not sent');
    return 0;
  }

  const url = (env.CFLAB_ATTESTATION_URL ?? DEFAULT_ATTESTATION_URL).trim();
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    console.log('::warning title=Backup attestation not reported::the attestation endpoint could not be reached');
    return 1;
  }
  const text = await response.text();
  if (response.ok) {
    console.log(`attestation: HTTP ${response.status} ${text.slice(0, 300)}`);
    return 0;
  }
  // 409 means the Worker already holds newer evidence, or this delivery was
  // replayed. That is a reporting condition, not a backup failure.
  console.log(`::warning title=Backup attestation not recorded::HTTP ${response.status} ${text.slice(0, 300)}`);
  return response.status === 409 ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith('report-attestation.mjs')) {
  process.exitCode = await main();
}


