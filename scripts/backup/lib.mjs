// Shared helpers for the CFLab backup and restore tooling.
//
// Everything here is deliberately small and dependency-free: keys, hashing,
// manifest building, and the structural checks that let a backup be *verified*
// rather than assumed. Nothing in this module deletes anything, and nothing
// writes to a production database.

import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const MANIFEST_SCHEMA_VERSION = 1;

// A compact, sortable, filename-safe UTC stamp: 20261016T031500Z.
export function compactStamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function dayStamp(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    createReadStream(path).on('data', chunk => hash.update(chunk)).on('end', resolve).on('error', reject);
  });
  return hash.digest('hex');
}

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Immutable-style, date-stamped keys. The stamp is part of the key, so a second
// run can never address the same key as an earlier one, and the day prefix makes
// lifecycle rules and prefix-scoped bucket locks straightforward.
export function backupKeys({ database, stamp = compactStamp() }) {
  const day = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
  const prefix = `d1/${database}/${day}/${database}-${stamp}`;
  return {
    prefix,
    sql: `${prefix}.sql`,
    checksum: `${prefix}.sql.sha256`,
    manifest: `${prefix}.manifest.json`,
  };
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJsonFile(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

// A canonical, order-independent hash of a table's rows. Both the source query
// and the restored database are hashed the same way, so a mismatch means the
// backup did not reproduce the data, not merely that ordering differed.
export function canonicalRowHash(rows) {
  const canonical = rows
    .map(row => JSON.stringify(Object.keys(row).sort().reduce((sorted, key) => {
      sorted[key] = row[key];
      return sorted;
    }, {})))
    .sort();
  return sha256Text(canonical.join('\n'));
}

// SQL literal for a JSON-decoded D1 value. Strings are single-quoted with doubled
// quotes; numbers, booleans, and NULL map directly. Anything else is encoded as
// JSON text, which SQLite stores as a valid JSON string value.
export function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : `'${String(value)}'`;
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

// D1 rejects any single statement longer than 100,000 bytes with
// `statement too long: SQLITE_TOOBIG`; that is its documented SQL statement limit
// (https://developers.cloudflare.com/d1/platform/limits/). The local D1 runtime
// that restore-verify.mjs restores into enforces exactly the same number: a
// 99,999-byte statement restores and a 100,000-byte one fails (measured
// 2026-12-10 against wrangler 4.135.0). A dump therefore keeps every statement
// comfortably below the hard limit, so identifier and quoting overhead, a wider
// table, or a future rounding change cannot push one over it.
export const D1_MAX_STATEMENT_BYTES = 100000;
export const DUMP_STATEMENT_BUDGET_BYTES = 60000;
// D1's SQLite build rejects a single expression nested more than 100 deep
// ("Expression tree is too large (maximum depth 100)"), so a chunk-append
// statement concatenates only a bounded number of terms. Consecutive NUL bytes are
// also merged into one char(...) call, which keeps a run of them to one term.
export const DUMP_MAX_CONCAT_TERMS = 32;
export const DUMP_MAX_CHAR_ARGS = 100;

// Splits one value into SQL expressions whose literal form each fits inside
// `maxBytes`. Three properties are load-bearing:
//   * the split is by code point, so a surrogate pair is never cut in half;
//   * the budget is measured on the *escaped* length, because a single quote
//     doubles when it is escaped (a value that is mostly quotes therefore yields
//     more, shorter chunks than the same byte count of plain ASCII);
//   * a NUL byte becomes char(0), because it cannot be carried inside a SQL string
//     literal.
// The result is lossless: concatenating the expressions in order reproduces the
// value exactly.
export function splitValueExpressions(value, maxBytes = DUMP_STATEMENT_BUDGET_BYTES) {
  if (!Number.isFinite(maxBytes) || maxBytes < 4) throw new Error(`a literal needs at least 4 bytes of budget, received ${maxBytes}`);
  const expressions = [];
  let chunk = '';
  let encoded = 2; // the surrounding quotes
  let zeros = 0;
  const flushZeros = () => {
    if (!zeros) return;
    expressions.push(`char(${Array(zeros).fill('0').join(',')})`);
    zeros = 0;
  };
  const flush = () => {
    flushZeros();
    if (!chunk) return;
    expressions.push(`'${chunk.replace(/'/g, "''")}'`);
    chunk = '';
    encoded = 2;
  };
  for (const character of String(value)) {
    if (character === '\u0000') {
      if (zeros === 0 && chunk) {
        expressions.push(`'${chunk.replace(/'/g, "''")}'`);
        chunk = '';
        encoded = 2;
      }
      zeros += 1;
      if (zeros === DUMP_MAX_CHAR_ARGS) flushZeros();
      continue;
    }
    flushZeros();
    const cost = character === "'" ? 2 : Buffer.byteLength(character, 'utf8');
    if (encoded + cost > maxBytes) flush();
    chunk += character;
    encoded += cost;
  }
  flush();
  return expressions.length ? expressions : ["''"];
}

// The text a quoted literal would carry. Numbers and booleans keep their own
// (unquoted) literal and are never chunked, so they are not represented here.
function quotedText(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// The statement that appends one chunk to the row just inserted. `rowid =
// last_insert_rowid()` addresses exactly that row on the same session.
function appendSql(table, column) {
  return { head: `UPDATE "${table}" SET "${column}" = "${column}" || `, tail: ' WHERE rowid = last_insert_rowid();' };
}

// Distributes `extra` bytes over the chunked columns: proportionally first, then
// whatever is left to the largest ones. Every column keeps at least its empty
// literal ("''"), and never more than its own encoded size.
function distributeChunkBytes(extra, indices, sizes, granted) {
  let remaining = extra;
  const total = indices.reduce((sum, index) => sum + sizes[index], 0) || 1;
  for (const index of indices) {
    const share = Math.floor(extra * (sizes[index] / total));
    const give = Math.min(sizes[index] - 2 - granted.get(index), share);
    granted.set(index, granted.get(index) + give);
    remaining -= give;
  }
  for (const index of [...indices].sort((a, b) => sizes[b] - sizes[a])) {
    if (remaining <= 0) break;
    const give = Math.min(sizes[index] - 2 - granted.get(index), remaining);
    granted.set(index, granted.get(index) + give);
    remaining -= give;
  }
  return remaining;
}


// Every statement needed to restore one row. A row that fits inside the budget is
// a single INSERT (the ordinary case). A row that does not is written as a short
// INSERT carrying a real value for every column — so NOT NULL and CHECK
// constraints see one — followed by `UPDATE ... = ... || '<chunk>'` statements
// that append the rest of each large value.
//
// Only values that serialise to a quoted literal are chunked, so a number keeps its
// integer literal instead of silently becoming text. `stats.largeValues` records
// what was split (table, column, and sizes only — never the value itself).
export function insertRowStatements(table, row, { budget = DUMP_STATEMENT_BUDGET_BYTES, stats } = {}) {
  const columns = Object.keys(row);
  const literals = columns.map(column => sqlLiteral(row[column]));
  const head = `INSERT INTO "${table}" (${columns.map(column => `"${column}"`).join(',')}) VALUES(`;
  const overhead = Buffer.byteLength(head) + 2; // the closing `);`
  const separators = Math.max(0, columns.length - 1);
  const sizes = literals.map(literal => Buffer.byteLength(literal));
  const total = overhead + separators + sizes.reduce((sum, size) => sum + size, 0);
  if (total <= budget) return [`${head}${literals.join(',')});`];

  // Move the largest quoted literals out of the INSERT until it fits, then give
  // them the bytes that are left over as their first chunk.
  const splittable = columns
    .map((column, index) => (literals[index].startsWith("'") ? index : -1))
    .filter(index => index >= 0)
    .sort((a, b) => sizes[b] - sizes[a]);
  let fixed = total;
  const chunked = [];
  const granted = new Map();
  for (const index of splittable) {
    if (fixed <= budget) break;
    fixed -= sizes[index] - 2;
    chunked.push(index);
    granted.set(index, 0);
  }
  if (fixed > budget) {
    throw new Error(`cannot serialise a row of "${table}" inside the ${budget}-byte statement budget: ${columns.length} columns, ${total} encoded bytes, and none is a chunkable text value`);
  }
  distributeChunkBytes(budget - fixed, chunked, sizes, granted);

  const values = [...literals];
  const appends = [];
  for (const index of chunked) {
    const appendsBefore = appends.length;
    const { head: appendHead, tail: appendTail } = appendSql(table, columns[index]);
    const ceiling = budget - Buffer.byteLength(appendHead) - Buffer.byteLength(appendTail);
    const allowance = Math.min(2 + granted.get(index), ceiling);
    const expressions = splitValueExpressions(quotedText(row[columns[index]]), allowance);
    values[index] = expressions[0];
    // Consecutive chunks share one statement as long as they fit, so a value with
    // many NUL bytes cannot turn into one statement per byte.
    let pending = [];
    let pendingBytes = 0;
    const flushPending = () => {
      if (!pending.length) return;
      appends.push(`${appendHead}${pending.join(' || ')}${appendTail}`);
      pending = [];
      pendingBytes = 0;
    };
    for (const expression of expressions.slice(1)) {
      const cost = Buffer.byteLength(expression) + (pending.length ? 4 : 0); // ' || '
      // Both limits matter: bytes keep the statement under D1's statement limit,
      // and terms keep the expression tree under its depth limit.
      if (pending.length && (pendingBytes + cost > ceiling || pending.length >= DUMP_MAX_CONCAT_TERMS)) flushPending();
      pending.push(expression);
      pendingBytes += cost;
    }
    flushPending();
    if (stats) {
      stats.largeValues.push({
        table,
        column: columns[index],
        bytes: Buffer.byteLength(quotedText(row[columns[index]]), 'utf8'),
        literal_bytes: sizes[index],
        statements: 1 + (appends.length - appendsBefore),
      });
    }
  }
  return [`${head}${values.join(',')});`, ...appends];
}

export function insertStatements(table, rows, { budget, stats } = {}) {
  return rows.flatMap(row => insertRowStatements(table, row, { budget, stats }));
}


// auto-commit, so `PRAGMA defer_foreign_keys` cannot rescue an insert that runs
// before the row it references. Reading the live schema and ordering by the
// REFERENCES clauses is what makes a dump importable anywhere, not just locally.
export function orderTablesByDependencies(schema) {
  const tables = schema.filter(item => item.type === 'table').map(item => item.name);
  const known = new Set(tables);
  const parents = new Map(tables.map(table => [table, new Set()]));
  for (const item of schema) {
    if (item.type !== 'table') continue;
    for (const match of String(item.sql).matchAll(/REFERENCES\s+["`]?([A-Za-z0-9_]+)["`]?/gi)) {
      // Self-references do not constrain insert order.
      if (known.has(match[1]) && match[1] !== item.name) parents.get(item.name).add(match[1]);
    }
  }
  const ordered = [];
  const placed = new Set();
  let progress = true;
  while (progress) {
    progress = false;
    for (const table of [...tables].sort()) {
      if (placed.has(table)) continue;
      if ([...parents.get(table)].every(parent => placed.has(parent))) {
        ordered.push(table);
        placed.add(table);
        progress = true;
      }
    }
  }
  // A reference cycle (or an unexpected reference) must not lose data: append the
  // rest in a stable order and let the import's own constraints decide.
  const remaining = tables.filter(table => !placed.has(table)).sort();
  return { ordered: [...ordered, ...remaining], cycles: remaining };
}

// Builds a D1-import-compatible dump. Layout, and why:
//   * `PRAGMA defer_foreign_keys` first, so an importer that honours it is safe;
//   * per table, create it and insert its rows immediately (parents before
//     children), which is what makes the file portable to auto-commit importers
//     such as D1's own import endpoint and the sqlite3 shell;
//   * indexes, triggers, and views after the data;
//   * internal bookkeeping rows (sqlite_sequence) last, so AUTOINCREMENT counters
//     survive a restore.
//
// Every statement is kept inside `budget` bytes, so no statement can exceed D1's
// 100 KB statement limit (see insertRowStatements). When a row had to be split,
// `stats` reports it and the caller records it in the manifest. A row that spans
// several statements relies on `last_insert_rowid()` staying pointed at that row,
// which a trigger that inserts elsewhere would break; that case fails closed here
// rather than producing a dump that restores to the wrong row.
export function buildDumpSql({ schema, rowsByTable, internalRowsByTable = {}, budget = DUMP_STATEMENT_BUDGET_BYTES, stats }) {
  // `large_values` and the statement ceiling are only meaningful for the whole
  // dump, so the collector is created when the caller did not supply one.
  const records = stats ?? { largeValues: [] };
  const { ordered } = orderTablesByDependencies(schema);
  const byName = new Map(schema.filter(item => item.type === 'table').map(item => [item.name, item]));
  const lines = ['PRAGMA defer_foreign_keys=TRUE;'];
  for (const table of ordered) {
    const definition = byName.get(table);
    if (!definition) continue;
    lines.push(`${String(definition.sql).trim().replace(/;$/, '')};`);
    lines.push(...insertStatements(table, rowsByTable[table] ?? [], { budget, stats: records }));
  }
  const others = schema
    .filter(item => item.type !== 'table')
    .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : 1));
  for (const item of others) lines.push(`${String(item.sql).trim().replace(/;$/, '')};`);
  for (const [table, rows] of Object.entries(internalRowsByTable)) lines.push(...insertStatements(table, rows, { budget, stats: records }));
  const triggers = schema.filter(item => item.type === 'trigger').map(item => item.name);
  if (records.largeValues.length && triggers.length) {
    throw new Error(`the schema has triggers (${triggers.join(', ')}) and a row needs more than one statement to restore; a trigger that inserts a row would move last_insert_rowid() away from the row being restored`);
  }
  const maxStatementBytes = lines.reduce((max, line) => Math.max(max, Buffer.byteLength(line, 'utf8')), 0);
  if (maxStatementBytes > D1_MAX_STATEMENT_BYTES) {
    throw new Error(`a dump statement is ${maxStatementBytes} bytes, which exceeds D1's ${D1_MAX_STATEMENT_BYTES}-byte statement limit`);
  }
  records.budget = budget;
  records.maxStatementBytes = maxStatementBytes;
  records.statements = lines.length;
  return `${lines.join('\n')}\n`;
}


// `wrangler d1 execute --json` prints a single-element array of result objects.
export function wranglerRows(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`wrangler did not return JSON: ${error.message}`);
  }
  const results = Array.isArray(parsed) ? parsed[0]?.results : undefined;
  if (!Array.isArray(results)) throw new Error('wrangler JSON did not contain a results array');
  return results;
}

// A batched `--command` (statements separated by ';') returns one entry per
// statement, in order, which is how the introspection stays to two round trips.
export function wranglerResultSets(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`wrangler did not return JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error('wrangler JSON was not an array of result sets');
  return parsed.map((entry, index) => {
    if (!Array.isArray(entry?.results)) throw new Error(`wrangler result set ${index} had no results array`);
    return entry.results;
  });
}

// Structural inspection of a `wrangler d1 export` SQL file. The export writes one
// `CREATE TABLE` per table and one `INSERT INTO` per row, and it mixes quoted and
// unquoted identifiers (system tables are quoted, user tables are not), so both
// forms are accepted here.
export function inspectExportSql(sql) {
  const tables = new Set();
  const insertCounts = new Map();
  for (const match of sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?["`]?([A-Za-z0-9_]+)["`]?/gm)) tables.add(match[1]);
  for (const match of sql.matchAll(/^INSERT INTO ["`]?([A-Za-z0-9_]+)["`]?/gm)) insertCounts.set(match[1], (insertCounts.get(match[1]) ?? 0) + 1);
  return {
    tables: [...tables].sort(),
    insertCounts,
    firstLine: sql.split('\n', 1)[0]?.trim() ?? '',
    hasTransaction: /^\s*(BEGIN TRANSACTION|COMMIT)/m.test(sql),
    looksLikeError: /^\s*[[{]\s*"?(error|errors)"?/i.test(sql) || /^\s*<(!DOCTYPE|html)/i.test(sql),
  };
}

// Fails closed on anything that suggests a partial, truncated, or empty export.
export function verifyExport({ sql, expectedTables, liveCounts = {}, minimumBytes = 1024 }) {
  const problems = [];
  const inspection = inspectExportSql(sql);
  const bytes = Buffer.byteLength(sql, 'utf8');
  if (bytes < minimumBytes) problems.push(`export is only ${bytes} bytes, below the ${minimumBytes}-byte floor`);
  if (inspection.looksLikeError) problems.push('export does not look like SQL (an error document was written instead)');
  if (!/^(PRAGMA|CREATE TABLE|--)/.test(inspection.firstLine)) problems.push(`export does not start with SQL: "${inspection.firstLine.slice(0, 60)}"`);
  if (inspection.hasTransaction) problems.push('export contains BEGIN TRANSACTION/COMMIT, which D1 import rejects');
  if (!inspection.tables.length) problems.push('export contains no CREATE TABLE statements');

  const expected = [...expectedTables].sort();
  const missing = expected.filter(table => !inspection.tables.includes(table));
  const unexpected = inspection.tables.filter(table => !expected.includes(table));
  if (missing.length) problems.push(`export is missing tables: ${missing.join(', ')}`);
  if (unexpected.length) problems.push(`export contains tables the live database does not have: ${unexpected.join(', ')}`);

  // A table that holds rows live must carry rows in the export, otherwise the
  // export is partial even though it looks structurally complete.
  for (const [table, count] of Object.entries(liveCounts)) {
    if (count > 0 && !(inspection.insertCounts.get(table) > 0)) {
      problems.push(`export has no rows for "${table}" although the live database has ${count}`);
    }
  }
  if (!inspection.insertCounts.get('d1_migrations')) problems.push('export has no d1_migrations rows, so the migration ledger is missing');

  // Rows for a table the live database does not have are suspicious, except for
  // SQLite's own bookkeeping table, which is not part of the schema query.
  const internal = new Set(['sqlite_sequence']);
  const unexpectedInsertTargets = [...inspection.insertCounts.keys()].filter(table => !expected.includes(table) && !internal.has(table));
  if (unexpectedInsertTargets.length) problems.push(`export contains rows for unknown tables: ${unexpectedInsertTargets.join(', ')}`);

  const rowCounts = {};
  const internalRowCounts = {};
  for (const [table, count] of inspection.insertCounts) {
    if (expected.includes(table)) rowCounts[table] = count;
    else internalRowCounts[table] = count;
  }
  return { ok: problems.length === 0, problems, bytes, tables: inspection.tables, insertCounts: rowCounts, internalRowCounts };
}

export function buildManifest({ database, databaseId, capturedAt, stamp, format, file, bytes, sha256, tables, rowCounts, tool, toolVersion, gitRevision, source }) {
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    kind: 'd1-export',
    database,
    database_id: databaseId,
    captured_at: capturedAt,
    stamp,
    format,
    file,
    bytes,
    sha256,
    tables,
    row_counts: rowCounts,
    source,
    tool,
    tool_version: toolVersion,
    git_revision: gitRevision,
  };
}

export function validateManifest(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest is not an object'];
  if (manifest.schema_version !== MANIFEST_SCHEMA_VERSION) problems.push(`unexpected manifest schema_version: ${manifest.schema_version}`);
  for (const field of ['kind', 'database', 'captured_at', 'format', 'file', 'bytes', 'sha256', 'tables']) {
    if (manifest[field] === undefined || manifest[field] === null || manifest[field] === '') problems.push(`manifest is missing ${field}`);
  }
  if (typeof manifest.sha256 === 'string' && !/^[0-9a-f]{64}$/.test(manifest.sha256)) problems.push('manifest sha256 is not a SHA-256 hex digest');
  if (typeof manifest.bytes === 'number' && manifest.bytes <= 0) problems.push('manifest records a non-positive size');
  if (manifest.captured_at && Number.isNaN(Date.parse(manifest.captured_at))) problems.push('manifest captured_at is not a timestamp');
  return problems;
}

// Compares a manifest with the artifact on disk: the file must exist, be the
// recorded size, and hash to the recorded digest.
export async function verifyArtifactAgainstManifest(manifest, path) {
  const problems = [];
  let bytes;
  try {
    bytes = readFileSync(path).length;
  } catch (error) {
    return [`artifact ${path} is unreadable: ${error.message}`];
  }
  if (manifest.bytes !== bytes) problems.push(`artifact is ${bytes} bytes but the manifest records ${manifest.bytes}`);
  const digest = await sha256File(path);
  if (digest !== manifest.sha256) problems.push(`artifact sha256 ${digest} does not match the manifest ${manifest.sha256}`);
  return problems;
}
