# Consecutive production D1 backup failures — December 9–10, 2026

Status: **fix implemented and validated locally; the production backups are not yet
re-established.** No scheduled run has produced a stored, verified backup for any of
the three databases since 2026-12-08T03:40Z. Closing this incident needs a gated
release of this change, one fresh green backup run, and a freshness report below 30
hours for `cflab`, `cflab-analytics`, and `cflab-bitcoin-signals` (see
[What is still outstanding](#what-is-still-outstanding)).

## Evidence and root cause

Failed scheduled runs on `main` at `5e66361`:

* [48223230412](https://github.com/hmarquardt/aismallbizguru-cflab/actions/runs/48223230412) — 2026-12-09T03:45Z
* [48466777891](https://github.com/hmarquardt/aismallbizguru-cflab/actions/runs/48466777891) — 2026-12-10T03:45Z

Both runs:

1. exported all three databases successfully — `cflab` 19,728,326 bytes / 39 tables /
   4,891 rows, `cflab-analytics` 4,073,699 bytes / 23 tables / 11,114 rows,
   `cflab-bitcoin-signals` 9,804,558 bytes / 13 tables / 18,826 rows;
2. mirrored the production file bucket successfully (`copied 1 object(s)`,
   25 of 2000 objects verified);
3. **failed in the isolated local restore of `cflab`** with
   `statement too long: SQLITE_TOOBIG` (wrangler 4.135.0, local D1, database
   `00000000-0000-0000-0000-000000000000`, state
   `backups/restore/restore-cflab-20261210T034542Z/v3/d1`);
4. therefore never uploaded anything and never ran the freshness check. The restore
   loop used `set -euo pipefail` and manifest glob order puts `cflab` first, so
   Analytics and Signals were not even attempted and the failure said nothing about
   their state.

**Root cause.** The logical dump wrote every row as one `INSERT … VALUES(<literals>)`
statement. D1 rejects any single statement longer than 100,000 bytes, and the local D1
runtime that `restore-verify.mjs` uses enforces exactly the same limit (measured: a
99,999-byte statement restores, a 100,000-byte statement fails). One row in `cflab`
now serialises past that, so its `INSERT` could not be imported.

**What introduced the oversized row.** Publishing Console shipped in `f6d2b2a` /
`c771f7b` (deployed 2026-12-08T01:28Z) with migration `0016_publishing.sql`, whose
`pub_registry_snapshots.raw_json TEXT NOT NULL` stores the whole reviewed registry
document verbatim, and whose ingestion route accepts a **256 KiB** JSON body
(`13ef560`, deployed 2026-12-08T14:42Z; the repository's own tests build synthetic
47-destination registries above 100 KiB). The 2026-12-08T03:40Z backup still
succeeded, so the first snapshot was ingested after that run; the 2026-12-09 export
grew by 939,158 bytes and 204 rows (one snapshot plus its destinations and
observations) and the restore failed.

The offending statement is an `INSERT INTO "pub_registry_snapshots"` row whose
`raw_json` literal exceeds the statement limit. Table and column are identified from
the schema and the export delta; **the exact byte length of that value cannot be
quoted from here**, because reading the production export needs the backup
credentials, which this environment does not hold. The tooling now reports it
directly: the manifest records `large_values: [{table, column, bytes, literal_bytes,
statements}]` and the export log prints a `NOTE` line, without ever logging the value.


## Remediation

`scripts/backup/lib.mjs` bounds every statement in the dump:

* `DUMP_STATEMENT_BUDGET_BYTES = 60000` against `D1_MAX_STATEMENT_BYTES = 100000`,
  so identifiers and quoting overhead have 40% headroom;
* a row that fits is still a single `INSERT` (the ordinary case, unchanged);
* a row that does not is one short `INSERT` that carries a real value for **every**
  column — so `NOT NULL` and `CHECK` constraints see one — followed by
  `UPDATE "t" SET "col" = "col" || '<chunk>' WHERE rowid = last_insert_rowid();`
  statements that append the remainder of each large value;
* the split is by code point (never inside a surrogate pair), is measured on the
  **escaped** length (a quote doubles), carries NUL bytes as `char(...)`, keeps at
  most 32 concatenation terms per statement (D1's expression depth is 100) and at
  most 100 `char(...)` arguments;
* numbers and booleans keep their unquoted literal, so a numeric column can never
  silently become text;
* the artifact stays a single self-contained `.sql` file, so the SHA-256, the
  append-only R2 keys, and the download/verify path are unchanged.

Preserved deliberately: single-request snapshot reads, D1 Read-only production
credentials, parents-before-children ordering, schema and row hashes, row counts,
`quick_check` and `foreign_key_check`, append-only retention, and the refusal to
restore into a production database. Nothing is truncated, and no verification was
weakened: the row hash that already covers every column is what proves the appended
value came back exactly.

Two cases fail closed instead of guessing, and are documented in
[BACKUP-RESTORE.md](BACKUP-RESTORE.md#64-limitations-honest-list): a value over the
budget in a `CHECK`-constrained column (the intermediate append states violate the
constraint; nothing in the current schema is affected, and the failure is loud), and a
row that needs chunking in a schema that also has a trigger (a trigger that inserts
would move `last_insert_rowid()`, so the export refuses with the trigger named).

### Independent databases, failing aggregate

`d1-export.mjs` now continues after a per-database failure and exits non-zero at the
end. `backup.yml` runs each stage with `continue-on-error` + `if: always()`, restores
each database independently, uploads with `--verified-only` (a database whose restore
report is not `ok: true` is skipped, logged, and still fails the run), always runs the

## Regression coverage

New `test/backup/large-values.test.mjs` (9 tests) plus additions to
`test/backup/d1-backup.test.mjs` and `test/backup/r2.test.mjs` (4 tests):

| Requirement | Test |
| --- | --- |
| a value above 100 KB | `a value above the statement budget is written as several bounded statements` |
| large JSON and Unicode values | `the split is lossless for large unicode, quotes, newlines, and NUL` |
| SQL escaping expansion | `escaping expansion is accounted for, not just raw length` (40,000 quotes ⇒ 80,002 encoded bytes) |
| several large columns in one row | `several large columns in one row are each split and all stay bounded` |
| exact restored row hashes | `a dump with oversized values restores into a real local D1 and reproduces every row hash` — restores the dump into real workerd D1 and compares `canonicalRowHash` per table, `PRAGMA quick_check`, `PRAGMA foreign_key_check`, and the stored lengths |
| partial database backup failure | `one database failing to export does not stop the others, and still fails the run`; `an export whose restore failed is never uploaded, and its database stays stale` |
| freshness after a failed restore | the same test asserts `assessFreshness` still reports the failed database as `missing` and the uploaded one as `fresh` |

Headroom recorded by these tests and by the export log: statement ceiling 60,000 of
100,000 bytes; per-database dump size against D1's 50 MB query-result limit —
`cflab` 19.7 MB (39%), `cflab-analytics` 4.1 MB (8%), `cflab-bitcoin-signals` 9.8 MB
(20%); the export keeps the whole dump in memory (19.7 MB) and raises wrangler's
`maxBuffer` to 256 MB.

## Backup window

| Step | Time (UTC) |
| --- | --- |
| last successful run 47980583818; all three verified and uploaded (`d1/cflab/2026-12-08/cflab-20261208T034013Z.sql`, `…/cflab-analytics-20261208T034013Z.sql`, `…/cflab-bitcoin-signals-20261208T034013Z.sql`) | 2026-12-08T03:40:13Z |
| publishing snapshot ingested into `cflab` (after this run, before the next) | after 2026-12-08T03:40Z |
| run 48223230412 fails in restore | 2026-12-09T03:45Z |
| run 48466777891 fails in restore | 2026-12-10T03:45Z |

The newest **verified** recovery point for all three databases is therefore the
2026-12-08T03:40Z backup. Time Travel (30 days) covered the same period in-database,
so this was a *backup-copy* window rather than a data-loss window. The newest stored
backup for `cflab` has been older than the 30-hour freshness limit since
2026-12-09T13:40Z.


## What is still outstanding

1. **Release the change through the gated pipeline.** Leave
   `CLOUDFLARE_DEPLOY_ENABLED` exactly as found; do not flip it to force this out.
   Push to `main` → `validate` → `deploy` → `verify`, then run
   `node scripts/verify-production.mjs --service all --revision <sha>` and
   `node scripts/verify-drift.mjs`.
2. **Run a fresh backup** — `production backups` (`workflow_dispatch` on `main`, or the
   next scheduled run) — and confirm all four stages are green: the export `NOTE` line
   for the oversized value, `quick_check=ok` with 0 foreign-key violations in all three
   restore reports, three uploaded artifacts, and a freshness report below 30 hours for
   all three databases. Record the new stamps here.
3. **Run the gated remote restore drill** (`restore drill`, `mode=prepare` first, then
   `mode=execute` with `confirm=RESTORE-DRILL`) to prove that the chunked appends also
   restore through the real D1 import path, not only through local D1. That is the one
   property local evidence cannot demonstrate, and it needs `CFLAB_RESTORE_D1_TOKEN`
   plus operator approval because it creates temporary databases.
4. **Optional follow-up:** `raw_json` keeps a full copy of another repository's
   document inside the primary database. An ingestion-side size policy would stop a
   single row from growing unbounded; that is an application decision, not part of
   this fix.

## Remaining risks

* A remote import that does not keep `last_insert_rowid()` across the statements of one
  file would make the appends target nothing; the restore then fails its row-hash
  comparison (fail closed, no silent corruption). Item 3 above is the check.
* A value over 100 KB in a `CHECK`-constrained column cannot be dumped literally.
* A dump larger than 50 MB in one query result cannot be read as one snapshot.
* A schema with triggers plus a row that needs chunking is refused at export time.
* Nothing here changes the fact that both backup copies live in the same Cloudflare
  account (see [BACKUP-RESTORE.md](BACKUP-RESTORE.md#64-limitations-honest-list)).

freshness report, and ends with a gate step that fails the run unless every stage
succeeded.
