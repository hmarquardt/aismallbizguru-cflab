import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  D1_MAX_STATEMENT_BYTES, DUMP_STATEMENT_BUDGET_BYTES, buildDumpSql, canonicalRowHash, insertRowStatements, splitValueExpressions, sqlLiteral,
} from '../../scripts/backup/lib.mjs';

const statementBytes = sql => Buffer.byteLength(sql, 'utf8');

// Reconstructs a value from the expressions splitValueExpressions emits: a quoted
// literal (with doubled quotes) or char(0). This is the inverse of what a restore
// does when it concatenates the chunks in order.
function expressionsToValue(expressions) {
  return expressions.map(expression => {
    const zeros = expression.match(/^char\((0(?:,0)*)\)$/);
    if (zeros) return '\u0000'.repeat(zeros[1].split(',').length);
    assert.match(expression, /^'.*'$/s, `unexpected expression ${expression.slice(0, 40)}`);
    return expression.slice(1, -1).replace(/''/g, "'");
  }).join('');
}

function rowStatements(row, table = 'pub_registry_snapshots', budget = DUMP_STATEMENT_BUDGET_BYTES) {
  const stats = { largeValues: [] };
  const statements = insertRowStatements(table, row, { budget, stats });
  return { statements, stats };
}

test('a value above the statement budget is written as several bounded statements', () => {
  const value = 'x'.repeat(150 * 1024);
  const { statements, stats } = rowStatements({ id: 'snap-1', raw_json: value });
  assert.ok(statements.length > 1, 'the row must not be a single statement');
  for (const statement of statements) {
    assert.ok(statementBytes(statement) <= DUMP_STATEMENT_BUDGET_BYTES, `statement is ${statementBytes(statement)} bytes`);
    assert.ok(statementBytes(statement) < D1_MAX_STATEMENT_BYTES);
  }
  assert.match(statements[0], /^INSERT INTO "pub_registry_snapshots" \("id","raw_json"\) VALUES\('snap-1','x/);
  assert.match(statements[1], /^UPDATE "pub_registry_snapshots" SET "raw_json" = "raw_json" \|\| 'x/);
  assert.match(statements[1], /WHERE rowid = last_insert_rowid\(\);$/);
  assert.equal(stats.largeValues.length, 1);
  assert.deepEqual(
    { table: stats.largeValues[0].table, column: stats.largeValues[0].column, bytes: stats.largeValues[0].bytes },
    { table: 'pub_registry_snapshots', column: 'raw_json', bytes: value.length },
  );
  assert.equal(stats.largeValues[0].statements, statements.length);
});

test('escaping expansion is accounted for, not just raw length', () => {
  // 40,000 quotes are 40,000 raw bytes but 80,000 once escaped, which is over the
  // 60 KB budget: the escaped literal, not the value, decides the split.
  const value = "'".repeat(40000);
  assert.equal(statementBytes(sqlLiteral(value)), 80002);
  assert.ok(statementBytes(sqlLiteral(value)) > DUMP_STATEMENT_BUDGET_BYTES);
  const { statements } = rowStatements({ id: 'x', note: value });
  assert.ok(statements.length > 1);
  for (const statement of statements) assert.ok(statementBytes(statement) <= DUMP_STATEMENT_BUDGET_BYTES);
  const expressions = splitValueExpressions(value, 1000);
  assert.equal(expressionsToValue(expressions), value);
  for (const expression of expressions) assert.ok(statementBytes(expression) <= 1000);
});


test('the split is lossless for large unicode, quotes, newlines, and NUL', () => {
  // A real NUL character, a real astral character, and real quotes — not their JSON
  // escape sequences, which are just ASCII.
  const value = `{"note":"it's \u{1F600} caf\u00e9","body":"line\ncode\u0000end","rows":"${'y'.repeat(120000)}"}`;
  assert.ok(Buffer.byteLength(value) > 120000);
  const budget = 4096;
  const expressions = splitValueExpressions(value, budget);
  for (const expression of expressions) assert.ok(statementBytes(expression) <= budget, `${expression.length} > ${budget}`);
  assert.equal(expressionsToValue(expressions), value, 'concatenating the chunks must reproduce the value exactly');
  assert.ok(expressions.includes('char(0)'), 'a NUL byte is carried as char(0)');
  // A surrogate pair is never cut in half.
  for (const expression of expressions) {
    if (expression === 'char(0)') continue;
    assert.doesNotMatch(expression, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  }
});

test('several large columns in one row are each split and all stay bounded', () => {
  const row = { id: 'snap-1', raw_json: 'a'.repeat(90000), record_json: 'b'.repeat(90000), purpose: 'small' };
  const { statements, stats } = rowStatements(row);
  assert.equal(stats.largeValues.length, 2, 'both large columns are reported');
  assert.deepEqual(stats.largeValues.map(entry => entry.column).sort(), ['raw_json', 'record_json']);
  for (const statement of statements) assert.ok(statementBytes(statement) <= DUMP_STATEMENT_BUDGET_BYTES);
  assert.match(statements[0], /VALUES\('snap-1','/, 'every column keeps a real value in the INSERT');
  assert.doesNotMatch(statements[0], /,''\)/, 'no large column is left empty for NOT NULL to reject');
  assert.ok(statements.some(statement => statement.includes('"raw_json" = "raw_json" ||')));
  assert.ok(statements.some(statement => statement.includes('"record_json" = "record_json" ||')));
});

test('a row inside the budget stays one statement, and numbers keep their type', () => {
  const { statements, stats } = rowStatements({ id: 'snap-1', size: 42, active: 1, note: null, raw_json: '{"a":1}' });
  assert.equal(statements.length, 1);
  assert.equal(statements[0], `INSERT INTO "pub_registry_snapshots" ("id","size","active","note","raw_json") VALUES('snap-1',42,1,NULL,'{"a":1}');`);
  assert.deepEqual(stats.largeValues, []);

  // A numeric column is never routed through the quoted-literal splitter, so it
  // cannot silently turn into text when another column forces the row to split.
  const { statements: split } = rowStatements({ id: 'snap-1', size: 42, raw_json: 'x'.repeat(200000) });
  assert.match(split[0], /VALUES\('snap-1',42,'x/);
});

test('a small budget override is still honoured exactly', () => {
  const { statements } = rowStatements({ id: 'x', raw_json: 'y'.repeat(10000) }, 't', 256);
  assert.ok(statements.length > 1);
  for (const statement of statements) assert.ok(statementBytes(statement) <= 256, `${statementBytes(statement)} > 256`);
});

test('a dump reports its statement ceiling and every split value', () => {
  const schema = [
    { type: 'table', name: 'pub_registry_snapshots', sql: 'CREATE TABLE pub_registry_snapshots (id TEXT PRIMARY KEY, raw_json TEXT NOT NULL)' },
    { type: 'table', name: 'pub_destinations', sql: 'CREATE TABLE pub_destinations (id TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL REFERENCES pub_registry_snapshots(id), record_json TEXT NOT NULL)' },
  ];
  const stats = { largeValues: [] };
  const sql = buildDumpSql({
    schema,
    rowsByTable: {
      pub_registry_snapshots: [{ id: 'snap-1', raw_json: 'r'.repeat(200000) }],
      pub_destinations: [{ id: 'd1', snapshot_id: 'snap-1', record_json: '{"a":1}' }],
    },
    stats,
  });
  assert.equal(stats.largeValues.length, 1);
  assert.ok(stats.maxStatementBytes <= DUMP_STATEMENT_BUDGET_BYTES, `ceiling ${stats.maxStatementBytes}`);
  assert.ok(sql.split('\n').filter(Boolean).every(statement => statementBytes(statement) <= D1_MAX_STATEMENT_BYTES));
  assert.equal(stats.budget, DUMP_STATEMENT_BUDGET_BYTES);
  // The parent rows still precede the child table, whatever the chunking did.
  const lastAppend = sql.lastIndexOf('"raw_json" = "raw_json" ||');
  assert.ok(sql.indexOf('CREATE TABLE pub_registry_snapshots') < lastAppend);
  assert.ok(lastAppend < sql.indexOf('CREATE TABLE pub_destinations'));
});

test('a trigger in the schema fails closed when a row must be split', () => {
  const schema = [
    { type: 'table', name: 'snapshots', sql: 'CREATE TABLE snapshots (id TEXT PRIMARY KEY, raw_json TEXT NOT NULL)' },
    { type: 'trigger', name: 'snapshots_ai', sql: 'CREATE TRIGGER snapshots_ai AFTER INSERT ON snapshots BEGIN INSERT INTO audit(id) VALUES (new.id); END' },
  ];
  assert.throws(
    () => buildDumpSql({ schema, rowsByTable: { snapshots: [{ id: 'a', raw_json: 'x'.repeat(200000) }] } }),
    /triggers \(snapshots_ai\) and a row needs more than one statement/,
  );
  // A schema with a trigger and no oversized row is unaffected.
  assert.doesNotThrow(() => buildDumpSql({ schema, rowsByTable: { snapshots: [{ id: 'a', raw_json: 'small' }] } }));
});


// ---------------------------------------------------------------------------
// The checks below restore the dump into a real local D1 (wrangler + workerd).
// That is the only way to prove the artifact is restore-compatible, and it is
// exactly what would have caught the 2026-12-09/10 production failures.
// ---------------------------------------------------------------------------

const repository = path.resolve(import.meta.dirname, '..', '..');
const wranglerBinary = path.join(repository, 'node_modules', '.bin', 'wrangler');
const e2eSkip = !process.env.CFLAB_SKIP_D1_E2E && process.platform !== 'win32'
  ? false
  : 'set CFLAB_SKIP_D1_E2E=1 (or run on Windows) to skip restoring into a real local D1';

function localD1(dir) {
  const configPath = path.join(dir, 'wrangler.json');
  writeFileSync(configPath, `${JSON.stringify({
    name: 'cflab-backup-test',
    d1_databases: [{ binding: 'DB', database_name: 'backup-test', database_id: '11111111-1111-1111-1111-111111111111' }],
  }, null, 2)}\n`);
  const state = path.join(dir, 'state');
  const run = args => spawnSync(wranglerBinary, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const describe = result => `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return {
    restore(sqlPath) {
      const result = run(['d1', 'execute', 'DB', '--local', '--persist-to', state, '--config', configPath, '--file', sqlPath, '-y']);
      if (result.status !== 0) throw new Error(`local D1 restore failed (exit ${result.status}):\n${describe(result)}`);
      return result;
    },
    query(sql) {
      const result = run(['d1', 'execute', 'DB', '--local', '--persist-to', state, '--config', configPath, '--json', '--command', sql]);
      if (result.status !== 0) throw new Error(`local D1 query failed (exit ${result.status}):\n${describe(result)}`);
      return JSON.parse(result.stdout).map(entry => entry.results);
    },
  };
}

test('a dump with oversized values restores into a real local D1 and reproduces every row hash', { skip: e2eSkip, timeout: 180000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cflab-d1-e2e-'));
  try {
    // 2,000 destinations of real registry shape: ~150 KB of JSON in one row.
    const registry = JSON.stringify({ destinations: Array.from({ length: 2000 }, (_, index) => ({ id: `d${index}`, note: "it's \u{1F600} caf\u00e9" })) });
    const evidence = '{"ok":true}\n'.repeat(9000);
    const nulEvidence = `${"it's \u{1F680}\u0000".repeat(20000)}`;
    const schema = [
      { type: 'table', name: 'pub_registry_snapshots', sql: 'CREATE TABLE pub_registry_snapshots (id TEXT PRIMARY KEY, raw_json TEXT NOT NULL, secondary TEXT NOT NULL)' },
      { type: 'table', name: 'pub_observations', sql: 'CREATE TABLE pub_observations (id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id TEXT NOT NULL REFERENCES pub_registry_snapshots(id), raw_evidence_json TEXT NOT NULL)' },
      { type: 'index', name: 'pub_observations_by_snapshot', sql: 'CREATE INDEX pub_observations_by_snapshot ON pub_observations(snapshot_id)' },
    ];
    const rowsByTable = {
      pub_registry_snapshots: [
        // Two oversized columns in one row, one of them with a NUL and astral characters.
        { id: 'snap-large', raw_json: registry, secondary: evidence },
        { id: 'snap-small', raw_json: '{"destinations":[]}', secondary: '{}' },
      ],
      pub_observations: [
        { id: 1, snapshot_id: 'snap-large', raw_evidence_json: nulEvidence },
        { id: 2, snapshot_id: 'snap-large', raw_evidence_json: '{"status":"healthy"}' },
      ],
    };
    const stats = { largeValues: [] };
    const sql = buildDumpSql({ schema, rowsByTable, stats });
    assert.ok(stats.largeValues.length >= 2, 'the fixture really does exceed the statement budget');
    for (const statement of sql.split('\n').filter(Boolean)) {
      assert.ok(statementBytes(statement) <= DUMP_STATEMENT_BUDGET_BYTES, `a statement is ${statementBytes(statement)} bytes`);
    }
    const sqlPath = path.join(dir, 'backup.sql');
    writeFileSync(sqlPath, sql);

    const d1 = localD1(dir);
    d1.restore(sqlPath);

    // One batched request keeps the test to two wrangler invocations.
    const [snapshots, observations, quick, foreignKeys, lengths, nulLengths] = d1.query([
      'SELECT * FROM "pub_registry_snapshots"',
      'SELECT * FROM "pub_observations"',
      'PRAGMA quick_check',
      'PRAGMA foreign_key_check',
      'SELECT id, length(raw_json) AS n, length(secondary) AS m FROM "pub_registry_snapshots"',
      'SELECT id, length(raw_evidence_json) AS chars, length(CAST(raw_evidence_json AS BLOB)) AS bytes FROM "pub_observations"',
    ].join('; '));

    for (const [table, rows, restored] of [['pub_registry_snapshots', rowsByTable.pub_registry_snapshots, snapshots], ['pub_observations', rowsByTable.pub_observations, observations]]) {
      assert.equal(restored.length, rows.length, `${table} row count`);
      assert.equal(canonicalRowHash(restored), canonicalRowHash(rows), `${table} rows must restore exactly`);
    }
    assert.equal(quick[0].quick_check, 'ok');
    assert.deepEqual(foreignKeys, []);
    // The split rows kept their NOT NULL text and their exact lengths. SQLite's
    // length() counts characters, so compare against code points; a value holding a
    // NUL is measured as a BLOB because length() stops at the first NUL.
    const large = lengths.find(row => row.id === 'snap-large');
    assert.equal(large.n, [...registry].length);
    assert.equal(large.m, evidence.length);
    assert.equal(nulLengths.find(row => row.id === 1).bytes, Buffer.byteLength(nulEvidence, 'utf8'));
    assert.ok(nulLengths.find(row => row.id === 1).chars < nulEvidence.length, 'the NUL is really stored as a NUL, not as text');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
