#!/usr/bin/env node
// Upload verified D1 backups into the backup bucket.
//
// Runs after scripts/backup/d1-export.mjs and after the isolated restore check, so
// only a backup that has been restored successfully is ever uploaded. Every
// artifact keeps its date-stamped key, and the client refuses to replace an
// existing object, so a re-run can never overwrite a stored backup.
//
// The destination bucket is deliberately constrained: it must not be the
// production file bucket, and this script has no delete path at all.
//
// Environment (never committed):
//   CFLAB_BACKUP_BUCKET      destination bucket, for example cflab-backups
//   CLOUDFLARE_ACCOUNT_ID    account that owns it
//   R2_ACCESS_KEY_ID         R2 S3 access key scoped to the backup bucket
//   R2_SECRET_ACCESS_KEY     matching secret
//
// Usage: node scripts/backup/upload-backups.mjs --dir <backup dir> [--report <file>]

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createR2Client } from './r2-client.mjs';
import { validateManifest, verifyArtifactAgainstManifest, writeJsonFile } from './lib.mjs';

// Writing backups into production storage would defeat the point of a backup.
export const FORBIDDEN_DESTINATIONS = new Set(['cflab-files', 'labs-smallbizguru-backups']);

export function r2FromEnvironment(env = process.env, { fetchImpl } = {}) {
  const bucket = env.CFLAB_BACKUP_BUCKET;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID ?? env.R2_ACCOUNT_ID;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  const missing = Object.entries({ CFLAB_BACKUP_BUCKET: bucket, CLOUDFLARE_ACCOUNT_ID: accountId, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey })
    .filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`missing backup configuration: ${missing.join(', ')} (see docs/BACKUP-RESTORE.md)`);
  if (FORBIDDEN_DESTINATIONS.has(bucket)) throw new Error(`refusing to write backups into "${bucket}"; use a dedicated backup bucket`);
  return createR2Client({ accountId, bucket, accessKeyId, secretAccessKey, fetchImpl });
}

// The restore step writes `restore-<name>.json` beside `restore-verify.mjs`'s
// manifest, where <name> is the manifest file name without `.manifest.json`.
export function restoreReportPath(dir, manifestName) {
  return path.join(dir, `restore-${manifestName.replace(/\.manifest\.json$/, '')}.json`);
}

// Why a manifest has no acceptable restore proof, or null when it has one. An
// unreadable, failed, or mismatched report all mean "not verified".
export function restoreProofProblem(dir, manifestName, manifest) {
  let report;
  try {
    report = JSON.parse(readFileSync(restoreReportPath(dir, manifestName), 'utf8'));
  } catch {
    return `no restore report at ${path.basename(restoreReportPath(dir, manifestName))}`;
  }
  if (report?.ok !== true) return `the restore report records ok=${report?.ok}`;
  if (report.database !== manifest.database) return `the restore report is for ${report.database}, not ${manifest.database}`;
  return null;
}

export async function uploadBackups({ dir, client = r2FromEnvironment(), verifiedOnly = false }) {
  const manifests = readdirSync(dir).filter(name => name.endsWith('.manifest.json')).sort();
  if (!manifests.length) throw new Error(`no manifests found in ${dir}; run d1-export.mjs first`);
  const uploaded = [];
  const skipped = [];
  for (const name of manifests) {
    const manifestPath = path.join(dir, name);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const problems = validateManifest(manifest);
    if (problems.length) throw new Error(`${name} is not a usable manifest:\n- ${problems.join('\n- ')}`);
    const artifactProblems = await verifyArtifactAgainstManifest(manifest, path.join(dir, manifest.file));
    if (artifactProblems.length) throw new Error(`${name}: ${artifactProblems.join('; ')}`);

    // Uploading an export whose restore has not been proved would store an
    // unverified backup, so it is skipped instead (the job still fails on it).
    if (verifiedOnly) {
      const proofProblem = restoreProofProblem(dir, name, manifest);
      if (proofProblem) {
        skipped.push({ database: manifest.database, reason: proofProblem });
        console.warn(`SKIP  ${manifest.database}: not uploaded because it was not restored and verified in this run (${proofProblem})`);
        continue;
      }
    }

    // The stored key mirrors the export's date-stamped naming.
    const base = `d1/${manifest.database}/${manifest.captured_at.slice(0, 10)}/${manifest.database}-${manifest.stamp}`;
    const keys = { sql: `${base}.sql`, checksum: `${base}.sql.sha256`, manifest: `${base}.manifest.json` };
    const body = readFileSync(path.join(dir, manifest.file));
    const sql = await client.putObject(keys.sql, body, { contentType: 'application/sql' });
    await client.putObject(keys.checksum, readFileSync(path.join(dir, `${manifest.file}.sha256`)), { contentType: 'text/plain' });
    await client.putObject(keys.manifest, `${JSON.stringify(manifest, null, 2)}\n`, { contentType: 'application/json' });
    uploaded.push({ database: manifest.database, keys, bytes: sql.size, sha256: manifest.sha256 });
    console.log(`OK    ${manifest.database}: uploaded ${keys.sql} (${sql.size} bytes)`);
  }
  return { uploaded, skipped };
}

async function main() {
  const args = process.argv.slice(2);
  const dirIndex = args.indexOf('--dir');
  const dir = dirIndex === -1 ? 'backups' : args[dirIndex + 1];
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/backup/upload-backups.mjs --dir <backup dir> [--verified-only] [--report <file>]');
    return;
  }
  const result = await uploadBackups({ dir, verifiedOnly: args.includes('--verified-only') });
  const reportIndex = args.indexOf('--report');
  if (reportIndex !== -1) writeJsonFile(args[reportIndex + 1], result);
  console.log(`OK    uploaded ${result.uploaded.length} backup(s) to ${process.env.CFLAB_BACKUP_BUCKET}${result.skipped.length ? `, skipped ${result.skipped.length} unverified` : ''}`);
  if (result.skipped.length) {
    console.error(`FAIL  not every export was verified and uploaded: ${result.skipped.map(entry => entry.database).join(', ')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`FAIL: ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
