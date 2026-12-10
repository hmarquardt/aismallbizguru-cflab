import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalQuery, createR2Client, signRequest, uriEncode } from '../../scripts/backup/r2-client.mjs';
import { mirror, mirrorKeyFor, planMirror, verifyMirror } from '../../scripts/backup/r2-mirror.mjs';
import { describeRecovery, parseMirrorKey, versionsByKey } from '../../scripts/backup/r2-recover.mjs';
import { FORBIDDEN_DESTINATIONS, r2FromEnvironment } from '../../scripts/backup/upload-backups.mjs';
import { sha256Bytes } from '../../scripts/backup/lib.mjs';

// AWS publishes SigV4 test vectors; get-vanilla is the canonical example. Matching
// it exactly is what makes the signing code trustworthy without credentials.
test('SigV4 signing reproduces the published AWS get-vanilla vector', () => {
  const signed = signRequest({
    method: 'GET',
    path: '/',
    query: {},
    headers: { host: 'example.amazonaws.com' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    service: 'service',
    date: new Date('2015-08-30T12:36:00Z'),
  });
  assert.equal(signed.signedHeaders.join(';'), 'host;x-amz-date');
  assert.equal(signed.signature, '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  assert.equal(
    signed.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
  );
});

test('canonical query and URI encoding follow RFC 3986', () => {
  assert.equal(uriEncode('a b/c', false), 'a%20b/c');
  assert.equal(uriEncode('a b/c'), 'a%20b%2Fc');
  assert.equal(uriEncode("!'()*"), '%21%27%28%29%2A');
  assert.equal(canonicalQuery({ 'list-type': '2', prefix: 'd1/', 'max-keys': '10' }), 'list-type=2&max-keys=10&prefix=d1%2F');
  assert.equal(canonicalQuery({ b: '2', a: '1' }), 'a=1&b=2');
});

// A fake fetch that behaves like the small slice of the S3 API the client uses.
function fakeR2({ objects = {}, onPut } = {}) {
  const store = { ...objects };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const key = decodeURIComponent(new URL(url).pathname.replace(/^\/[^/]+\//, ''));
    const method = init.method ?? 'GET';
    calls.push({ method, key });
    if (method === 'GET' && new URL(url).searchParams.has('list-type')) {
      const contents = Object.entries(store).map(([name, value]) => `<Contents><Key>${name}</Key><Size>${value.length}</Size><ETag>&quot;${sha256Bytes(value).slice(0, 8)}&quot;</ETag><LastModified>2026-10-16T00:00:00.000Z</LastModified></Contents>`).join('');
      return new Response(`<?xml version="1.0"?><ListBucketResult>${contents}<IsTruncated>false</IsTruncated></ListBucketResult>`, { status: 200 });
    }
    if (method === 'HEAD') return new Response(null, { status: key in store ? 200 : 404, headers: { 'content-length': String((store[key] ?? '').length) } });
    if (method === 'GET') return key in store ? new Response(store[key], { status: 200 }) : new Response('missing', { status: 404 });
    if (method === 'PUT') {
      if (onPut) onPut(key, init.body);
      if (key in store) return new Response('exists', { status: 412 });
      store[key] = init.body;
      return new Response(null, { status: 200 });
    }
    return new Response('unsupported', { status: 405 });
  };
  return { fetchImpl, store, calls };
}

function clientFor(fake, bucket = 'cflab-backups') {
  return createR2Client({ accountId: 'acct', bucket, accessKeyId: 'AK', secretAccessKey: 'SK', fetchImpl: fake.fetchImpl });
}

test('the R2 client lists objects, reads bytes, and never overwrites', async () => {
  const fake = fakeR2({ objects: { 'files/a.txt': 'hello' } });
  const client = clientFor(fake);
  const listed = await client.listObjects({ prefix: 'files/' });
  assert.deepEqual(listed.map(entry => entry.key), ['files/a.txt']);
  assert.equal(await client.getObject('files/a.txt'), 'hello');
  assert.equal(await client.headObject('files/missing.txt'), null);
  assert.equal((await client.getObjectBuffer('files/a.txt')).toString(), 'hello');

  const created = await client.putObject('files/b.txt', 'world');
  assert.equal(created.size, 5);
  await assert.rejects(client.putObject('files/b.txt', 'different'), /refusing to overwrite an existing backup object/);
  assert.equal(fake.store['files/b.txt'], 'world', 'the first write must survive the refused overwrite');
});

test('the R2 client exposes no delete operation', () => {
  const client = clientFor(fakeR2());
  for (const name of Object.keys(client)) {
    assert.doesNotMatch(name, /delete|remove|purge/i, `the backup client must not expose ${name}`);
  }
});

test('backups cannot be written into a production or legacy bucket', () => {
  for (const bucket of FORBIDDEN_DESTINATIONS) {
    assert.throws(() => r2FromEnvironment({ CFLAB_BACKUP_BUCKET: bucket, CLOUDFLARE_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'a', R2_SECRET_ACCESS_KEY: 'b' }), /refusing to write backups into/);
  }
  assert.throws(() => r2FromEnvironment({}), /missing backup configuration/);
});

test('an export whose restore failed is never uploaded, and its database stays stale', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'cflab-partial-upload-'));
  const { uploadBackups } = await import('../../scripts/backup/upload-backups.mjs');
  const { assessFreshness, loadBackupManifests } = await import('../../scripts/backup/backup-status.mjs');
  const { sha256Bytes } = await import('../../scripts/backup/lib.mjs');

  const capturedAt = '2026-12-10T03:45:42Z';
  const write = (database, restoreOutcome) => {
    const sql = `PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE IF NOT EXISTS "d1_migrations"(id INTEGER);\nINSERT INTO "d1_migrations" ("id") VALUES(1);\n`;
    const file = `${database}-20261210T034542Z.sql`;
    writeFileSync(path.join(dir, file), sql);
    writeFileSync(path.join(dir, `${file}.sha256`), `${sha256Bytes(sql)}  ${file}\n`);
    writeFileSync(path.join(dir, `${database}-20261210T034542Z.manifest.json`), JSON.stringify({
      schema_version: 1, kind: 'd1-export', database, database_id: 'id', captured_at: capturedAt,
      stamp: '20261210T034542Z', format: 'sql', file, bytes: Buffer.byteLength(sql), sha256: sha256Bytes(sql),
      tables: ['d1_migrations'], row_counts: { d1_migrations: 1 }, source: 'test', tool: 'wrangler', tool_version: '4.135.0',
    }, null, 2));
    writeFileSync(path.join(dir, `restore-${database}-20261210T034542Z.json`), JSON.stringify({
      database, mode: 'local', ok: restoreOutcome, quickCheck: restoreOutcome ? 'ok' : 'unknown',
    }));
  };
  write('cflab', false);          // statement too long: SQLITE_TOOBIG
  write('cflab-analytics', true); // restored and verified

  const fake = fakeR2({});
  const result = await uploadBackups({ dir, client: clientFor(fake), verifiedOnly: true });
  assert.deepEqual(result.uploaded.map(entry => entry.database), ['cflab-analytics']);
  assert.deepEqual(result.skipped.map(entry => entry.database), ['cflab']);
  assert.match(result.skipped[0].reason, /ok=false/);
  assert.equal(fake.calls.filter(call => call.method === 'PUT').length, 3, 'only the verified backup is stored (sql + checksum + manifest)');

  // The freshness report still runs, and it names the database whose restore failed.
  const manifests = await loadBackupManifests({ client: clientFor(fake) });
  const freshness = assessFreshness({ databases: ['cflab', 'cflab-analytics'], manifests, now: Date.parse('2026-12-10T06:00:00Z'), maxAgeHours: 30 });
  assert.equal(freshness.ok, false);
  assert.deepEqual(freshness.report.map(entry => [entry.database, entry.status]), [['cflab', 'missing'], ['cflab-analytics', 'fresh']]);
  assert.match(freshness.stale.join(' '), /cflab: no backup found/);
});

test('without --verified-only an artifact is still uploaded only when it matches its manifest', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'cflab-upload-'));
  const { uploadBackups } = await import('../../scripts/backup/upload-backups.mjs');
  const { sha256Bytes } = await import('../../scripts/backup/lib.mjs');
  const sql = 'PRAGMA defer_foreign_keys=TRUE;\n';
  const file = 'cflab-20261210T034542Z.sql';
  writeFileSync(path.join(dir, file), sql);
  writeFileSync(path.join(dir, `${file}.sha256`), `${sha256Bytes(sql)}  ${file}\n`);
  writeFileSync(path.join(dir, 'cflab-20261210T034542Z.manifest.json'), JSON.stringify({
    schema_version: 1, kind: 'd1-export', database: 'cflab', captured_at: '2026-12-10T03:45:42Z', stamp: '20261210T034542Z',
    format: 'sql', file, bytes: Buffer.byteLength(sql), sha256: sha256Bytes(sql), tables: [], row_counts: {},
  }));
  const fake = fakeR2({});
  const result = await uploadBackups({ dir, client: clientFor(fake) });
  assert.deepEqual(result.uploaded.map(entry => entry.database), ['cflab']);
  assert.deepEqual(result.skipped, []);
});

test('mirror keys are content-addressed so a deletion cannot propagate', () => {
  assert.equal(mirrorKeyFor('apps/x/photo.jpg', 'abc123'), 'files/abc123/apps/x/photo.jpg');
  const plan = planMirror({
    sourceObjects: [{ key: 'a', sha256: 'h1' }, { key: 'b', sha256: 'h2' }],
    mirroredKeys: [mirrorKeyFor('a', 'h1')],
  });
  assert.deepEqual(plan.toCopy.map(entry => entry.key), ['b']);
  assert.equal(plan.alreadyMirrored, 1);
});

test('mirroring copies only new content and writes a manifest', async () => {
  const source = fakeR2({ objects: { 'a.txt': 'one', 'b.txt': 'two' } });
  const destination = fakeR2({ objects: { [mirrorKeyFor('a.txt', sha256Bytes('one'))]: 'one' } });
  const result = await mirror({
    source: clientFor(source, 'cflab-files'), destination: clientFor(destination),
    apply: true, log: () => {}, stamp: '20261016T040000Z',
  });

  assert.equal(result.applied, 1, 'only the object missing from the mirror is copied');
  assert.equal(String(destination.store[mirrorKeyFor('b.txt', sha256Bytes('two'))]), 'two');
  const copied = result.manifest.entries.find(entry => entry.key === 'b.txt');
  assert.equal(copied.sha256, sha256Bytes('two'));
  // The already-present object is recognised by content, not by key, and skipped.
  const skipped = result.manifest.entries.find(entry => entry.key === 'a.txt');
  assert.equal(skipped.skipped, 'already mirrored');
  assert.ok(result.manifestKey.startsWith('files/manifests/'));
  // Nothing was deleted from either side.
  assert.deepEqual(Object.keys(source.store).sort(), ['a.txt', 'b.txt']);
});

test('concurrent copying writes every object exactly once and keeps the manifest ordered', async () => {
  const objects = {};
  for (let index = 0; index < 25; index += 1) objects[`obj-${index}.bin`] = `content-${index}`;
  // A second key with identical content is stored at its own path: the mirror key
  // keeps the original key, so a restore can put every object back where it was.
  objects['duplicate.bin'] = 'content-0';
  const source = fakeR2({ objects });
  const destination = fakeR2();
  const result = await mirror({
    source: clientFor(source, 'cflab-files'), destination: clientFor(destination),
    apply: true, concurrency: 8, log: () => {}, stamp: '20261016T050000Z',
  });

  const written = Object.keys(destination.store).filter(key => key.startsWith('files/') && !key.startsWith('files/manifests/'));
  assert.equal(result.applied, 26, 'every source key is copied once');
  assert.equal(written.length, 26);
  assert.equal(String(destination.store[mirrorKeyFor('obj-7.bin', sha256Bytes('content-7'))]), 'content-7');
  assert.equal(String(destination.store[mirrorKeyFor('duplicate.bin', sha256Bytes('content-0'))]), 'content-0');

  const keys = result.manifest.entries.map(entry => entry.mirrorKey);
  assert.deepEqual(keys, [...keys].sort(), 'the manifest is sorted, so it cannot depend on completion order');
  // Nothing was lost from the source, and the manifest accounts for the mirror.
  assert.equal(Object.keys(source.store).length, 26);
  assert.equal(result.manifest.copied_this_run, 26);
  assert.equal(result.manifest.mirrored_objects, 26);
});

test('a copy limit bounds how many objects a run starts', async () => {
  const objects = {};
  for (let index = 0; index < 10; index += 1) objects[`obj-${index}.bin`] = `value-${index}`;
  const result = await mirror({
    source: clientFor(fakeR2({ objects }), 'cflab-files'), destination: clientFor(fakeR2()),
    apply: true, limit: 4, concurrency: 3, log: () => {}, stamp: '20261016T060000Z',
  });
  assert.equal(result.applied, 4);
});

test('transient read failures are retried, but real errors are not', async () => {
  const attempts = [];
  const flaky = async (url, init = {}) => {
    attempts.push(init.method ?? 'GET');
    if (attempts.length <= 2) return new Response('server error', { status: 500 });
    return new Response('<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', { status: 200 });
  };
  const client = createR2Client({ accountId: 'acct', bucket: 'cflab-backups', accessKeyId: 'AK', secretAccessKey: 'SK', fetchImpl: flaky, wait: async () => {} });
  assert.deepEqual(await client.listObjects({}), []);
  assert.equal(attempts.length, 3, 'two failures then a success');

  let deniedCalls = 0;
  const denied = async () => { deniedCalls += 1; return new Response('denied', { status: 403 }); };
  const deniedClient = createR2Client({ accountId: 'acct', bucket: 'cflab-files', accessKeyId: 'AK', secretAccessKey: 'SK', fetchImpl: denied, wait: async () => {} });
  await assert.rejects(deniedClient.listObjects({}), /HTTP 403/);
  assert.equal(deniedCalls, 1, 'a scope denial is not retried');

  let networkCalls = 0;
  const flakyNetwork = async () => { networkCalls += 1; if (networkCalls === 1) throw new Error('socket hang up'); return new Response(null, { status: 404 }); };
  const networkClient = createR2Client({ accountId: 'acct', bucket: 'cflab-backups', accessKeyId: 'AK', secretAccessKey: 'SK', fetchImpl: flakyNetwork, wait: async () => {} });
  assert.equal(await networkClient.headObject('missing'), null);
  assert.equal(networkCalls, 2, 'a network blip is retried');
});

test('writes are single-shot so a failed write is never silently retried', async () => {
  let puts = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'HEAD') return new Response(null, { status: 404 });
    puts += 1;
    return new Response('transient', { status: 500 });
  };
  const client = createR2Client({ accountId: 'acct', bucket: 'cflab-backups', accessKeyId: 'AK', secretAccessKey: 'SK', fetchImpl, wait: async () => {} });
  await assert.rejects(client.putObject('files/x', 'data'), /HTTP 500/);
  assert.equal(puts, 1, 'the write is attempted once and the run fails, so the next run resumes');
});

test('a mirror key parses back into the digest and the production key', () => {
  const digest = sha256Bytes('payload');
  assert.deepEqual(parseMirrorKey(mirrorKeyFor('apps/x/photo.jpg', digest)), { sha256: digest, key: 'apps/x/photo.jpg' });
  assert.equal(parseMirrorKey('files/manifests/r2-20261016T000000Z.json'), null, 'manifests are not object versions');
  assert.equal(parseMirrorKey('d1/cflab/2026-10-16/cflab-x.sql'), null, 'database backups are not mirror objects');
});

test('recovery lists every version and identifies a superseded one', () => {
  const older = sha256Bytes('v1');
  const newer = sha256Bytes('v2');
  const mirrorObjects = [
    { key: mirrorKeyFor('note.txt', older), size: 2, lastModified: '2026-10-01T00:00:00.000Z' },
    { key: mirrorKeyFor('note.txt', newer), size: 2, lastModified: '2026-10-15T00:00:00.000Z' },
    { key: mirrorKeyFor('other.txt', older), size: 2, lastModified: '2026-10-15T00:00:00.000Z' },
  ];
  const grouped = versionsByKey(mirrorObjects);
  assert.equal(grouped.size, 2);
  assert.equal(grouped.get('note.txt').length, 2);
  assert.equal(grouped.get('note.txt')[0].sha256, newer, 'the newest version is listed first');

  // Production now holds v2, so v1 is the version a replacement destroyed.
  const recovery = describeRecovery({ mirrorObjects, key: 'note.txt', productionDigest: newer });
  assert.equal(recovery.currentVersionMirrored, true);
  assert.equal(recovery.supersededVersions.length, 1);
  assert.equal(recovery.supersededVersions[0].sha256, older);

  // With no digest supplied the comparison is reported as unchecked, never guessed.
  const unchecked = describeRecovery({ mirrorObjects, key: 'note.txt' });
  assert.equal(unchecked.currentVersionMirrored, 'not checked');
  assert.equal(unchecked.productionVersion, 'not checked');
  assert.deepEqual(unchecked.supersededVersions, []);

  // A key that production no longer holds at all: every version is recoverable.
  const deleted = describeRecovery({ mirrorObjects, key: 'note.txt', productionDigest: sha256Bytes('deleted-in-production') });
  assert.equal(deleted.currentVersionMirrored, false, 'nothing in the mirror is the current production version');
  assert.equal(deleted.mirrorVersions, 2, 'both versions remain recoverable');
  assert.equal(deleted.supersededVersions.length, 2);
});

test('mirror verification detects corrupted or missing mirror objects', async () => {
  const entryKey = mirrorKeyFor('a.txt', sha256Bytes('one'));
  const manifest = { entries: [{ key: 'a.txt', mirrorKey: entryKey, sha256: sha256Bytes('one'), bytes: 3 }] };
  assert.equal((await verifyMirror({ destination: clientFor(fakeR2({ objects: { [entryKey]: 'one' } })), manifest, log: () => {} })).ok, true);

  const corrupted = await verifyMirror({ destination: clientFor(fakeR2({ objects: { [entryKey]: 'tampered' } })), manifest, log: () => {} });
  assert.equal(corrupted.ok, false);
  assert.match(corrupted.problems[0], /hashes to/);

  const missing = await verifyMirror({ destination: clientFor(fakeR2()), manifest, log: () => {} });
  assert.equal(missing.ok, false);
  assert.match(missing.problems[0], /missing from the mirror/);
});
