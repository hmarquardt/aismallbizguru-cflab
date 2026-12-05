# CF Lab — TLS & Cryptographic Readiness Observatory

Permanent portfolio observability for TLS validity, browser certificate policies, post-quantum key exchange, post-quantum authentication, and Merkle Tree Certificates (MTCs).

This document combines all operational deliverables:

1. [Existing infrastructure discovery report](#1-existing-infrastructure-discovery-report)
2. [Verified browser policy and provider research report](#2-verified-browser-policy-and-provider-research-report)
3. [Architecture decision record (ADR)](#3-architecture-decision-record)
4. [Discovered endpoint inventory](#4-discovered-endpoint-inventory)
5. [Initial measured portfolio baseline (2026-12-04)](#5-initial-measured-portfolio-baseline-2026-12-04)
6. [Incremental cost & resource estimate](#6-incremental-cost-and-resource-estimate)
7. [Deployment and rollback plan](#7-deployment-and-rollback-plan)
8. [Operator runbook & failure modes](#8-operator-runbook-and-failure-modes)

---

## 1. Existing infrastructure discovery report

Inspected directly from this repository (`wrangler.jsonc`, `wrangler.analytics.jsonc`, `src/`, `migrations/`, `.github/workflows/`) and read-only CLI queries on 2026-12-04:

- **Primary Worker (`cflab`, `src/index.ts`, `wrangler.jsonc`):** Hono 4.13.8 TypeScript Worker serving `cflab.aismallbizguru.com` and `lab.aismallbizguru.com/*`. Hosts human scrypt/bearer-session auth (`cflu_`), machine app tokens (`cfl_`), operations console (`GET /`), user admin (`/admin/users`), Bitcoin Signals (`/bitcoin-signals`), Cloudflare Email Sending (`EMAIL`), and two cron triggers (`7 * * * *` hourly, `41 6 * * *` daily).
- **Analytics Worker (`cflab-analytics`, `wrangler.analytics.jsonc`):** Separate Worker serving `analytics.aismallbizguru.com` with static assets (`analytics-ui/`), `ANALYTICS` D1 database, Google Search Console hourly collector (`17 * * * *`), and `HumanAuthService` service binding to `cflab`.
- **D1 Databases (3):**
  - `cflab` (`DB`, `migrations/`): primary identity, apps, origins, console registry (~17.9 MB live).
  - `cflab-analytics` (`ANALYTICS`, `migrations-analytics/`): analytics sites, domains, events, GSC (~2.8 MB live).
  - `cflab-bitcoin-signals` (`BTC_SIGNALS`, `migrations-bitcoin-signals/`): single-operator Bitcoin Signals research database.
- **CI/CD & Backups:** GitHub Actions (`.github/workflows/ci.yml`, `backup.yml`, `drift.yml`, `restore-drill.yml`). `scripts/ci/migration-gate.mjs` classifies every pending D1 migration and fails closed unless all statements are `additive-safe` or content-hash approved in `.github/d1-migration-approvals.json`. `scripts/backup/d1-export.mjs` backs up all three databases daily inside single-request snapshots with parent-before-child foreign-key ordering and isolated restore verification.
- **UI Conventions:** Primary Worker serves zero static assets; pages (`src/ui.ts`, `src/console/page.js`, `src/bitcoin-signals/dashboard.js`) are inline HTML/CSS/JS shells with zero embedded private data, reusing shared `:root` design tokens and the byte-identical inline orange-flask SVG favicon.

---

## 2. Verified browser policy and provider research report

All sources were independently retrieved and verified on **2026-12-04**:

### Confirmed mandatory browser policies

| Policy / Rule | Effective Date | Enforcement Status | Authoritative Primary Source | Applicability & Nuance |
| --- | --- | --- | --- | --- |
| **Chrome distrust of ECDSA P-256 CA keys** (`chrome-ca-ecdsa-p256-distrust-2027`) | **2027-03-15** (internal target **2027-02-15**) | Announced mandatory (Chrome 164+) | [Google Security Blog — Keeping HTTPS Connections Safe in Chrome](https://blog.google/security/keeping-https-connections-safe-in-chrome/) (published 2026-12-03) | Applies to **Root CA and Intermediate CA public keys** using ECDSA P-256 (`secp256r1` / `prime256v1`), **regardless of leaf issuance date**. Chrome shows a full-page interstitial. Does **not** ban subscriber/leaf P-256 keys (which are strongly encouraged to migrate). |
| **CA/B Forum Ballot SC-081v3 — 200-day cap** | **2026-03-15** | Enforced | [CA/Browser Forum Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/) (2025-04-11) | Public TLS subscriber certificates issued on/after 2026-03-15 must not exceed 200 days. |
| **CA/B Forum Ballot SC-081v3 — 100-day cap** | **2027-03-15** (47 days on 2029-03-15) | Announced mandatory | [CA/Browser Forum Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/) | Public TLS subscriber certificates issued on/after 2027-03-15 must not exceed 100 days. |
| **Chrome Root Program Policy v1.8 — `serverAuth`-only EKU & ACME/ARI automation** | **2027-03-15** | Announced mandatory | [Chrome Root Program Policy v1.8](https://googlechrome.github.io/chromerootprogram/crp/policy) (updated 2026-02-05) | Subscriber certs issued on/after 2027-03-15 must assert only `id-kp-serverAuth` EKU (no dual-use `id-kp-clientAuth`); subordinate CAs must support automated renewal. |

### Key distinction: CA keys vs subscriber keys vs signature algorithms

- **CA public key:** The public key of an intermediate or root CA certificate (`position > 0` in the validated chain). Chrome's March 15, 2027 distrust applies specifically to **CA public keys** using ECDSA P-256 (`secp256r1`).
- **Subscriber/leaf public key:** The server's own end-entity key (`position === 0`). ECDSA P-256 leaf keys signed by an ECDSA P-384 CA (e.g., Let's Encrypt `YE1`/`YE2`) remain **compliant** with March 15, 2027, though Google and Let's Encrypt recommend migrating toward CNSA 1.0 (`ECDSA P-384` or `RSA-3072+`).
- **Certificate signature algorithm:** Indicates the hash/signature scheme used by the issuer (e.g., `ecdsa-with-SHA256` vs `ecdsa-with-SHA384`). A P-384 CA can sign with `SHA-256` or `SHA-384`; compliance must always inspect the **CA certificate's SPKI public key algorithm and curve**, never the leaf signature algorithm alone.

### Standards, recommendations, and provider commitments (non-mandatory)

- **RFC 10024 (Proposed Standard, Aug 2026, formerly `draft-ietf-tls-ecdhe-mlkem`):** Standardizes TLS 1.3 hybrid post-quantum key agreement (`X25519MLKEM768`, `SecP256r1MLKEM768`, `SecP384r1MLKEM1024`). Directly deployed and independently testable with OpenSSL 3.5+/4.x.
- **IETF PLANTS WG `draft-ietf-plants-merkle-tree-certs-09` (2026-12-02) & Chrome Quantum-resistant Root Program Policy v0.4.0 [DRAFT] (2026-10-28):** Active Standards Track Internet-Draft and opt-in Chrome testing root store (`https://googlechrome.github.io/chromerootprogram/cqrp/testing/`). Production Chrome CQRP targets early 2027. Standard OpenSSL/Node TLS clients do **not** yet negotiate PLANTS MTC wire extensions, so MTC verification is honestly reported as `probe_insufficient`.
- **Cloudflare:** [Project Quantum Leap](https://blog.cloudflare.com/project-quantum-leap/) (Dec 2026) accelerates full PQ target from 2029 to 2027 (Q1 2027 free PQ MTC issuance readiness; visitor-to-Cloudflare `X25519MLKEM768` already deployed by default). [PQ CA with MTCs](https://blog.cloudflare.com/pq-ca-with-mtcs/) (Sep 2026) announces Cloudflare's public MTC CA targeting early 2027 Chrome CQRP inclusion.
- **Let's Encrypt:** [Cryptographic Algorithm Plans and Recommendations](https://letsencrypt.org/2026/12/03/crypto-algorithms.html) (2026-12-03) and [A Post-Quantum Future for Let's Encrypt](https://letsencrypt.org/2026/06/03/pq-certs) (2026-06-03) confirm ECDSA roots/intermediates (`YE1`/`YE2`/`Root YE`/`ISRG Root X2`) already use **P-384** (unaffected by Chrome's P-256 CA distrust). RSA roots are 4096-bit and RSA intermediates (`YR1`) are currently 2048-bit (under review for 3072/4096-bit). Aiming for ML-DSA MTC GA in **early February 2027**.
- **GitHub Pages:** [Securing your GitHub Pages site with HTTPS](https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https) provisions automated Let's Encrypt certificates (measured live as RSA-2048 leaf + `YR1` RSA-2048 intermediate + `X25519MLKEM768` on Fastly edge).

---

## 3. Architecture decision record

### Decision 1: Storage in primary `cflab` D1 (`migrations/0014_tls_observatory.sql`)
- **Decision:** Add 13 strictly additive, `tls_`-prefixed tables in the existing primary `DB` (`cflab`) database rather than provisioning a 4th D1 database.
- **Rationale:** Requires zero new Cloudflare resources, passes `scripts/ci/migration-gate.mjs` automatically as `additive-safe`, stays isolated from existing app/analytics/signals tables, has acyclic foreign keys compatible with `scripts/backup/d1-export.mjs` and `restore-verify.mjs`, and adds negligible storage (<5 MB/year with certificate deduplication by SHA-256 fingerprint).

### Decision 2: External TLS inspection via Node.js (`scripts/tls/probe.mjs`) + scheduled GitHub Actions
- **Decision:** Run raw SNI-aware TLS handshakes in Node.js (`node:tls`, `node:crypto`, `node:dns/promises`, zero npm dependencies) triggered daily by `.github/workflows/tls-observatory.yml` (gated by `vars.CFLAB_TLS_SCAN_ENABLED == 'true'`), submitting normalized JSON to `POST /api/tls/ingest`.
- **Rationale:** Cloudflare Workers' `fetch()` and `cloudflare:sockets` do not expose raw presented certificate chains, intermediate/root SPKI curves, SCT extensions, alternate signature-algorithm chains, or negotiated TLS 1.3 key-exchange groups (`X25519MLKEM768`). GitHub Actions (`ubuntu-24.04` + Node 24/OpenSSL 3.5+) is already part of CF Lab's operational stack, incurs $0 VM cost, supports multi-location `probe_location` tagging, and avoids transmitting private infrastructure names to third-party scanning APIs.
- **Chain separation:** Every target is probed with the default trust store (client-validated chain + trust anchor + `X25519MLKEM768`) AND with `ca: []` (exact server-presented wire chain, preventing OpenSSL from appending local roots) AND with alternate `sigalgs` (detecting dual RSA/ECDSA chains).

### Decision 3: Scoped machine probe auth + existing human admin auth
- **Decision:** All dashboard and admin endpoints live under `/api/admin/tls/*` (protected by `requireHumanAdmin`) and `GET /tls-readiness` (empty shell). Machine probe runners authenticate strictly to `GET /api/tls/targets` and `POST /api/tls/ingest` using constant-time SHA-256 comparison against Worker Secret `TLS_PROBE_INGEST_TOKEN` (fails closed with HTTP 503 when unset).
- **Rationale:** Preserves least privilege — a compromised probe token can only read public hostnames and submit idempotent observations; it cannot administer users, read private app records, or query databases.

### Decision 4: Reuse existing daily cron & `EMAIL` binding
- **Decision:** Run daily observation retention pruning, alert/recovery evaluation, and weekly report delivery inside the existing `41 6 * * *` cron in `src/index.ts`, isolated in its own `.catch()` block so it can never disrupt Bitcoin Signals. Email notifications default to **OFF** until explicitly enabled by an administrator.

---

## 4. Discovered endpoint inventory

Discovered read-only on 2026-12-04 from `cflab` D1 (`apps`, `app_origins`), `cflab-analytics` D1 (`analytics_sites`, `analytics_domains`), `src/analytics/gsc-properties.ts`, Cloudflare read-only APIs (`zones`, `workers/domains`, `workers/scripts`, `workers/routes`), `wrangler pages project list`, `wrangler r2 bucket domain list`, and owned GitHub repositories (`gh api`). Deduplicated by `(hostname, port)` — **47 unique TLS endpoints**:

| Provider Category | Count | Endpoints |
| --- | ---: | --- |
| **Cloudflare Workers (custom domains)** | 19 | `aismallbizguru.com`, `www.aismallbizguru.com`, `cflab.aismallbizguru.com`, `lab.aismallbizguru.com`, `analytics.aismallbizguru.com`, `elasticbanana.com`, `www.elasticbanana.com`, `deadreckoning.elasticbanana.com`, `birdahead.com`, `www.birdahead.com`, `cheapseggs.com`, `www.cheapseggs.com`, `turkeyvulturesoftware.com`, `www.turkeyvulturesoftware.com`, `api.roadnaturalist.com`, `hankmarquardt.com`, `www.hankmarquardt.com`, `deepcuts.hankmarquardt.com`, `collectingnichols.com` |
| **Cloudflare Workers (`workers.dev`)** | 10 | `aismallbizguru-site.hmarquardt.workers.dev`, `browser-party-line-signaling.hmarquardt.workers.dev`, `elasticbanana.hmarquardt.workers.dev`, `elasticbanana-preview.hmarquardt.workers.dev`, `hankmarquardt.hmarquardt.workers.dev`, `turkey-vulture-software.hmarquardt.workers.dev`, `dead-reckoning-web.hmarquardt.workers.dev`, `dead-reckoning-forecast.hmarquardt.workers.dev`, `dead-reckoning-ingest.hmarquardt.workers.dev`, `roadnaturalist-investigator.hmarquardt.workers.dev` |
| **Cloudflare Pages** | 9 | `worthlookingup.com`, `www.worthlookingup.com`, `worthlookingup.pages.dev`, `roadnaturalist.com`, `www.roadnaturalist.com`, `roadnaturalist.pages.dev`, `fruitingforecast.com`, `www.fruitingforecast.com`, `fruitingforecast.pages.dev` |
| **Cloudflare R2 public custom domains** | 3 | `deadreckoning-artifacts.elasticbanana.com` (`dead-reckoning-publication`), `data.hanksjunkdrawer.com` (`fruiting-forecast-data`), `data.roadnaturalist.com` (`roadnaturalist-data`) |
| **Cloudflare managed apex/www** | 2 | `hanksjunkdrawer.com`, `www.hanksjunkdrawer.com` |
| **GitHub Pages** | 4 | `hmarquardt.github.io` (deduplicates 12 apps), `tophatferals.com`, `www.tophatferals.com`, `karengpt.site` (**potentially retired asset** requiring operator review — NXDOMAIN; do not re-register or alter GitHub Pages without approval) |

### Inventory coverage & credential boundary

- **Confirmed Cloudflare zones (11, all on `Free Website` plan):** `aismallbizguru.com`, `birdahead.com`, `cheapseggs.com`, `collectingnichols.com`, `elasticbanana.com`, `fruitingforecast.com`, `hankmarquardt.com`, `hanksjunkdrawer.com`, `roadnaturalist.com`, `turkeyvulturesoftware.com`, `worthlookingup.com`. All 11 zones are covered in the inventory above.
- **Documented coverage limitation:** The existing Wrangler OAuth session includes `zone:read` and `workers` read access (allowing full reconciliation of all 11 zones, 18 Workers custom domains, 16 Workers scripts, 3 zone routes, 3 Pages projects, and 3 R2 public custom domains), but does **not** include `dns_records:read` (`HTTP 403 Authentication error`). Per least-privilege policy, broader DNS credentials were not requested; any unlinked DNS-only subdomains not backed by Cloudflare Workers, Pages, R2, GitHub Pages, or CF Lab Analytics can be added explicitly via `POST /api/admin/tls/endpoints`.

---

## 5. Initial measured portfolio baseline (2026-12-04)

Measured live with `scripts/tls/probe.mjs` v1.0.0 (`Node v26.13.0`, `OpenSSL 4.1.0`) and independently cross-checked against `/opt/homebrew/bin/openssl s_client` (OpenSSL 4.1.0) on Cloudflare and GitHub Pages endpoints (including forced-classical `-groups X25519` proving `getEphemeralKeyInfo()` reports actual negotiated wire groups rather than advertised capabilities). Hosted GitHub Actions scans are pinned to **`Node 24.23.0` (`OpenSSL 3.5.9`)**.

| Dimension | Measured Result (Denominator = 47) | Interpretation |
| --- | --- | --- |
| **A. Current TLS validity** | **46 valid**, 0 expiring soon, 0 invalid, **1 unreachable** (`karengpt.site` — potentially retired asset) | All 46 live websites present valid, trusted TLS 1.3 certificates today. Nearest expiry: `hmarquardt.github.io` (25.3 days). |
| **B. Future browser policy (`2026-12-04.1`)** | **19 compliant**, 0 at risk, **27 future-policy exposure (Chrome Mar 15, 2027)**, **1 insufficient evidence** | **27 Cloudflare Free Website custom domains currently chain to Google Trust Services intermediate `WE1` (`ECDSA P-256` CA key)**. Valid today; labeled as **future-policy exposure** rather than current TLS failure. All 46 live endpoints already satisfy SC-081v3 ≤100-day validity (max 90.04d) and `serverAuth`-only EKU. |
| **C. Hybrid PQ key exchange (RFC 10024)** | **46 / 47 (97.9%) verified** (`X25519MLKEM768`), 0 classical-only, 1 unknown | Every reachable Cloudflare and GitHub Pages/Fastly endpoint negotiates `X25519MLKEM768` on the wire. |
| **D. Post-quantum authentication** | **0 / 47 (0%) verified**, 46 classical X.509 observed, 1 unknown | Classical X.509 signatures only today (expected before early 2027 rollout). |
| **E. Merkle Tree Certificates (MTC)** | **0 / 47 (0%) verified**, **47 probe-capability-insufficient** | Standard OpenSSL/Node TLS clients do not yet negotiate PLANTS MTC wire extensions. Never reported as noncompliant or inferred from provider announcements. |
| **CA distribution (46 reachable)** | `Google Trust Services LLC WE1` (27, P-256 CA), `ISRG YE1` (11, P-384 CA), `ISRG YE2` (5, P-384 CA), `ISRG YR1` (3, RSA-2048 CA) | All 19 Let's Encrypt endpoints avoid ECDSA P-256 CA keys. |

---

## 6. Verified Cloudflare Free-plan remediation options & escalation schedule

All 11 portfolio Cloudflare zones are verified on the **Free Website** plan using **Universal SSL**.

### Verified platform constraints (important)
- **Cloudflare Universal SSL (Free plan):** Cloudflare automatically selects the issuing CA (Google Trust Services or Let's Encrypt). Free-plan customers **cannot** choose their issuing CA in the Cloudflare dashboard UI.
- **Advanced Certificate Manager (ACM):** Supports explicit CA selection (`lets_encrypt` vs `google`), but costs **$10/zone/month** (~$110/month across 11 zones). Do not purchase ACM unless an unmitigated emergency persists past escalation.
- **Unsafe actions to AVOID:** Do **not** toggle Universal SSL off/on (causes immediate TLS downtime without guaranteeing a CA change), do **not** attempt forced renewals, and do **not** add restrictive CAA records (blocking GTS via CAA can break automated Universal SSL renewals and cause outages).
- **Verified escalation options if any zones remain on `WE1` on Feb 1, 2027:**
  1. Confirm Cloudflare's published status on Google Trust Services `WE1` retirement (Chrome notified all impacted CAs prior to Dec 3, 2026).
  2. Test Cloudflare's documented Universal SSL CA setting API (`PATCH /zones/:id/ssl/universal/settings` with `{"certificate_authority": "lets_encrypt"}`) on one non-critical zone only with explicit operator approval (acknowledging that Cloudflare treats Universal SSL CA preference on Free plans as non-guaranteed).
  3. If unsupported or unrotated by Feb 15, 2027, selectively enable short-term ACM only for remaining business-critical zones until GTS completes `WE1` replacement.

### Configurable operational escalation schedule (stored in `tls_settings.milestones`)

| Date | Milestone | Required Operator Action |
| --- | --- | --- |
| **December 2026** | Monitor automatic certificate rotation | Observe daily scans and correlated GTS `WE1` incident count without altering DNS/SSL settings. |
| **January 15, 2027** | Review Cloudflare published migration progress | Review Provider Intelligence updates and Cloudflare/GTS migration status. |
| **February 1, 2027** | Escalate unresolved `WE1` exposure | Establish verified remediation path for any remaining exposed zones. |
| **February 15, 2027** | Internal remediation target | Execute operator-approved remediation for any remaining exposed endpoints (30 days ahead of cutoff). |
| **March 1, 2027** | Critical escalation | Alert severity auto-escalates to `critical`; immediate intervention for any remaining exposed endpoints. |
| **March 15, 2027** | Announced Chrome enforcement date | Chrome distrusts ECDSA P-256 CA keys regardless of issuance date; SC-081v3 100d cap and `serverAuth`-only EKU enforced. |

---

## 6. Incremental cost and resource estimate

| Resource | Estimated Incremental Usage | Estimated Incremental Cost |
| --- | --- | --- |
| **Cloudflare D1 (`cflab`) storage** | ~44 observations/day × ~1.5 KB (deduplicated certs/chains) × 180-day retention ≈ **~12 MB steady state** (+ ~100 KB/year daily summaries). | **$0** (well within D1 included 5–10 GB storage and current ~18 MB DB). |
| **Cloudflare D1 reads/writes** | ~250 writes/day on ingestion + ~50 reads/day on daily cron & dashboard views (~9,000 rows/month). | **$0** (negligible fraction of D1 free/paid row allowances). |
| **Cloudflare Workers requests & bundle** | Primary bundle +~36 KiB uncompressed (total 592 KiB / 147.6 KiB gzipped). ~2 requests/day from probe + admin UI views. | **$0** (reuses existing `cflab` Worker and existing daily cron). |
| **Cloudflare Email Sending** | 1 weekly digest/week + rare deduplicated immediate/recovery alerts (0 while notifications remain OFF). | **$0** (reuses existing `EMAIL` binding). |
| **GitHub Actions (`tls-observatory.yml`)** | ~1 min/day × 30 days = **~30 minutes/month** on `ubuntu-24.04`. | **$0** (public repo unlimited / well within included minutes). |
| **External scanning / VM services** | None. | **$0**. |

---

## 7. Deployment and rollback plan

No production deployments, secrets, DNS records, or SSL settings have been modified. Production release follows the mandatory gated CI/CD pipeline (`AGENTS.md`, `docs/CI-CD.md`):

### Pre-release operator steps (require explicit operator approval)
1. Review and merge the branch to `main` once satisfied with local verification.
2. Confirm `CLOUDFLARE_DEPLOY_ENABLED` is enabled when ready for the GitHub Actions release pipeline (`validate` → `migration-gate` → deploy `cflab` → deploy `cflab-analytics` → `verify-production` → `verify-drift`). `migrations/0014_tls_observatory.sql` is classified `additive-safe` and requires no manual migration approval entry.
3. Generate and configure the scoped probe token (outside Git):
   - Cloudflare Worker Secret on `cflab`: `npx wrangler secret put TLS_PROBE_INGEST_TOKEN --config wrangler.jsonc`
   - Matching GitHub Actions Repository Secret: `TLS_PROBE_INGEST_TOKEN`
4. Enable scheduled scanning when ready by setting GitHub Repository Variable `CFLAB_TLS_SCAN_ENABLED=true`.
5. *(Optional)* To allow clicking **Trigger rescan** in the UI to directly invoke `workflow_dispatch`, configure Worker Secrets `TLS_GITHUB_DISPATCH_TOKEN` (fine-grained PAT with `actions:write` on this repo only) and `TLS_GITHUB_REPO` (`hmarquardt/aismallbizguru-cflab`). Without them, rescans queue cleanly with the exact CLI command.
6. *(Optional)* In `/tls-readiness` → **Alerts & Settings**, set recipient email and enable notifications when desired (defaults to OFF).

### Rollback plan
- **Code rollback:** Revert the merge commit on `main` and let `.github/workflows/ci.yml` redeploy both Workers, or follow `docs/CI-CD.md` emergency rollback. All existing routes, tables, backups, analytics, and Bitcoin Signals continue working unchanged.
- **Database rollback:** Because `migrations/0014_tls_observatory.sql` is strictly additive (`tls_*` tables only), rolling back Worker code leaves existing features completely unaffected. If schema reversal is ever required, restore using the pre-migration D1 Time Travel bookmark logged by `scripts/ci/migration-gate.mjs` (`docs/CI-CD.md#d1-recovery`).
- **Disable scheduled probes immediately:** Set GitHub Repository Variable `CFLAB_TLS_SCAN_ENABLED=false` (or unset it).

---

## 8. Operator runbook and failure modes

### Routine operation
- Open **`/tls-readiness`** (linked as **TLS & Cryptographic Readiness** in CFLab header navigation).
- Review the five headline answers on the **Executive Summary** tab.
- Watch the 26 `GTS WE1` endpoints weekly; Cloudflare/Google Trust Services are expected to rotate `WE1` ahead of **2027-03-15**. If any endpoint still chains to `WE1` on our internal target (**2027-02-15**), manually switch its Cloudflare Universal SSL CA (e.g., to Let's Encrypt) via the Cloudflare dashboard — CF Lab never auto-mutates SSL settings.
- A dead or intentionally expired host is **retired through the endpoint lifecycle**, never by acknowledging an alert. See [Endpoint lifecycle management](#9-endpoint-lifecycle-management-retire--pause--reactivate).

### Running a manual local probe
```bash
# Dry-run single host to stdout/file (no API write):
node scripts/tls/probe.mjs --host cflab.aismallbizguru.com --out /tmp/probe.json

# Run full portfolio against CF Lab and submit:
TLS_PROBE_INGEST_TOKEN=... node scripts/tls/probe.mjs \
  --api-url https://cflab.aismallbizguru.com --submit --location operator-mac
```

### Updating verified browser policies
- Provider intelligence entries (`tls_provider_intel`) are informational and **never** change compliance verdicts automatically.
- To update executable compliance rules (e.g., when a new browser deadline is confirmed or Chrome CQRP enters GA), add a new versioned row to `tls_policies` (updating `src/tls/policy.ts` and `src/tls/compliance.ts` with tests) via an additive migration.

### Failure modes and recovery
| Failure Mode | Behavior | Recovery |
| --- | --- | --- |
| `TLS_PROBE_INGEST_TOKEN` missing or mismatched | `/api/tls/*` fails closed (`503` or `401`); no data ingested. | Re-sync secret between Cloudflare Worker Secret and GitHub Actions secret. |
| Transient network/DNS blip on a single scan | Recorded explicitly as `unreachable`; no immediate alert until `failure_streak_threshold` (default 2) consecutive failures. | Resolves automatically on next successful scan. |
| GitHub Actions runner outage (>36h without scan) | Dashboard marks data `stale`; daily Worker cron opens `stale-monitoring` alert. Stale data never silently appears healthy. | Inspect GitHub Actions run logs, re-trigger `workflow_dispatch`, or run `scripts/tls/probe.mjs` locally. |
| Older OpenSSL runner without ML-KEM | Probe records `supports_pq_kex_probe: false`; compliance engine reports `unsupported_by_probe` rather than falsely claiming `classical_only`. | Upgrade runner Node.js to v24+ (OpenSSL 3.5+). |
| MTC handshake capability unavailable | Probe records `supports_mtc_handshake: false`; engine reports `probe_insufficient` (never `noncompliant`). | Extend `scripts/tls/probe.mjs` when an OpenSSL/BoringSSL/Go TLS client supporting `draft-ietf-plants-merkle-tree-certs` reaches production. |
| Backup or Bitcoin Signals interference | Isolated `tls_*` tables with acyclic FKs; daily cron wrapped in independent `.catch()`. | Verified by `npm run test:backup` and `npm test`. |

---

## 9. Endpoint lifecycle management (retire / pause / reactivate)

A probe result is **evidence**, never a decision. An unreachable host stays `active` until an
operator records a lifecycle decision; acknowledging an alert records a note and deliberately
changes nothing about monitoring.

### States

| State | `lifecycle_state` | `monitoring_eligible` | `eligibility_reason` | Scheduled probes | Alert evaluation | Compliance denominators | Actionable reporting |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| Monitored | `active` | 1 | `NULL` | Included | Included | Included | Included |
| Temporarily paused | `paused` | 0 | `monitoring_paused` | Excluded | Excluded | Excluded | Excluded (labelled "Not monitored") |
| Confirmed retirement | `retired` | 0 | `confirmed_retired` | Excluded | Excluded | Excluded | Excluded (labelled "Retired") |

`active = 1` is retained in every state: a retired endpoint stays in the inventory so all
observations, certificates, chains, alerts, acknowledgments, and lifecycle audit rows remain
readable in the drawer and in the JSON/CSV exports.

### API (human administrator session only)

`PATCH /api/admin/tls/endpoints/:id` — the only supported way to change monitoring eligibility:

```json
{ "monitoring_status": "retired", "reason": "Domain intentionally expired 2026-12-05; permanently retired." }
```

* `monitoring_status` ∈ `active` | `paused` | `retired`; `monitoring_eligible` is rejected when combined with it.
* `reason` is **required** (≥ 4 characters, ≤ 500) for every transition and is stored verbatim in the audit trail.
* The response reports `changed`, `monitoring_status`, `alerts_resolved`, `resolved_alert_ids`,
  `recovery_notifications_sent: false`, and `lifecycle_event_id`.
* A notes-only edit (`notes`, or the legacy `active` flag) does not touch monitoring semantics or the audit trail.

Each transition, in one request:

1. resolves the endpoint's `open`/`acknowledged` alerts with
   `resolution_kind = administrative_retirement | monitoring_paused` and an explanatory
   `resolution_note` — **no recovery notification is ever sent** because the TLS condition was
   never proven to have recovered;
2. appends an immutable row to `tls_endpoint_lifecycle_events`
   (`retire` | `pause` | `reactivate` | `rediscovery_preserved`, previous/new state, eligibility,
   reason, alerts resolved, actor id/email, timestamp);
3. rebuilds the current day's `tls_daily_summaries` rollup and re-evaluates alerts, so inventory,
   summary denominators, and alert displays agree immediately.

### Guarantees

* **No silent reactivation.** `POST /api/admin/tls/endpoints` (manual and inventory-discovery
  upserts) preserves an existing `paused`/`retired` state and records a `rediscovery_preserved`
  audit row when a caller explicitly asks for monitoring; only an explicit, reasoned
  `monitoring_status: "active"` reactivates. Probe ingest can register a new hostname but never
  modifies an existing endpoint's lifecycle.
* **No misleading recovery.** Leaving the monitored set is never reported as a recovery: correlated
  incidents whose affected endpoints were administratively excluded shrink or close silently, and
  `tls_alerts.resolution_kind` records why an alert closed (`recovered` vs
  `administrative_retirement` / `monitoring_paused` / `monitoring_disabled`).
* **No counts that flatter the portfolio.** Retired and paused endpoints are absent from
  `GET /api/tls/targets`, `evaluateTlsAlerts`, `summaryView` denominators, `tls_daily_summaries`,
  and the weekly report denominators; both surfaces report them separately
  (`totals.retired_endpoints`, `totals.paused_endpoints`, `excluded`).
* **Acknowledgments stay advisory.** `POST /api/admin/tls/acknowledgments` records a note only; it
  does not stop probes, does not close or suppress an open alert, and does not remove an endpoint
  from any denominator. The drawer labels it "Advisory acknowledgment — does not change monitoring".

### Recorded decision: `karengpt.site`

The operator confirmed on **2026-12-05** that `karengpt.site` was intentionally allowed to expire.
Retirement is applied only through the lifecycle API (`PATCH …/endpoints/:id` with
`monitoring_status: "retired"`) so the decision is verifiable rather than asserted in prose. Once
applied, the endpoint reads `lifecycle_state = 'retired'`, `monitoring_eligible = 0`,
`eligibility_reason = 'confirmed_retired'`, with the operator reason stored in
`tls_endpoint_lifecycle_events` and appended to the endpoint notes (existing notes preserved).
Its historical `ENOTFOUND` observations and the `probe-failure-streak` alert remain readable; the
alert is closed as an administrative retirement, never as a TLS recovery.

> **Verified state — 2026-12-05T16:57Z, production release `09bd721`: retirement is NOT applied.**
> The lifecycle UI and API are deployed and correctly gated (`PATCH …/endpoints/karengpt.site%3A443`
> without a session answers `401 {"code":"unauthorized","message":"Invalid or expired session"}`),
> but the endpoint still reads `lifecycle_state = 'active'`, `monitoring_eligible = 1`,
> `eligibility_reason = 'potentially_retired_asset'`, `lifecycle_changed_at = NULL`,
> `tls_endpoint_lifecycle_events` is empty, both alerts remain `open`
> (`policy-noncompliant`, `probe-failure-streak`), the portfolio denominator is **47**, and
> `tls_notifications` still holds exactly the original `2026-12-05T05:27:03.412Z` alert email.
> Nothing is retired implicitly; the confirmation must still be performed by an authenticated
> administrator (drawer or `PATCH`). If the drawer reports *"Invalid or expired session"*, the
> session lapsed mid-action — sign in again at `/admin/login?next=%2Ftls-readiness` and repeat.
>
> Expected postconditions once applied (all asserted by `test/tls/lifecycle.test.ts`): **46**
> monitored endpoints, `probe-failure-streak` `resolved` with
> `resolution_kind = 'administrative_retirement'` plus an explanatory `resolution_note`, **no new**
> `tls_notifications` row (no misleading recovery), both `ENOTFOUND` observations retained, one
> `retire` audit event carrying the operator reason and email, and the host absent from
> `GET /api/tls/targets`.

Confirm the current state with read-only SQL:

```bash
npx wrangler d1 execute cflab --remote --config wrangler.jsonc --command \
  "SELECT id, lifecycle_state, monitoring_eligible, eligibility_reason, lifecycle_changed_at, lifecycle_changed_by
     FROM tls_endpoints WHERE id = 'karengpt.site:443';"
npx wrangler d1 execute cflab --remote --config wrangler.jsonc --command \
  "SELECT action, previous_lifecycle_state, new_lifecycle_state, reason, alerts_resolved, actor_email, created_at
     FROM tls_endpoint_lifecycle_events ORDER BY created_at DESC LIMIT 5;"
```

The GitHub Pages `CNAME` is left untouched pending separate operator approval (see
[the dangling-domain note](#dangling-github-pages-custom-domain-karengpt)).

### Dangling GitHub Pages custom domain (`karengpt`) — cleaned up 2026-12-05

`repos/hmarquardt/karengpt/pages` had reported `cname: "karengpt.site"`, `https_enforced: true`
and a `CNAME` file containing `karengpt.site` while the domain no longer resolved (NXDOMAIN), and
`https://hmarquardt.github.io/karengpt` returned `301 → https://karengpt.site`. That was a
**dangling, unverified custom-domain configuration**: whoever registered `karengpt.site` next could
point it at GitHub Pages and serve content on it.

With explicit operator authorization the cleanup was performed on 2026-12-05 (commit `f084ba2` on
`hmarquardt/karengpt`; no history rewrite, application code and assets unchanged):

* the Pages custom domain was removed at the settings level (`cname: null`,
  `html_url: https://hmarquardt.github.io/karengpt/`);
* the stale `CNAME` file was deleted from the publishing source (`main`, `/(root)`);
* the app now declares `<link rel="canonical" href="https://hmarquardt.github.io/karengpt/">`, and
  the README records that the former domain must not be re-added without registering and verifying
  it. Every tracked file was inspected: no canonical, Open Graph, manifest, service-worker, or
  redirect reference to `karengpt.site` existed.

Verified after the Pages rebuild of `f084ba2`: `https://hmarquardt.github.io/karengpt/` returns
`HTTP 200` serving the application, `https://hmarquardt.github.io/karengpt` returns
`301 → https://hmarquardt.github.io/karengpt/` (slash normalization only, no expired-domain
redirect), and `karengpt.site` no longer resolves. The domain was **not** re-registered and no
other project was touched.




The observatory dashboard (`src/tls/dashboard.js`) follows [UI-ENGINEERING-STANDARD.md](UI-ENGINEERING-STANDARD.md):

* **Scan schedule single source of truth:** `/api/admin/tls/settings` returns `scan_schedule` (from `tls_settings.scan_schedule` or `DEFAULT_SCAN_SCHEDULE` in `src/tls/policy.ts`, parity-tested against `.github/workflows/tls-observatory.yml` `cron: '23 5 * * *'` = **Daily 05:23 UTC**). The UI contains no hardcoded cron times or workflow names.
* **Compact 7-column Endpoint Inventory:** Replaced the initial 12-column table (299px avg / 390px max desktop rows with character-by-character CA wrapping and clipped operator instructions) with a fixed-proportion 7-column operational table (uniform **54px** desktop rows, `0px` overflow at `1024px–2560px`), correlated incident banner with one-click filtering, optional `All columns` sticky-hostname technical view, accessible slide-over Endpoint Detail Drawer, and compact mobile cards (`<= 768px`).
* **Endpoint lifecycle in the drawer (2026-12-05):** *Confirm retirement*, *Temporarily pause monitoring*, and *Reactivate monitoring* with a required operator reason, an explicit consequence confirmation step, distinct visual treatment for acknowledgment (neutral, advisory only) vs paused (amber) vs retired (slate), an inline lifecycle audit trail, and immediate refresh of inventory, summary denominators, and alert displays. Retired/paused endpoints are labelled **Retired**/**Paused** and read **Not monitored** — never as a live TLS outage — and are filterable from the quick-pill row.

Representative **sanitized** before-and-after screenshots (rendered with synthetic `example-portfolio.com` / `operator@example.com` fixtures — no credentials, personal emails, or private infrastructure exposed):

| View | Capture |
| --- | --- |
| Endpoint Inventory — Before (`1440×900`, 12 cols, 299px avg row) | ![Endpoint Inventory Before](images/tls-observatory/before-endpoints-1440.png) |
| Endpoint Inventory — After (`1440×900`, 7 cols, 54px rows) | ![Endpoint Inventory After](images/tls-observatory/after-endpoints-1440.png) |
| Executive Summary — After (`1440×900`) | ![Executive Summary After](images/tls-observatory/after-overview-1440.png) |
| Endpoint Detail Drawer — After (`1440×900`) | ![Endpoint Detail Drawer After](images/tls-observatory/after-detail-1440.png) |
| Endpoint lifecycle controls — monitored (`1440×900`, sanitized fixture) | ![Lifecycle controls active](images/tls-observatory/after-lifecycle-active-1440.png) |
| Endpoint lifecycle controls — confirmed retirement (`1440×900`, sanitized fixture) | ![Lifecycle controls retired](images/tls-observatory/after-lifecycle-retired-1440.png) |
| Endpoint Inventory Mobile Cards — After (`390×844`) | ![Endpoint Inventory Mobile After](images/tls-observatory/after-endpoints-390.png) |

Lifecycle verification (2026-12-05) was measured in headless Chromium against sanitized synthetic
fixtures (24 endpoints, 24 rows, `example-portfolio.com` / `operator@example.com`): document,
table, and drawer horizontal overflow `0px` at `2560×1440`, `1920×1080`, `1440×900`, `1280×800`,
`1024×768`, `768×1024`, and `390×844`; uniform **54px** compact desktop rows at `≥ 1024px`;
intentional stacked cards at `≤ 768px`; retirement confirmation panel, reason validation, and the
persistent audit trail visually inspected.

---

## Unattended Operational Commissioning Checklist

Automated Vitest coverage (`test/tls/api.test.ts`) verifies multi-day `tls_daily_summaries` accumulation, `stale-monitoring` alert opening after `stale_after_hours`, `summaryView.probe_health.stale === true`, and automatic resolution upon fresh scheduled ingestion. Before declaring live operational commissioning complete, confirm the first unattended scheduled GitHub Actions run (`23 5 * * *` = **05:23 UTC**) and multi-day accumulation with these read-only checks:

```bash
# 1. Confirm an unattended `schedule` run completed successfully
gh run list --workflow tls-observatory.yml --event schedule --limit 5

# 2. Confirm 2+ distinct daily summary rows accumulated in production D1
npx wrangler d1 execute cflab --remote --command \
  "SELECT summary_day, total_eligible, validity_valid, policy_compliant, policy_noncompliant, pq_kex_verified FROM tls_daily_summaries ORDER BY summary_day DESC LIMIT 7;"

# 3. Confirm scheduled trigger recorded and no stale-monitoring alert is open
npx wrangler d1 execute cflab --remote --command \
  "SELECT id, trigger, status, started_at, targets_succeeded, targets_total FROM tls_probe_runs ORDER BY started_at DESC LIMIT 5;"
npx wrangler d1 execute cflab --remote --command \
  "SELECT rule_id, status, severity, first_detected_at, last_seen_at FROM tls_alerts WHERE rule_id = 'stale-monitoring';"
```

