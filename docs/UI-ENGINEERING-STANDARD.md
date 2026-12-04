# CF Lab UI Engineering & Visual Verification Standard

This standard applies to all CF Lab administrative consoles, dashboards, and operational views (`src/console/`, `src/tls/`, `src/bitcoin-signals/`, `analytics-ui/`, and any future modules).

Functional DOM and unit tests are necessary but **never sufficient** for UI work. Every dashboard or presentation change must satisfy the design, density, accessibility, and visual verification requirements below before merge and production release.

---

## 1. Architectural & Design Principles

* **Zero unnecessary dependencies:** Preserve CF Lab's plain HTML/CSS/JavaScript architecture, established light design tokens, inline orange-flask SVG favicon (`FAVICON_SVG` from `src/ui.ts`), and CSP compatibility. Do not introduce frontend frameworks or external CDN assets.
* **Empty-shell security boundary:** Static HTML page shells must never embed live hostnames, private project names, operator emails, credentials, or operational metrics. Load all live data exclusively from authenticated API endpoints.
* **No hardcoded operational metadata:** Do not hardcode cron schedules, workflow filenames, deadlines, or environment-specific URLs in UI templates. Read operational metadata from backend API responses (backed by settings or parity-tested defaults) and use `location.origin` for runtime links/CLI examples.
* **Operations-console hierarchy:** Prioritize scannability, visual hierarchy, consistent spacing, and actionable status over decorative cards, oversized banners, or repeated status pills.
* **Concise display labels with lossless detail:** Shorten verbose machine identifiers in primary tables (e.g., `Google Trust Services LLC WE1` → `GTS WE1`, `cloudflare-workers` → `Cloudflare Workers`, `verified_hybrid_pq` → `Hybrid PQ`) while preserving full verbatim values in accessible `title` attributes, progressive-disclosure detail views, and JSON/CSV exports.
* **Progressive disclosure over table bloat:** Primary operational tables must not embed multi-sentence operator instructions or long stack traces inside rows. Move technical evidence, certificate chains, remediation runbooks, and exception forms into expandable rows or an accessible detail drawer.
* **Honest status semantics:**
  * Separate **current operational failures** from **future policy exposure** and **experimental/probe-limited capabilities** (unobservable or emerging features must never look like outages).
  * Always display explicit **denominators and unknown/unverified counts** alongside percentages.
  * Handle **sparse historical data** honestly (e.g., show a distribution baseline snapshot when `< 2` days exist instead of an empty line chart).
  * Do not present **unconfigured optional actions** (such as one-click dispatch without credentials) as primary active buttons; render an accurate status indicator and documented manual alternative instead.

---

## 2. Measurable Information Density & Layout Targets

| Metric | Target | Notes |
| --- | --- | --- |
| Document horizontal overflow (`scrollWidth - clientWidth`) | **`0px`** at all 7 viewports | Across every tab and panel; never allow page-level horizontal scroll. |
| Primary desktop table overflow (`>= 1024px`) | **`0px`** in default compact mode | Opt-in "All columns" technical views must use contained `.table-wrap` scroll with a sticky first column. |
| Default operational table columns | **5–8 columns** | Group related fields into primary + secondary lines (e.g., Hostname + App, CA + Expiry). |
| Typical desktop table row height | **48–72px** | Never allow 1–2 character vertical wrapping of CAs, providers, dates, or status labels. |
| Tabular alignment | `font-variant-numeric: tabular-nums` | Required on dates, counts, percentages, and durations. |
| Narrow tablet / mobile (`<= 768px`) | Intentional stacked cards (**<= ~160px**) | Do not shrink 7+ column tables into unreadable vertical `<td>` dumps. |

---

## 3. Mandatory Visual Verification Protocol

Before claiming any UI task complete or pushing for release, verify the rendered UI in a real headless browser (e.g., Playwright Chromium) against **realistic production-length data**:

1. **Realistic Data Lengths:** Test with worst-case realistic inputs — long subdomains (`*.workers.dev`), multi-word CA names, multi-application mappings, long remediation strings, empty/null fields, sparse history (1 day), and full-scale row counts (dozens of rows, not 1–2 stub rows).
2. **7-Viewport Responsive Coverage:** Measure and verify every view across:
   * Ultrawide desktop: `2560×1440`
   * Full HD desktop: `1920×1080`
   * Standard laptop: `1440×900`
   * Compact laptop: `1280×800`
   * Small desktop / landscape tablet: `1024×768`
   * Portrait tablet: `768×1024`
   * Mobile: `390×844`
3. **Programmatic Layout Metrics:** Record and verify per viewport and per tab:
   * `document.documentElement.scrollWidth - document.documentElement.clientWidth === 0`
   * Compact desktop table overflow `=== 0`
   * Average and maximum desktop row height within `48–72px`
   * Intentional card layout active at `<= 768px`
4. **Mandatory Visual Screenshot Inspection:** Capture and **visually inspect** screenshots of all changed views across desktop, tablet, and mobile viewports (plus interactive states such as open detail drawers/modals). Fix any clipping, misaligned column headers, orphan wrapped characters, overlapping controls, or `[hidden]` CSS specificity bugs before deploying.
5. **Accessibility & Security Checks:**
   * Semantic landmarks, `<table scope>`, `aria-selected`, `aria-sort`, `aria-expanded`, and `role="dialog"` / `aria-modal="true"` on drawers/modals.
   * Keyboard navigation (tablist arrow keys, `Tab` focus order, `Escape` dismissal with focus restoration, visible `:focus-visible` outlines).
   * Readable color contrast (WCAG AA) and non-color cues (dot + label or icon + text) for every status indicator.
   * Strict HTML escaping of all API-supplied strings (`esc()`) verified by automated XSS tests in `test/ui/`.
   * Preserved exact CFLab favicon and zero leaked inventory data in the static HTML shell.

---

## 4. Public Repository Screenshot Sanitization Rule

This repository is **public**. When preserving before-and-after or documentation screenshots in `docs/images/` or retained CI artifacts:

* **Never** commit screenshots containing real personal email addresses, session tokens, API keys, Cloudflare account/zone IDs, or private/non-public hostnames.
* Generate documentation screenshots from **sanitized, synthetic, realistic-length fixtures** (e.g., `operator@example.com`, `*.example-portfolio.com`, `*.example-tenant.workers.dev`) that faithfully preserve realistic string lengths, counts, and layout behavior without exposing sensitive infrastructure details.
* Visually inspect every committed screenshot prior to `git add` to confirm zero sensitive information appears.
