#!/usr/bin/env node
// Report the verified result of the `production backups` workflow to the Worker.
//
// Why this exists: the workflow already exports, restores, verifies, uploads, and
// re-checks the bucket, but that proof stopped at the workflow log. The operations
// Console could only show an administrator-recorded attestation, so a green backup
// run still surfaced as "attestation older than 30h" (see
// docs/PRODUCTION-HEALTH-2026-12-11.md).
//
// This script reads the run's own artifacts and POSTs one bounded report to
// `POST /api/backup/attestation`. The Worker holds no backup-bucket credential: it
// authenticates the caller with the Worker Secret
// `CFLAB_BACKUP_ATTESTATION_TOKEN` (sent here as a bearer token from a GitHub
// Actions secret) and writes one row. The Worker recomputes the verdict from the
// evidence, so a report cannot assert its own.
//
// A database is reported `verified` only when this run closes the whole loop for
// ONE artifact, matched by digest and capture time at every step:
//
//   export manifest  (digest, capture time, size)
//     -> isolated restore  (ok, quick_check, foreign keys, artifact digest)
//       -> R2 upload       (digest, size, stored keys)
//         -> bucket read   (the stored object is fresh, same digest, same capture time)
//
// Anything missing, unreadable, mismatched, or contradictory fails closed: the
// database is reported as not verified, with the exact broken link named.
//
// A failed attempt is not a stale backup. When the attempt did not verify but the
// bucket read shows a previously stored backup that is still fresh, the entry says
// so (`status: fresh`, `stored: true`, `verified: false`, `attempt: failed`), so
// the Console can report "the backups are current, but last night's run failed"
// instead of "the backups are stale".
//
// This step never captures, restores, uploads, or deletes anything: it is read-only
// on the run's artifacts. Without a token (or with an unusable endpoint
// configuration) it says so loudly and does not send anything — a reporting gap is
// telemetry, not a backup failure.
//
// Usage:  node scripts/backup/report-attestation.mjs --dir backups [--dry-run]
// Env:    CFLAB_BACKUP_ATTESTATION_TOKEN, CFLAB_ATTESTATION_URL,
//         GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_WORKFLOW_REF, GITHUB_EVENT_NAME,
//         GITHUB_SHA, GITHUB_REPOSITORY

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_ATTESTATION_URL = 'https://cflab.aismallbizguru.com/api/backup/attestation';
export const ATTESTATION_PATH = '/api/backup/attestation';
/** Only these hosts may ever receive the credential. */
export const TRUSTED_ATTESTATION_HOSTS = new Set(['cflab.aismallbizguru.com']);
export const MAX_AGE_HOURS = 30;
const DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'];

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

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

function iso(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function positive(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function digest(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value) ? value : null;
}


// Verifies the chain for one database and returns the evidence plus the exact
// broken links. Exported so every branch is testable without a bucket or a run.
export function verifyDatabaseChain({ database, manifest, restore, upload, skipped, stored }) {
  const broken = [];
  if (!manifest) broken.push('no export manifest for this database');
  else {
    if (!digest(manifest.sha256)) broken.push('the manifest has no artifact digest');
    if (!iso(manifest.captured_at)) broken.push('the manifest has no capture timestamp');
    if (!positive(manifest.bytes)) broken.push('the manifest has no artifact size');
  }
  if (!restore) broken.push('no isolated-restore report for this database');
  else {
    if (restore.ok !== true) broken.push(`the isolated restore recorded ok=${restore.ok}`);
    if (restore.database !== database) broken.push('the restore report is for another database');
    // Both integrity checks must be stated and passing. A report that omits them is
    // not evidence that they passed, so a missing field fails closed.
    const quickCheck = restore.quickCheck ?? restore.quick_check;
    if (quickCheck !== 'ok') {
      broken.push(quickCheck === undefined || quickCheck === null
        ? 'the restore report does not record a quick_check result'
        : `the restored copy failed quick_check (${String(quickCheck).slice(0, 40)})`);
    }
    const foreignKeyRaw = restore.foreignKeyViolations ?? restore.foreign_key_violations;
    const foreignKeys = typeof foreignKeyRaw === 'number' ? foreignKeyRaw : Number.NaN;
    if (!Number.isFinite(foreignKeys)) {
      broken.push('the restore report does not record foreign-key violations');
    } else if (foreignKeys !== 0) {
      broken.push(`the restored copy has ${foreignKeys} foreign-key violation(s)`);
    }
    if (manifest) {
      if (restore.artifact_sha256 !== manifest.sha256) broken.push('the restored artifact digest does not match the manifest');
      if (restore.manifest && restore.manifest.sha256 !== manifest.sha256) broken.push('the restore report carries a different manifest digest');
      if (restore.manifest && restore.manifest.captured_at !== manifest.captured_at) broken.push('the restore report carries a different capture time');
    }
  }
  if (skipped) broken.push(`the upload step skipped this database (${String(skipped.reason ?? 'no reason recorded').slice(0, 120)})`);
  if (!upload) broken.push('no upload record for this database');
  else {
    if (manifest) {
      if (upload.sha256 !== manifest.sha256) broken.push('the uploaded artifact digest does not match the manifest');
      if (Number(upload.bytes) !== Number(manifest.bytes)) broken.push('the uploaded artifact size does not match the manifest');
      const expectedKey = `d1/${manifest.database}/${String(manifest.captured_at).slice(0, 10)}/${manifest.database}-${manifest.stamp}.sql`;
      if (upload.keys?.sql && upload.keys.sql !== expectedKey) broken.push('the stored object key does not match the manifest stamp');
    }
    if (!upload.keys?.sql || !upload.keys?.manifest) broken.push('the upload record does not name the stored objects');
  }
  if (!stored) broken.push('the bucket freshness report does not cover this database');
  else {
    if (stored.status !== 'fresh') broken.push(`the stored backup is ${stored.status}`);
    if (manifest) {
      if (stored.sha256 !== manifest.sha256) broken.push('the stored artifact digest does not match the manifest');
      if (stored.captured_at !== manifest.captured_at) broken.push('the stored capture time does not match the manifest');
      if (upload?.keys?.manifest && stored.key !== upload.keys.manifest) broken.push('the stored manifest key does not match the upload record');
    }
  }
  return broken;
}
export function buildAttestation({ dir, now = new Date(), workflow, revision, maxAgeHours = MAX_AGE_HOURS }) {
  const manifests = list(dir, '.manifest.json').map(readJson).filter(Boolean);
  const restores = list(dir, '.json')
    .filter(path => /restore-[^/]*\.json$/.test(path))
    .map(readJson).filter(Boolean);
  const exports = list(dir, '.json')
    .filter(path => /export-report-[^/]*\.json$/.test(path))
    .map(readJson).filter(Boolean);
  // Machine-readable stage outputs. Without them nothing can be closed, so their
  // absence is reported as a problem rather than assumed away.
  const uploadReport = readJson(join(dir, 'upload-report.json'));
  const freshnessReport = readJson(join(dir, 'backup-status.json'));

  const problems = [];
  const uploaded = Array.isArray(uploadReport?.uploaded) ? uploadReport.uploaded : [];
  const skippedUploads = Array.isArray(uploadReport?.skipped) ? uploadReport.skipped : [];
  if (!uploadReport) problems.push('upload: no upload report in this run, so no upload can be confirmed');
  else if (typeof uploadReport !== 'object') problems.push('upload: the upload report is not an object');
  if (!freshnessReport) problems.push('freshness: no bucket freshness report in this run, so no stored backup can be confirmed');
  else if (freshnessReport.ok !== true) problems.push('freshness: the bucket freshness check did not pass');
  const freshnessRows = Array.isArray(freshnessReport?.report) ? freshnessReport.report : [];
  // A freshness report that failed as a whole cannot be used to prove any single
  // database, even if one of its rows still reads "fresh": that combination is
  // contradictory, and contradictory evidence fails closed.
  const freshnessFailed = freshnessReport !== null && freshnessReport.ok !== true;
  for (const report of exports) {
    for (const failure of report.failures ?? []) {
      problems.push(`${failure.database}: not exported (${String(failure.error ?? 'unknown error').slice(0, 120)})`);
    }
  }

  const databases = DATABASES.map(database => {
    const manifest = manifests.find(entry => entry.database === database) ?? null;
    const restore = restores.find(entry => entry.database === database) ?? null;
    const upload = uploaded.find(entry => entry?.database === database) ?? null;
    const skipped = skippedUploads.find(entry => entry?.database === database) ?? null;
    const stored = freshnessRows.find(entry => entry?.database === database) ?? null;

    const broken = verifyDatabaseChain({ database, manifest, restore, upload, skipped, stored });
    if (freshnessFailed) broken.unshift('the bucket freshness check did not pass');
    const verified = broken.length === 0;
    for (const reason of broken) problems.push(`${database}: ${reason}`);

    // Identity comes from the artifact this run proved, or — when the attempt
    // failed — from the stored object the bucket read describes. Never from a
    // local manifest that was not proven to be the stored one.
    const capturedAt = verified ? iso(manifest.captured_at) : iso(stored?.captured_at);
    const sha256 = verified ? digest(manifest.sha256) : digest(stored?.sha256);
    const bytes = verified ? positive(manifest.bytes) : positive(stored?.bytes);
    const rowTotal = manifest ? Object.values(manifest.row_counts ?? {}).reduce((sum, count) => sum + (Number(count) || 0), 0) : 0;
    const rows = verified ? (Object.keys(manifest.row_counts ?? {}).length ? rowTotal : positive(manifest.rows) ?? 0) : (stored?.rows ?? null);

    const storedFresh = stored?.status === 'fresh' && iso(stored.captured_at) !== null;
    const status = verified || storedFresh ? 'fresh' : stored?.status === 'stale' ? 'stale' : 'missing';
    const captured = Date.parse(capturedAt ?? '');
    const withinWindow = Number.isFinite(captured) && now.getTime() - captured >= 0 && now.getTime() - captured <= maxAgeHours * 3_600_000;

    const note = verified ? null
      : !storedFresh ? broken[0] ?? 'the stored backup is not fresh'
      : `the stored backup from ${capturedAt} is still fresh, but this attempt did not verify it (${broken[0] ?? 'unknown reason'})`;
    return {
      database,
      // A capture the bucket read calls fresh is only reportable as fresh while it
      // is inside the window; the Worker recomputes this too.
      status: status === 'fresh' && !withinWindow ? 'stale' : status,
      captured_at: capturedAt,
      bytes,
      rows: rows === null ? null : Number(rows),
      sha256,
      verified,
      stored: stored !== null,
      attempt: verified ? 'verified' : 'failed',
      note: note === null ? null : String(note).slice(0, 300),
    };
  });

  return {
    workflow,
    revision,
    checked_at: new Date(now.getTime()).toISOString(),
    max_age_hours: maxAgeHours,
    freshness_ok: freshnessReport ? freshnessReport.ok === true : null,
    databases,
    problems: [...new Set(problems)].slice(0, 20).map(problem => String(problem).slice(0, 200)),
  };
}

export function workflowIdentity(env = process.env) {
  // GitHub keeps GITHUB_RUN_ID across re-runs of the same run and increments
  // GITHUB_RUN_ATTEMPT, so the pair — not the run id alone — identifies a delivery.
  const attempt = String(env.GITHUB_RUN_ATTEMPT ?? '').trim();
  return {
    run_id: String(env.GITHUB_RUN_ID ?? '').trim(),
    run_attempt: attempt === '' ? '1' : attempt,
    name: String(env.GITHUB_WORKFLOW_NAME ?? 'production backups'),
    ref: String(env.GITHUB_WORKFLOW_REF ?? env.GITHUB_REF ?? 'refs/heads/main'),
    event: String(env.GITHUB_EVENT_NAME ?? 'schedule'),
    repository: env.GITHUB_REPOSITORY ? String(env.GITHUB_REPOSITORY) : undefined,
  };
}

// An unset, empty, or whitespace-only value means "use the documented default".
// `??` alone is not enough: GitHub can supply "" for a variable that exists, and
// that string must not become the destination.
export function resolveAttestationUrl(raw, { hosts = TRUSTED_ATTESTATION_HOSTS } = {}) {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (candidate === '') return DEFAULT_ATTESTATION_URL;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('CFLAB_ATTESTATION_URL is not a valid absolute URL');
  }
  if (url.protocol !== 'https:') throw new Error('CFLAB_ATTESTATION_URL must use HTTPS');
  if (url.username || url.password) throw new Error('CFLAB_ATTESTATION_URL must not carry credentials');
  if (url.port !== '' && url.port !== '443') throw new Error('CFLAB_ATTESTATION_URL must not use an explicit port');
  if (!hosts.has(url.hostname)) throw new Error(`CFLAB_ATTESTATION_URL host ${url.hostname} is not a trusted attestation destination`);
  if (url.pathname !== ATTESTATION_PATH) throw new Error(`CFLAB_ATTESTATION_URL must be exactly ${ATTESTATION_PATH}`);
  if (url.search !== '' || url.hash !== '') throw new Error('CFLAB_ATTESTATION_URL must not carry a query or fragment');
  return url.toString();
}

// One POST, no redirects. Exported with an injectable fetch so the transport rules
// are testable without a network.
export async function deliverAttestation({ url, token, report, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const response = await fetchImpl(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(timeoutMs),
  });
  // `redirect: 'error'` throws in undici; a manual implementation that returns the
  // 3xx instead must not be treated as success.
  if (response.status >= 300 && response.status < 400) {
    return { ok: false, status: response.status, body: 'the attestation endpoint answered with a redirect' };
  }
  const body = await response.text().catch(() => '');
  return { ok: response.ok, status: response.status, body: body.slice(0, 300) };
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

  // An unusable endpoint configuration is a misconfiguration worth seeing, so it
  // fails this step (the workflow keeps the step continue-on-error, so the backup
  // run itself is unaffected).
  let url;
  try {
    url = resolveAttestationUrl(env.CFLAB_ATTESTATION_URL);
  } catch (error) {
    console.log(`::error title=Backup attestation not reported::${error.message}. Set the CFLAB_ATTESTATION_URL repository variable to ${DEFAULT_ATTESTATION_URL} or leave it unset.`);
    return 1;
  }

  let result;
  try {
    result = await deliverAttestation({ url, token, report });
  } catch {
    console.log('::warning title=Backup attestation not reported::the attestation endpoint could not be reached or refused the redirect');
    return 1;
  }
  if (result.ok) {
    console.log(`attestation: HTTP ${result.status} ${result.body}`);
    return 0;
  }
  // 409 means the Worker already holds newer evidence, or this delivery was
  // replayed/out of order. That is a reporting condition, not a backup failure.
  console.log(`::warning title=Backup attestation not recorded::HTTP ${result.status} ${result.body}`);
  return result.status === 409 ? 0 : 1;
}


if (process.argv[1] && process.argv[1].endsWith('report-attestation.mjs')) {
  process.exitCode = await main();
}


