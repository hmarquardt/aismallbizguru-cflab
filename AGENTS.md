# CFLab agent guide

Read this first. It is the entry point for any coding agent working in this
repository, including a fresh session with no prior context. The release rules
below are engineering policy, not suggestions. The full runbook is
[CI-CD.md](docs/CI-CD.md); the resource history and the one-time creation
commands are in [DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Release policy: GitHub is authoritative

* **GitHub `main` is authoritative for production.** Whatever is merged on `main`
  is the intended production state. A developer machine, a local working tree, or
  an agent session is never a release source.
* **Never deploy uncommitted work.** A release must correspond to a commit that
  exists on `main`. If production is running something that is not committed,
  that is drift to be reconciled (commit it, or roll production back) — not a
  state to build on.
* **Production releases go through GitHub Actions** (`.github/workflows/ci.yml`):
  push to `main` → validate → deploy → verify. Both Workers (`cflab` and
  `cflab-analytics`) are released together by that pipeline.
* **All changes must pass CI** before they are released: `npm run check`,
  `npm run db:migrate`, `npm run db:migrate:analytics`, `npm run db:migrate:signals`, `npm run build`, and
  `npm run build:analytics`. The `validate` job must be green.
* **Every release is associated with a Git commit.** The pipeline passes the
  commit SHA as `DEPLOY_REVISION` and verifies it through `GET /api/version` on
  both origins. "The deploy succeeded" is not evidence that the intended release
  is live; the revision check is.
* **Direct Wrangler production deployment is reserved for documented
  emergencies** (GitHub outage, pipeline blocked). It requires a clean checkout
  whose `HEAD` equals `origin/main`, and it must use the same flags as the
  pipeline (`--no-x-provision`, `--tag`, `--var DEPLOY_REVISION:<sha>`), followed
  by `node scripts/verify-production.mjs --service all --revision <sha>`. The
  procedure is [CI-CD.md → Emergency manual deployment](docs/CI-CD.md#emergency-manual-deployment).
* **Deployment is gated.** The repository variable `CLOUDFLARE_DEPLOY_ENABLED`
  must be exactly `true` for the deploy job to run. Leave it as you found it:
  do not enable it to make a change appear in production, and do not remove,
  weaken, or bypass the gate, the preflight, the migration gate, or the
  production verification.
* **Migrations are never applied by hand as a shortcut.** The pipeline classifies
  every pending migration and fails closed on anything it cannot prove additive.
  Destructive or backward-incompatible changes need an explicit content-hashed
  approval in `.github/d1-migration-approvals.json`, and remote migrations must
  never be applied outside the pipeline without recording the Time Travel
  bookmark first (see [CI-CD.md → D1 recovery](docs/CI-CD.md#d1-recovery)).
* **Backups are the last line of defence, and they are verified by restoring.**
  All three D1 databases are dumped daily and restored into an isolated database before
  anything is uploaded; `cflab-files` is mirrored append-only and content-addressed so
  a deletion or replacement cannot propagate. Never delete, overwrite, or "tidy" a
  stored backup, never write backups into `cflab-files`, and never restore into a
  production database as part of a test. Three properties of the dump are load-bearing
  and must not be "simplified" away: every table is read **inside one request** (one
  transaction, recorded as `consistency: single-request-snapshot`; per-request reads
  tore 84% of the time in a controlled experiment), tables are **created and
  populated parents-before-children** from the live `REFERENCES` clauses (an
  alphabetical dump failed every remote D1 restore), and **no statement exceeds D1's
  100,000-byte statement limit** — a row too large for one literal keeps every column
  in a short `INSERT` and appends the rest with `UPDATE … || '<chunk>'`, never by
  truncating or by dropping verification (2026-12-10 incident:
  [PRODUCTION-INCIDENT-2026-12-10-BACKUPS.md](docs/PRODUCTION-INCIDENT-2026-12-10-BACKUPS.md)).
  The three databases are exported, restored, and uploaded independently, and the run
  as a whole still fails if any of them is not fresh and verified. The procedures and
  the retention policy are in [BACKUP-RESTORE.md](docs/BACKUP-RESTORE.md).

  The verified result of that workflow is reported to the Worker on
  `POST /api/backup/attestation`, authenticated by the Worker Secret
  `CFLAB_BACKUP_ATTESTATION_TOKEN`. That token exists **only** so the Console can read a
  result the workflow already produced: it grants no bucket access, and the Worker must
  never be given the backup-bucket credentials to support dashboard reporting. A database
  counts as verified only when one artifact is matched by digest and capture time across
  the export manifest, the isolated restore, the R2 upload record, and the bucket read;
  `verified === true` plus integrity metadata is required, and the canonical 30-hour window
  is enforced server-side. Ingestion is keyed by `(workflow_run_id, workflow_run_attempt)`
  and refuses a report older than the newest stored one in the same statement that inserts,
  so a retry is a no-op that returns the stored verdict and a replay cannot move the
  attested state backwards. An unset token degrades to "no attestation" (honest), never to
  a false "fresh"
  ([PRODUCTION-HEALTH-2026-12-11.md](docs/PRODUCTION-HEALTH-2026-12-11.md)).

## Release completion and partial-deployment recovery (required)

A passing validation job, a successful individual Worker upload, or a documented
emergency exception is **not** a completed production release. A release is
complete only when both Workers report the same intended commit from `main`
**and** the full read-only production verification succeeds.

* **Check before and after release:** inspect the latest deploy job's per-step
  result, run `node scripts/verify-production.mjs --service all`, and run
  `node scripts/verify-drift.mjs` from a full checkout of `main`. The post-release
  checks must confirm both Worker revisions agree with the released SHA. Record
  the checks and commit in the task's final report.
* **If a release stops after publishing either Worker, treat it as an active
  partial-release incident in the same task.** Capture the deployed revisions,
  failed step and exact error; investigate the underlying production failure;
  and reconcile both Workers through the existing, gated, fully validated
  release pipeline once safe. Never assume another push or a later manual
  drift check will repair it.
* **HTTP 500 or inconsistent security/health probes are production failures, not
  permission to skip checks.** Diagnose and correct the cause; do not relax
  verification, suppress drift alerts, or deploy the remaining Worker around a
  failed gate. If a code fix is required, validate it and release through the
  same protected procedure.
* **Emergency single-Worker exceptions are still open incidents.** Document why
  only one Worker was published and verify that Worker, but do not label the
  deployment reconciled. Track an owner, the exact blocked next action, and an
  immediate follow-up to restore one verified revision. If completing safely is
  impossible in the current session, escalate and explicitly report that
  production remains split; do not leave a passive "wait for next change" plan.
* **Respect the existing authorization boundary.** Never flip
  `CLOUDFLARE_DEPLOY_ENABLED` or bypass the deployment/migration gates to close
  an incident. If the gate is disabled or required Cloudflare access is absent,
  report the blocker and give the operator the precise, gated release procedure.
  Do not claim the incident is fixed until the live postconditions are verified.

Follow [CI-CD.md → Interrupted releases and release sign-off](docs/CI-CD.md#interrupted-releases-and-release-sign-off)
for the concrete recovery sequence.
## What an agent must not do

* Do not run `wrangler deploy`, `wrangler versions deploy`, or
  `wrangler rollback` against production.
* Do not run `wrangler d1 migrations apply … --remote`, `wrangler d1 execute …
  --remote` with writes, or any database reset, seed, or destructive statement.
* Do not modify production data, R2 objects, DNS records, routes, or Cloudflare
  secrets.
* Do not delete or overwrite objects in `cflab-files`, in the backup bucket, or in
  the legacy LabBox archive bucket; do not run a database restore against
  production as a test; do not treat an unverified backup as a backup.
* Do not delete legacy archives. `labs-smallbizguru-backups` holds the only
  pre-cutover LabBox history and is out of scope until a separate decision.
* Do not commit credentials, `.dev.vars`, `.env*` files, or generated secrets;
  `.dev.vars.example` documents the shape only.
* Do not force-push, reset, clean, or stash someone else's uncommitted work.
  Preserve unrelated changes and commit only what the task asks for.
* Do not weaken or delete a test to make a change pass, and do not loosen a
  scientific or security tolerance.

### Narrow CoinGecko retention exception (operator authorized 2026-10-25)

The operator authorized restoring private personal treasury research and resolving
CoinGecko's termination-deletion condition. If CoinGecko terminates access and its
binding terms require deletion, the prohibition on deleting retained history and
backups has a narrow exception for CoinGecko-derived copies only. Preserve all
unrelated primary, Analytics, Signals and file history. Stop CoinGecko collection,
inventory affected D1/history/export/restore/backup copies, and prepare a scoped
remediation plan with verified clean replacement backups for unrelated data.
Any production SQL write, stored-object replacement/deletion or bucket-lock change
still requires specific operator authorization of that concrete plan. This is not
authorization to delete anything now, weaken routine backup verification, modify
credentials, or add a deletion path to the backup job. See
[the data-rights review](docs/BITCOIN-SIGNALS-DATA-RIGHTS.md).

## Search Console boundaries

Google Search Console collection lives in the Analytics Worker
(`src/analytics/gsc-*.ts`) and writes only its own `gsc_*` tables. The rules that
must not be relaxed:

* The readable properties are the six reviewed entries in
  `src/analytics/gsc-properties.ts`. A request, a discovered Google property, or a
  newly added Google property must never widen that list; mapping is an explicit
  `siteSlug` in the same file.
* `GSC_SERVICE_ACCOUNT_JSON` is a Worker Secret. Never log, return, store, or send
  the service-account JSON, the JWT assertion, or an access token anywhere — API
  responses, `console_job_runs`, error messages, or dashboard JavaScript included.
  Do not add Google scripts or client-side Google requests to any public site.
* Property totals come from the date-only report. Top-query and page reports are
  bounded top-N samples and must never be summed into a total or presented as
  complete.
* Search data stays separate from first-party analytics: never add clicks to
  pageviews, never backfill `analytics_events` from Google, and keep Google's
  `report_day` distinct from a Site's local `site_day`.
* A zero row means Google reported no traffic for that day; no row means the day
  was never collected. Do not collapse the two, and do not show invented demo
  metrics.
* Collection stays inside the existing hourly cron with its lease, request budget,
  retry cap, and window replace semantics. Do not add a second scheduler, a queue,
  or a manual deployment path.
* See [SEARCH-CONSOLE.md](docs/SEARCH-CONSOLE.md) for the property list, schema,
  scheduling, failure codes, and operations.

## Bitcoin Signals boundaries

Bitcoin Signals (`/bitcoin-signals`) is a research instrument in this repository.
It has its own D1 database (`cflab-bitcoin-signals`, binding `BTC_SIGNALS`) and
migrations directory (`migrations-bitcoin-signals`); its project identity and
memberships stay in the primary database. The rules that must not be relaxed:

* It is **not a trading system**. Do not add order placement, brokerage keys, or
  custody of private keys, and do not label a theoretical annualized rate as
  guaranteed income.
* Collected values come from the allowlisted public sources in
  `src/bitcoin-signals/sources.ts` or from human-curated, attributed evidence.
  Never invent a measurement, present a curated entry as machine-measured, or show
  simulated data as live.
* Observations are append-only and idempotent: the unique key is
  `(source_id, series, venue, observed_at, revision)` and a correction is a new
  revision, never an in-place edit of retained history.
* The storage binding is resolved only through the explicit allowlist in
  `src/projects.ts`. Do not accept a binding, database id, table name, or SQL from
a request, and do not add a generic database browser.
* Signals research is restricted to the existing operator ID pinned in
  `src/projects.ts`. Global administrator status and ordinary project memberships
  must not bypass it, including through project administration/status APIs. Keep
  general CFLab administration semantics unchanged.
* Email notifications default to off and stay off until an administrator enables
them. Alerts are deterministic thresholds from stored data; an AI model is never a
  dependency of collection.
* See [BITCOIN-SIGNALS.md](docs/BITCOIN-SIGNALS.md) for the sources, the funding
  conventions, provisioning, and operations.

## UI engineering and visual verification standard

All CF Lab dashboards and operational consoles (`src/console/`, `src/tls/`,
`src/bitcoin-signals/`, `analytics-ui/`, and future modules) must follow
[UI-ENGINEERING-STANDARD.md](docs/UI-ENGINEERING-STANDARD.md):

* **Visual verification is mandatory for UI changes.** Passing unit or happy-dom
  tests is not sufficient. Render changed views in a real browser (e.g.,
  Playwright Chromium) with realistic worst-case data lengths and visually
  inspect screenshots before deploying.
* **Responsive viewport matrix:** Verify `0px` document horizontal overflow
  across all seven viewports (`2560×1440`, `1920×1080`, `1440×900`, `1280×800`,
  `1024×768`, `768×1024`, and `390×844`), with `0px` default table clipping at
  `>= 1024px` and intentional compact stacked cards at `<= 768px`.
* **Measurable information density:** Keep default operational tables to 5–8
  compact columns targeting **48–72px** desktop row heights, concise display
  labels (preserving verbatim originals in tooltips, details, and exports), and
  zero paragraphs of operator instructions inside table cells.
* **No hardcoded operational metadata or shell leaks:** Load schedules,
  workflow references, and inventory dynamically from authenticated APIs; keep
  static HTML shells free of live hostnames or private identifiers; escape all
  rendered strings against XSS.
* **Accessibility and honest status semantics:** Support keyboard navigation
  (tablist arrows, `Escape` drawer dismissal with focus restore), visible focus
  indicators, explicit denominators/unknowns, honest sparse-data states, and
  accurate rendering of unconfigured optional controls.
* **Sanitize committed screenshots:** Because this repository is public, any
  screenshots preserved in `docs/` or CI artifacts must use sanitized synthetic
  fixtures with zero credentials, personal emails, or sensitive hostnames.

## Commands

Local development and validation are always safe and never deploy:

| Command | Purpose |
| --- | --- |
| `npm ci` | Install exact pinned dependencies from `package-lock.json`. |
| `npm run check` | Full local validation (typecheck, tests, harnesses, release tooling). |
| `npm run db:migrate`, `npm run db:migrate:analytics`, `npm run db:migrate:signals` | Apply migrations to **local** D1 only (`wrangler.local.jsonc`). |
| `npm run build`, `npm run build:analytics` | Bundle both Workers with `wrangler deploy --dry-run`. Nothing is uploaded. |
| `npm run dev`, `npm run dev:analytics` | Local Wrangler dev servers on loopback. |
| `node scripts/verify-production.mjs --service all` | Read-only production verification. No writes. |
| `node scripts/verify-drift.mjs` | Read-only drift check: are both Workers on one committed revision? |
| `node scripts/backup/d1-export.mjs --out <dir>` | Export all three databases and write manifests. Read-only against production. |
| `node scripts/backup/restore-verify.mjs --manifest <m>` | Restore a backup into an isolated local database and verify it. |
| `node scripts/backup/backup-status.mjs` | Read-only backup freshness report; fails when a backup is stale. |
| `node scripts/backup/report-attestation.mjs --dir backups` | **Sends** the run's verified result to `POST /api/backup/attestation` (Workflow only; `--dry-run` prints the report). |
| `node scripts/backup/r2-mirror.mjs --plan` | Plan the append-only file mirror (add `--apply` to copy). Never deletes. |
| `node scripts/backup/r2-recover.mjs --list-duplicates` | Read-only: which mirrored keys have more than one stored version (i.e. were replaced). |
| `node scripts/backup/r2-recover.mjs --key <key> --out <dir>` | Recover one file object from the mirror into an isolated directory and verify its digest. Never writes to production. |
| `node scripts/backup/verify-setup.mjs` | Verify the backup bucket, lock/lifecycle rules, public access, and credentials before activation. |
| `npm run deploy` | **Refuses.** Prints this policy. Releases come from GitHub Actions. |

## Working agreement

* Inspect `git status`, the branch, and remotes before working; fetch before
  pushing; never force-push. Reconcile divergence instead of discarding it.
* Keep the existing conventions: strict TypeScript, Hono, no new runtime
  dependency unless clearly justified, tests that exercise real behavior, and
  documentation updated in the same commit as the change.
* Prefer the smallest change that satisfies the task. Do not add infrastructure,
  a second deployment path, or a parallel configuration.
* Report honestly: state what was verified, how, and what remains uncertain. If
  something could not be checked, say so instead of implying it passed.
