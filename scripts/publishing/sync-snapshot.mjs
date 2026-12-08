#!/usr/bin/env node
// Sync a reviewed publishing-registry.json snapshot into CFLab's authenticated
// /api/admin/publishing/snapshot endpoint with SHA-256 content-digest provenance.
//
// Usage:
//   CFLAB_ADMIN_SESSION=cflu_... node scripts/publishing/sync-snapshot.mjs \
//     --file ../elasticbanana/publishing-registry.json \
//     --repo hmarquardt/elasticbanana --branch main --commit <sha> \
//     --api-url https://cflab.aismallbizguru.com [--dry-run]
//
// Never prints the session token.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalize(value[k]);
    return out;
  }
  return value;
}

function parseArgs(argv) {
  const args = { dryRun: false, branch: 'main', commit: 'local', apiUrl: 'http://127.0.0.1:8787' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--repo') args.repo = argv[++i];
    else if (a === '--branch') args.branch = argv[++i];
    else if (a === '--commit') args.commit = argv[++i];
    else if (a === '--api-url') args.apiUrl = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!args.file || !args.repo) {
    throw new Error('Required arguments: --file <path> --repo <owner/repo>');
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = readFileSync(args.file, 'utf8');
  const document = JSON.parse(raw);
  const sha256 = createHash('sha256').update(JSON.stringify(canonicalize(document))).digest('hex');

  const payload = {
    source_repo: args.repo,
    source_branch: args.branch,
    source_commit: args.commit,
    expected_sha256: sha256,
    document,
  };

  console.log(JSON.stringify({
    dry_run: args.dryRun,
    source_repo: args.repo,
    source_branch: args.branch,
    source_commit: args.commit,
    destinations: Array.isArray(document.destinations) ? document.destinations.length : 0,
    content_sha256: sha256,
  }, null, 2));

  if (args.dryRun) return;

  const token = process.env.CFLAB_ADMIN_SESSION || '';
  if (!token) {
    console.error('Missing CFLAB_ADMIN_SESSION environment variable.');
    process.exit(2);
  }

  const endpoint = `${args.apiUrl.replace(/\/$/, '')}/api/admin/publishing/snapshot`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`Snapshot sync failed (HTTP ${res.status}): ${text}`);
    process.exit(1);
  }
  console.log(`Synced snapshot cleanly (HTTP ${res.status}): ${text}`);
}

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
