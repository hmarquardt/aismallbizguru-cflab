# Architecture

## Deployment identity

The `cflab` Worker is configured for the exact custom domain `cflab.aismallbizguru.com`, with three D1 databases (`cflab` for identity and shared records, `cflab-analytics`, and `cflab-bitcoin-signals`) and a private `cflab-files` R2 bucket. This is the independent production-equivalent environment. The existing `lab.aismallbizguru.com` service, DNS, and infrastructure stay unchanged. Local Wrangler uses local bindings without custom-domain routes. Application logic has no deployment hostname; health always identifies `service: "cflab"`, and download URLs are relative. A future approved hostname change can keep the same Worker and data bindings after compatibility work is complete. See [deployment instructions](DEPLOYMENT.md).

Analytics is a second Worker (`cflab-analytics`, `wrangler.analytics.jsonc`) serving `analytics.aismallbizguru.com` plus the specific `lab.`/`cflab.` collector routes. It uses the shared `cflab-analytics` D1 database, serves its own static dashboard, and validates human sessions through the narrow `HumanAuthService` service binding exported by this Worker. CFLab never calls analytics. See [ANALYTICS.md](ANALYTICS.md).

## Projects, permissions, and storage

Project identity, permissions, and physical data storage are three separate
concerns:

| Concern | Where it lives |
| --- | --- |
| Identity | `apps` row in the primary `cflab` database |
| Permissions | `users.is_admin` and `project_memberships` in the primary database |
| Storage | `project_storage` row naming a binding, resolved by the allowlist in `src/projects.ts` |

A project without a registry row uses the primary database, exactly as before, so
existing projects and Analytics are unchanged. Bitcoin Signals is the first project
whose data lives elsewhere: its `apps` and `project_storage` rows are in the
primary database (migration 0011), and everything it measures is in
`cflab-bitcoin-signals` via the `BTC_SIGNALS` binding.

The binding is never taken from a request. `src/projects.ts` is the only place
that maps a backend to a live `D1Database`, with an explicit `switch`, and an
unrecognized registry row is reported as unavailable rather than guessed. The
administration API exposes the backend label and a reachability probe; it exposes
no table browser and accepts no SQL.

Bitcoin Signals adds two cron triggers to this Worker: hourly market/network
collection at `:07` and daily collection/alert evaluation at `06:41` UTC. A fixed
server-side permission policy in `src/bitcoin-signals/policy.ts` gates both collection
and reporting of retained measurements. Only Coinbase spot/internal research and
mempool.space statistics are currently enabled; the daily handler skips data
collection while no daily provider is cleared. Both handlers run in the Worker,
so collection never depends on a browser. See
[BITCOIN-SIGNALS.md](BITCOIN-SIGNALS.md).

## Request flow

The production entrypoint authenticates `/api/admin/*` with a human session whose user is an active administrator. The local entrypoint additionally accepts a loopback `DEV_ADMIN_TOKEN`; production never imports that development check. Hono is the sole runtime dependency: it removes routing/parameter/middleware plumbing without hiding SQL or application logic.

App requests load an active app, check the exact Origin against `app_origins`, handle preflight, authenticate either a machine app token or a human session, enforce the route scope, validate input, and execute bound SQL or a binding operation. Every record/file lookup and mutation includes its owning app, and records also include resource. Errors have one JSON envelope. Health returns liveness without binding calls.

Structured logs contain only event name, method, status, and duration. Unexpected failures log a generic event without SQL, URLs, headers, or payloads. Wrangler invocation logs are disabled in the production config to avoid automatic full-URL logging. Analytics collection is handled by the separate Analytics Worker; CFLab's remaining `/api/analytics/*` routes are a temporary legacy reporting surface backed by the legacy tables that analytics dual-writes. See [ANALYTICS.md](ANALYTICS.md).

## D1 and pagination

- `apps`: slug primary key, name, active state, timestamps, small client-readable JSON configuration.
- `app_origins`: composite primary key supports exact app/origin checks and prevents duplicates.
- `api_tokens`: globally unique SHA-256 hash index for authentication; `(app_id, id)` for bounded administration. No plaintext token column. Revocation preserves an administration record.
- `records`: `(app_id, resource, id)` primary key for both object access and keyset lists. `(app_id, resource, status, id)` serves optional exact status filtering. Payload is a JSON object with a SQLite validity/type constraint. No speculative JSON-field indexes.
- `files`: `(app_id, id)` serves listing and access; unique object key protects storage identity. App foreign key prevents accidentally deleting an app while its file metadata remains.
- `proxy_sources`: `(app_id, slug)` for lookup; constrained JSON policy, active state, timestamps.
- `users`: unique normalized email, nullable password hash, active/admin flags, timestamps. No plaintext or reset metadata.
- `project_memberships`: `(user_id, app_id)` primary key with `read`/`write`; `(app_id, user_id)` supports per-project lookups. Cascades with users and apps.
- `sessions`: unique SHA-256 token hash, expiry, last-seen, revocation; `(user_id, id)` and expiry indexes.
- `password_reset_tokens`: unique SHA-256 token hash, expiry, used timestamp; `(user_id, id)` and expiry indexes. Expired rows are ignored by queries and can be removed by operator maintenance.

`cflab-bitcoin-signals` (`BTC_SIGNALS`) keeps research data separate from identity:

- `bs_sources`: the named, documented source for every measurement (cadence, tier, definition).
- `bs_collection_runs`, `bs_source_runs`, `bs_collection_locks`: collection history, per-source outcomes, and the atomic lease that prevents overlapping runs.
- `bs_observations`: append-only measurements keyed by `(source_id, series, venue, observed_at, revision)`; unit, definition, tier, retrieval time, run id, evidence URL, and metadata travel with each value.
- `bs_evidence`, `bs_hypotheses`, `bs_evidence_hypotheses`: the sourced timeline, the six research hypotheses, and their evidence links with human review state.
- `bs_alerts`, `bs_alert_deliveries`, `bs_settings`, `bs_backup_checks`: deterministic alerts, deduplicated delivery history, operator configuration (email off by default), and attested backup verification — the administrator-recorded recovery path. `bs_backup_attestations` holds the same evidence as reported automatically by the `production backups` workflow over `POST /api/backup/attestation`, keyed by workflow run id and bounded to a report the Worker can validate. The Worker still holds no backup-bucket credential.

Resources are implicit namespaces. A resource catalog adds no useful behavior until schemas or policies need enforcement. Configuration JSON is intentionally small; JSON requests are limited to 64 KiB. Only `limit`, `after`, and optional exact `status` are record query parameters. Limits are 1–100 (default 50). UUID ordering is stable but **not chronological**. Lists return one extra row internally to determine `next_cursor`, avoiding counts and offsets. Concurrent inserts earlier than a cursor are seen on the next full traversal; pagination is not a snapshot.

Every SQL statement is fixed text; client values are bound. D1 batches make app/origin creation and origin replacement atomic. Record PATCH atomically replaces supplied data and optionally changes status; omitted fields are preserved. Updates use last-writer-wins semantics. DELETE permanently removes records. Soft deletion, ETags for record concurrency, and payload-specific indexes can be added when a client requires them.

## R2 and consistency

Private R2 holds bytes at `apps/{app_slug}/files/{uuid_v4}`. Keys are deterministic from validated identifiers and a random 128-bit UUID, never filenames. D1 contains ownership, filename, type, byte length, SHA-256, and timestamps; public metadata omits object keys. Downloads stream through the authenticated Worker and use attachment disposition, sandbox CSP, `nosniff`, and `no-store`. Applications never receive R2 credentials.

Uploads are raw bodies capped at 8 MiB and buffered deliberately for bounded size validation and checksum computation before storage. This is a small-file API; large/multipart uploads are a future extension. Proxy bodies are also bounded before responding, up to 2 MiB. These are application caps, not claims about platform maxima.

D1 and R2 do not share a transaction. Upload writes bytes first and deletes them if metadata insertion fails. A process crash or failed compensation can leave an orphan R2 object: compare R2 inventory to D1 and review unmatched objects before cleanup. Delete removes R2 first; a D1 failure leaves metadata and a 503 download, and retrying DELETE repairs it. Tests cover these ordinary failure paths. There is no background janitor, distributed transaction, automatic retry of uploads, or exactly-once guarantee. If an upload response is lost, inspect the file list before retrying.

## Authentication and CORS

Machine API tokens contain 256 random bits, prefixed `cfl_`, and are SHA-256 hashed. Fast hashing is appropriate for randomly generated high-entropy secrets; it is not password hashing. Each token belongs to exactly one app, has explicitly enumerated scopes, and is returned only on creation. An identifier and short prefix support listing/revocation. Tokens do not expire automatically in v1; rotate by creating a replacement, switching the client, and revoking the old one.

Human users authenticate with email and password. Passwords use standard scrypt (`N=8192`, `r=8`, `p=10`, unique 16-byte salt, 256-bit key, 32 MiB maxmem) through the native `node:crypto` binding, because Workers caps a single PBKDF2 call at 100,000 iterations, below OWASP guidance; parameters are stored alongside the hash. Sessions use `cflu_` tokens stored only as SHA-256 hashes with a configurable absolute lifetime. Human authorization is separate from machine scopes: administrators get every app, project users get only assigned apps at `read` or `write`. Full details, including reset tokens and the first-admin bootstrap, are in [AUTH.md](AUTH.md).

Scopes are app-wide: `records:read`, `records:write`, `files:read`, `files:write`, `proxy:use`. Write does not imply read. No wildcard, anonymous data access, implicit empty-scope privilege, OAuth, or social login is implemented. Any valid app token can read that app's public configuration.

The local entrypoint requires a random secret of at least 32 characters, a loopback hostname, and no Origin header; human admin sessions also work there. Bind Wrangler to loopback; do not tunnel or deploy the local entrypoint. App bearer tokens cannot administer the service.

CORS echoes a single exact configured origin, never `*`. Only loopback origins may use HTTP. Allowed preflights need no bearer token but must match app origin, method, and permitted headers. Errors for allowed origins retain CORS headers. `/api/auth/*` accepts only the same origin or origins already registered for active apps; it is browser hygiene, and membership checks still decide data access. Requests without Origin remain valid for machine clients, so CORS is not an authorization boundary. Auth responses use bearer credentials, not cookies; the admin UI keeps its session in `sessionStorage` and never in URLs.

## Proxy threat model

Untrusted callers may control the app token, source slug, permitted query values, and arbitrary request headers. They cannot configure destinations. Trusted operators control deployed `PROXY_ALLOWED_HOSTS`, admin access, source policy, and secrets. The allowlist is empty by default in production; local configuration allows only `api.open-meteo.com`.

Each source uses one exact HTTPS URL with a fixed path. There is no caller-controlled path, URL, hostname, port, or protocol. URL credentials, fragments, base queries, IP literals (including alternate numeric forms), localhost/private/internal hostnames, workers.dev destinations, and non-HTTPS protocols are rejected. Hosts must exactly match the operator list; no wildcard or suffix matching. GET is the only v1 method. Unknown/repeated queries and common destination/callback parameter names are rejected. Operators must audit the **meaning** of each approved parameter: a trusted upstream that itself fetches caller-supplied URLs is not safe just because its hostname is approved.

Before each fetch, both A and AAAA answers are checked. Resolution errors fail closed; only ENODATA is tolerated when the other family has public answers. Private, loopback, link-local, shared, reserved, documentation, multicast, and conservative IPv6 special/transition ranges are blocked. The IPv6 validator intentionally rejects all `2001::/16` and `2002::/16`; some legitimate providers therefore require a reviewed refinement before use.

**DNS trust limitation:** Workers native `fetch` resolves the hostname again; the DNS check does not pin the connection address. An operator must only allow established APIs whose domain, DNS, and endpoint behavior they trust. Do not allow tenant-controlled domains, dynamic DNS, URL-forwarding services, or internal endpoints. This design does not claim protection against an allowlisted provider deliberately rebinding DNS or becoming compromised. If that threat enters scope, use an egress mechanism that enforces the destination at connection time before enabling such sources; a preflight DNS lookup alone cannot solve it.

Fetch uses `redirect: manual`; every redirect is rejected, even to an otherwise approved host. No caller headers, cookies, bearer tokens, or Origin headers are forwarded. Server headers are explicitly configured; secrets live in a Worker secret JSON map and D1 holds references. Do not put credentials in ordinary configured headers. Responses expose only an allowed content type and bytes, never upstream cookies, redirects, CORS, or diagnostic headers. Non-2xx status becomes a sanitized 502. Response size is enforced while reading actual bytes, even with missing/misleading Content-Length. A single deadline covers DNS, response headers, and body reading; timeout returns 504. Proxy caching is disabled (`cache_ttl: 0`) to avoid shared authenticated caches.

## Operations console

`GET /` is an authenticated operations console served by the primary Worker: an
overview with live warnings and recent activity, a searchable service registry, a
read-only D1 workbench, job observability, and a system view (revision, binding
presence, database reachability, backup attestation). It adds no Worker, database,
service, credential or frontend dependency, and the primary Worker still serves no
static assets.

The registry is declarative (`migrations/0012_console.sql`, additive) and the
workbench only accepts a single tokenized `SELECT`/`WITH` statement executed as a
bounded derived table against the three allowlisted D1 bindings, with a hashed audit
row per attempt. See [CONSOLE.md](CONSOLE.md).

## Services intentionally absent

No Durable Objects: there is no per-entity coordination or live session requirement. No Queues or Workflows: requests are small and synchronous. No Analytics Engine: analytics is a separate Worker with explicit D1 tables. No DuckDB, Iceberg, or R2 Data Catalog: there is no current archival query workload. R2 and a small reporting seam leave room for these later without adding them to ordinary requests. No ORM, schema framework, third-party identity provider, MFA, or VPS. Authentication mail uses the native `send_email` binding, rate limiting uses native rate-limit bindings, and analytics retention/rollups use a native Cron trigger, rather than external services.

Bitcoin Signals has one narrow project authorization exception: its immutable
operator identity is pinned in `src/projects.ts`. Global administrator and
membership capabilities do not grant its research access. The guard covers
Signals endpoints, its administration status and generic project data routes;
other CFLab administration and project semantics are unchanged. See
[production acceptance](BITCOIN-SIGNALS-ACCEPTANCE.md).
