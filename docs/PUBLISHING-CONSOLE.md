# CFLab Publishing Operations Console & Read-Only Monitoring

`/publishing` is an authenticated administrative console inside the existing `cflab` Worker that provides a centralized inventory, routing reference, and bounded read-only operational health view for owner-controlled publishing destinations.

The guiding principle is **coordination, not replacement**. CFLab never replaces per-project authoring workflows, never bypasses repository deployment gates, and never posts to social channels automatically.

---

## 1. Architecture & Privacy Boundary

Because `hmarquardt/aismallbizguru-cflab` is a **public** repository while the canonical publishing registry contains private operational metadata, the two concerns are cleanly separated:

- **Single source of truth:** The reviewed `publishing-registry.json` (`schema_version: 2`, validated against `schemas/publishing-registry.schema.json`) lives in the private registry repository.
- **No private data in public source or static shells:** `GET /publishing` serves an empty-shell HTML document (`src/publishing/dashboard.js`) with the exact shared CFLab orange-flask inline SVG favicon, zero external CDN dependencies, and zero embedded hostnames, repository names, or registry records.
- **Authenticated snapshot persistence (`migrations/0016_publishing.sql`):** Reviewed snapshots are ingested into the existing primary `cflab` D1 database (`DB`) via `POST /api/admin/publishing/snapshot` (protected by `requireHumanAdmin`) or `scripts/publishing/sync-snapshot.mjs`. Every snapshot records provenance (`source_repo`, `source_branch`, `source_commit`, `ingested_by`, `ingested_at`) and is verified against its canonical SHA-256 content digest.
- **Strict static vs. dynamic separation:** Static registry configuration (`pub_registry_snapshots`, `pub_destinations`) is strictly separated from dynamic operational observations (`pub_monitor_runs`, `pub_observations`) and monitoring settings (`pub_settings`). Ingestion rejects dynamic operational keys (`last_verified_at`, `http_status`, etc.) and secret-like field names or values.

---

## 2. Database Schema & Backup/Migration Compatibility

`migrations/0016_publishing.sql` adds five strictly additive tables (`pub_registry_snapshots`, `pub_destinations`, `pub_monitor_runs`, `pub_observations`, `pub_settings`):

- Classified **`additive-safe`** by `scripts/ci/migration-gate.mjs` (no manual approval override required).
- Acyclic parent-before-child foreign keys (`pub_registry_snapshots` → `pub_destinations` ← `pub_observations` → `pub_monitor_runs`), fully compatible with `scripts/backup/d1-export.mjs` single-request snapshots and `scripts/backup/restore-verify.mjs`.
- Requires zero new Cloudflare Workers, zero new D1 databases, zero new R2 buckets, and zero paid subscriptions.

---

## 3. Authenticated API Surface (`/api/admin/publishing/*`)

All routes mount under `/api/admin/publishing`, inheriting `requireHumanAdmin`: anonymous requests receive `401`, machine tokens (`cfl_*`) receive `401`, and non-administrator human sessions receive `403`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/publishing/overview` | Totals by classification, publication health, deployment health, honest unobservable editorial review counts, live `cflab-analytics` cross-check, active snapshot provenance, latest monitor run |
| `GET` | `/api/admin/publishing/destinations` | Searchable, filterable destination inventory enriched with latest observations |
| `GET` | `/api/admin/publishing/destinations/:id` | Full authoring instructions, sources, validation/deploy procedures, approvals, docs, publication & deployment histories, distribution relationships, verification evidence, and known limitations |
| `GET` | `/api/admin/publishing/routing` | Read-only *"Where should I publish this?"* routing reference with explicit non-publishing exclusions |
| `GET` | `/api/admin/publishing/snapshots` | Historical snapshot provenance log |
| `POST` | `/api/admin/publishing/snapshot` | Validate and ingest a reviewed `schema_version: 2` registry snapshot with SHA-256 verification (route-specific **256 KiB** JSON request body limit; all other JSON endpoints retain the shared **64 KiB** limit in `src/http.ts`) |
| `GET` | `/api/admin/publishing/runs` | Recent bounded monitoring run summaries |
| `POST` | `/api/admin/publishing/monitor/run` | Trigger a bounded read-only probe run on allowlisted endpoints (optional `destination_id`; rejects any arbitrary `url` with `400 arbitrary_url_forbidden`) |
| `GET` / `PATCH` | `/api/admin/publishing/settings` | Read/update bounded monitoring settings (`monitoring_enabled`, `max_concurrency`, `probe_timeout_ms`); rejects enabling notifications in Phase 4 (`400 notifications_disabled_by_policy`) |

---

## 4. Phase 4 — Read-Only Operational Monitoring Contract

Implemented in `src/publishing/monitor.ts`:

- **Explicit destination allowlist & SSRF prevention:** Probes ONLY public `https://` URLs declared in the active reviewed registry snapshot (`endpoints.feeds`, `endpoints.sitemaps`, `endpoints.version`, `endpoints.health`, `endpoints.manifests`). Rejects `http://`, localhost/reserved hostnames, literal IP addresses, embedded credentials, and any request-supplied URL.
- **Redirect controls:** Manual redirect handling (`redirect: 'manual'`, maximum 3 hops). Every redirect target must pass `isPublicHttpsUrl()` AND stay within the destination's declared origins (`canonical_url`, `alternate_urls`, `endpoints`).
- **Resource bounds & failure isolation:** Configurable timeout (`probe_timeout_ms`, default 8s, capped 15s), streaming response-size cap (`max_response_bytes`, 256 KiB), bounded concurrency (`max_concurrency`, default 4, capped 6), and per-destination exception isolation.
- **Distinguished operational dimensions:**
  - `latest_editorial_published_at` (from RSS/Atom/editions manifest)
  - `latest_deployment_revision` & `latest_deployment_at` (from version endpoints — never treated as an editorial publication)
  - `latest_data_refresh_at` (from data manifests / sitemaps)
  - `observed_at` (latest successful probe timestamp)
  - `expected_next_publication_at` & `expected_next_prep_at` (computed only for genuinely scheduled destinations)
- **Honest status semantics (`healthy`, `stale`, `failed`, `unknown`, `not_applicable`):**
  - **On-demand publications** (`stale_after_hours: null`) are **never** marked `stale` merely because they have been quiet.
  - **An unchanged publication** is not stale.
  - **An unavailable feed alone** is reported as `unknown` with an explicit note (*"An unavailable feed does not prove the destination is down."*), never falsely conflated with a site outage.
  - **Retired, dormant, and manual-only channels** without feeds are classified `not_applicable`.
  - **Active destinations without declared public endpoints** are classified `unknown` rather than `healthy`.
- **Daily cron safety:** Hooked into the existing `41 6 * * *` daily cron in `src/index.ts` inside an isolated `.catch()` block so it can never disrupt Bitcoin Signals or TLS Observatory. Defaults to **`monitoring_enabled = 0` (OFF)** until explicitly enabled by an administrator.

---

## 5. Future Opt-In Notification Design (Disabled in Phase 4)

Notification delivery is **disabled by default and enforced off** in Phase 4 (`pub_settings.notifications_enabled = 0`). A future opt-in notification phase should follow the proven CFLab TLS Observatory pattern:

1. Reuse the existing `EMAIL` (`send_email`) binding — no new messaging provider or subscription.
2. Require explicit administrator opt-in (`notifications_enabled = 1` plus a verified `notification_email` address).
3. Emit alerts ONLY for state transitions (deduplicated incident open/recovery):
   - Scheduled destination transitions to `stale` for >= 2 consecutive runs.
   - All allowlisted endpoints for an active destination fail for >= 2 consecutive runs (`failed`).
   - Never alert on `not_applicable`, quiet `on_demand` destinations, or single transient feed blips.
4. Provide an optional weekly plain-text digest summarizing active counts, stale scheduled publications, and unknown-state reminders.

---

## 6. Syncing a Reviewed Registry Snapshot

```sh
# Dry-run digest verification against local private registry checkout:
node scripts/publishing/sync-snapshot.mjs \
  --file ../elasticbanana/publishing-registry.json \
  --repo hmarquardt/elasticbanana --branch main --commit <sha> \
  --dry-run

# Upload using an authenticated administrator session token (never commit or print token):
CFLAB_ADMIN_SESSION="cflu_..." node scripts/publishing/sync-snapshot.mjs \
  --file ../elasticbanana/publishing-registry.json \
  --repo hmarquardt/elasticbanana --branch main --commit <sha> \
  --api-url https://cflab.aismallbizguru.com
```

### Request body limits & regression coverage

- **Shared default (`src/http.ts`):** `jsonBody()` enforces a streaming `64 KiB` (`DEFAULT_JSON_BODY_MAX_BYTES`) cap for all standard JSON API routes.
- **Route-specific snapshot limit (`src/publishing/api.ts`):** `POST /api/admin/publishing/snapshot` passes `PUBLISHING_SNAPSHOT_MAX_BYTES = 256 KiB` to `jsonBody()` while preserving streaming cancellation (`readLimited()`), human administrator authentication, schema v2 validation, canonical SHA-256 verification, and secret/dynamic-field rejection. Payloads exceeding `256 KiB` fail closed with HTTP `413` (`body_too_large`) and an actionable message.
- **Automated coverage:** `test/publishing/api.test.ts` and `test/ui/publishing.test.mjs` verify synthetic 47-destination registries exceeding `100 KiB` across the API, browser `#snap-form`, and `scripts/publishing/sync-snapshot.mjs` CLI, idempotent reimport (`201` → `200 deduplicated`), `> 256 KiB` rejection (`413`), `64 KiB` retention on unrelated routes (`PATCH /api/admin/publishing/settings`, `POST /api/admin/apps`), and `401`/`403` rejection for unauthorized callers.

---

## 7. Incremental Cost, Deployment & Rollback

- **Incremental cost:** **$0**. Reuses existing `cflab` Worker (+~22 KiB gzipped; total bundle 862.72 KiB / 208.82 KiB gzipped), primary `DB` (<2 MB/year with 180-day observation pruning), and existing daily cron.
- **Deployment:** Follow `AGENTS.md` and `docs/CI-CD.md` — review and merge the feature branch to `main` so GitHub Actions runs `validate` → `migration-gate` → deploy `cflab` & `cflab-analytics` → `verify-production` → `verify-drift`.
- **Rollback:** Revert the merge commit on `main` to redeploy both Workers. Because `migrations/0016_publishing.sql` is strictly additive (`pub_*` tables only), reverting Worker code leaves all existing CFLab services unaffected. To disable scheduled monitoring immediately without rollback, set `monitoring_enabled: false` via `PATCH /api/admin/publishing/settings`.
