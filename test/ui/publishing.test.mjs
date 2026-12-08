import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { PUBLISHING_SCRIPT, publishingPage } from '../../src/publishing/dashboard.js';
import { classifyMigration } from '../../scripts/ci/migration-gate.mjs';

const ORIGIN = 'http://localhost:8799';
const UI_SOURCE = readFileSync(new URL('../../src/ui.ts', import.meta.url), 'utf8');

function cflabFavicon() {
  const match = /const FAVICON_SVG = ('[^']*');/.exec(UI_SOURCE);
  const svg = new Function(`return ${match[1]}`)();
  return '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'
    + encodeURIComponent(svg).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/'/g, '%27') + '">';
}

function jsonResp(body, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => text,
  };
}

function sampleOverview() {
  return {
    generated_at: '2026-12-07T18:00:00.000Z',
    caller: { email: 'operator@example.test', is_admin: true },
    active_snapshot: {
      id: 'snap-1',
      schema_version: 2,
      registry_revision: '2026-12-07',
      content_sha256: 'a'.repeat(64),
      source_repo: 'example-org/private-registry',
      source_branch: 'main',
      source_commit: 'abcdef1234567890',
      destination_count: 3,
      ingested_by: 'operator@example.test',
      ingested_at: '2026-12-07T18:00:00.000Z',
      is_active: true,
    },
    totals: {
      total_destinations: 3,
      active_editorial: 1,
      active_research: 0,
      active_artifact_library: 0,
      active_applications: 1,
      social_channels: 0,
      internal_infrastructure: 0,
      preview_environments: 0,
      dormant_projects: 0,
      retired_properties: 0,
      unverified_candidates: 1,
      unverified_destinations: 1,
    },
    publication_health: { healthy: 1, stale: 0, failed: 0, unknown: 2, not_applicable: 0, denominator: 3 },
    deployment_health: { observed: 1, with_revision: 1, healthy: 1, failed: 0, unknown: 2, not_applicable: 0, denominator: 3 },
    outstanding_editorial_reviews: {
      observable_destinations: 0,
      total_outstanding: null,
      unknown_destinations: 1,
      note: 'Editorial review queues reside in private source repositories.',
    },
    analytics_coverage: { registered: 1, verified_live: 1, unregistered: 1, not_applicable: 0, unverified: 1 },
    last_run: null,
    recent_runs: [],
    settings: {
      monitoring_enabled: false,
      notifications_enabled: false,
      notification_email: null,
      max_concurrency: 4,
      probe_timeout_ms: 8000,
      max_response_bytes: 262144,
      updated_at: '2026-12-07T00:00:00.000Z',
      updated_by: 'migration',
    },
  };
}

function sampleDestinations() {
  return {
    active_snapshot: sampleOverview().active_snapshot,
    total_registered: 3,
    total_filtered: 3,
    filters_available: {
      brands: ['Example Studio'],
      classifications: ['Active editorial publication', 'Active application', 'Unverified candidate'],
    },
    destinations: [
      {
        id: 'studio-essays',
        name: 'Studio Essays <img src=x onerror=alert(1)>',
        parent_brand: 'Example Studio',
        category: 'editorial_publication',
        lifecycle_status: 'active',
        classification: 'Active editorial publication',
        visibility: 'public',
        canonical_url: 'https://essays.example-portfolio.test/',
        repository: { full_name: 'example-org/essays', default_branch: 'main', visibility: 'private' },
        publishing_mechanism: 'Static generator',
        deployment_platform: 'cloudflare_workers',
        cadence_mode: 'on_demand',
        cadence_schedule: null,
        prep_cadence_mode: 'on_demand',
        prep_cadence_schedule: null,
        analytics: { status: 'registered', site_id: 'as_Example1234', site_slug: 'essays', verified_in_cflab_analytics: true },
        evidence_status: 'verified',
        observation: {
          status: 'healthy',
          observed_at: '2026-12-07T18:00:00.000Z',
          latest_editorial_published_at: '2026-12-05T12:00:00.000Z',
          latest_editorial_title: 'Post-Quantum Ready',
          latest_deployment_at: null,
          latest_deployment_revision: '9b590dd',
          latest_data_refresh_at: null,
          expected_next_publication_at: null,
          expected_next_prep_at: null,
          outstanding_reviews_count: null,
          evidence_summary: 'RSS feed OK (2 items)',
        },
      },
      {
        id: 'unverified-candidate',
        name: 'Unverified Domain',
        parent_brand: 'Example Studio',
        category: 'application',
        lifecycle_status: 'unverified_candidate',
        classification: 'Unverified candidate',
        visibility: 'unverified',
        canonical_url: null,
        repository: null,
        publishing_mechanism: 'Unverified',
        deployment_platform: 'unverified',
        cadence_mode: 'unverified',
        cadence_schedule: null,
        prep_cadence_mode: 'unverified',
        prep_cadence_schedule: null,
        analytics: { status: 'unverified', site_id: null, site_slug: null, verified_in_cflab_analytics: null },
        evidence_status: 'unverified',
        observation: {
          status: 'unknown',
          observed_at: null,
          latest_editorial_published_at: null,
          latest_editorial_title: null,
          latest_deployment_at: null,
          latest_deployment_revision: null,
          latest_data_refresh_at: null,
          expected_next_publication_at: null,
          expected_next_prep_at: null,
          outstanding_reviews_count: null,
          evidence_summary: 'No live observation recorded yet.',
        },
      },
    ],
  };
}

function sampleDetail() {
  return {
    active_snapshot: sampleOverview().active_snapshot,
    summary: sampleDestinations().destinations[0],
    destination: {
      id: 'studio-essays',
      name: 'Studio Essays <img src=x onerror=alert(1)>',
      parent_brand: 'Example Studio',
      category: 'editorial_publication',
      lifecycle_status: 'active',
      classification: 'Active editorial publication',
      visibility: 'public',
      canonical_url: 'https://essays.example-portfolio.test/',
      alternate_urls: [],
      repository: { full_name: 'example-org/essays', default_branch: 'main', visibility: 'private' },
      content_source_paths: ['content/essays/<slug>.md'],
      purpose: 'Technical essays',
      routing_guidance: 'Publish technical essays here.',
      authoring_workflow: 'Write Markdown and validate.',
      validation_commands: ['npm test'],
      publishing_mechanism: 'Static generator',
      deployment_workflow: { platform: 'cloudflare_workers', workflow_path: '.github/workflows/site.yml', gate: 'Manual gate', target: 'essays' },
      approval_requirements: 'Owner editorial approval',
      publishing_cadence: { mode: 'on_demand', schedule: null, expected_interval_hours: null, stale_after_hours: null, notes: null },
      editorial_preparation_cadence: { mode: 'on_demand', schedule: null, timezone: null, notes: null },
      endpoints: { feeds: ['https://essays.example-portfolio.test/feed.xml'], sitemaps: [], version: null, health: null, manifests: [] },
      social_distribution_targets: [],
      analytics: { provider: 'cflab', site_id: 'as_Example1234', site_slug: 'essays', status: 'registered' },
      documentation_refs: [{ title: 'Contract', url: 'https://github.com/example-org/essays/blob/main/README.md', repo_path: 'README.md' }],
      evidence: { status: 'verified', sources: ['repo_docs'], notes: 'Verified fixture.' },
      tags: ['editorial'],
    },
    latest_observation: sampleDestinations().destinations[0].observation,
    observations: [sampleDestinations().destinations[0].observation],
    publication_history: [{ observed_at: '2026-12-07T18:00:00.000Z', published_at: '2026-12-05T12:00:00.000Z', title: 'Post-Quantum Ready', source_type: 'rss_feed' }],
    deployment_history: [{ observed_at: '2026-12-07T18:00:00.000Z', revision: '9b590dd' }],
    distribution_relationships: { targets: [], inbound_sources: [] },
    known_limitations: ['On-demand cadence: quiet periods are normal.'],
  };
}

function mount(fetchHandler, token = 'cflu_test_session') {
  const window = new Window({ url: `${ORIGIN}/publishing` });
  if (token) window.sessionStorage.setItem('cflab_session', token);
  const redirects = [];
  Object.defineProperty(window, 'location', {
    value: {
      href: `${ORIGIN}/publishing`,
      origin: ORIGIN,
      pathname: '/publishing',
      replace: url => redirects.push(url),
    },
    writable: true,
  });
  window.fetch = fetchHandler;
  const html = publishingPage();
  const bodyMatch = /<body>([\s\S]*)<script>/.exec(html);
  window.document.body.innerHTML = bodyMatch[1];
  const fn = new Function(
    'window', 'document', 'sessionStorage', 'location', 'fetch', 'URL', 'URLSearchParams',
    PUBLISHING_SCRIPT,
  );
  fn(window, window.document, window.sessionStorage, window.location, window.fetch, URL, URLSearchParams);
  return { window, redirects };
}

test('migrations/0016_publishing.sql passes CFLab migration gate as additive-safe', () => {
  const sql = readFileSync(new URL('../../migrations/0016_publishing.sql', import.meta.url), 'utf8');
  const res = classifyMigration(sql);
  assert.equal(res.verdict, 'additive-safe', JSON.stringify(res));
});

test('publishing page shell reuses exact CFLab favicon and leaks zero private data or external assets', () => {
  const html = publishingPage();
  assert.ok(html.includes(cflabFavicon()), 'publishingPage must embed byte-identical CFLab favicon');
  assert.equal((html.match(/rel="icon"/g) || []).length, 1);
  assert.equal(/https?:\/\/(?!www\.w3\.org)/.test(html), false, 'shell must not reference external URLs');
  assert.equal(/\son(?:click|load|error|change)=/i.test(html), false, 'no inline event handlers allowed');
  assert.equal(/example-portfolio\.test|operator@example\.test|as_Example1234/i.test(html), false, 'shell must not embed registry data');
});

test('redirects unauthenticated visitors to /admin/login?next=/publishing', () => {
  const { window, redirects } = mount(async () => jsonResp({}, 401), null);
  assert.deepEqual(redirects, ['/admin/login?next=%2Fpublishing']);
  window.close();
});

test('redirects non-admin 403 responses to /account', async () => {
  const { window, redirects } = mount(async () => jsonResp({ error: { code: 'forbidden' } }, 403));
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(redirects, ['/account']);
  window.close();
});

test('renders overview with honest unknown states, escapes XSS in destinations, and supports accessible drawer + keyboard tabs', async () => {
  const { window } = mount(async url => {
    if (String(url).startsWith('/api/admin/publishing/overview')) return jsonResp(sampleOverview());
    if (String(url).startsWith('/api/admin/publishing/destinations/studio-essays')) return jsonResp(sampleDetail());
    if (String(url).startsWith('/api/admin/publishing/destinations')) return jsonResp(sampleDestinations());
    if (String(url).startsWith('/api/admin/publishing/routing')) {
      return jsonResp({
        advisory_notice: 'Routing reference only — never publishes automatically.',
        matches: [{
          id: 'studio-essays',
          name: 'Studio Essays',
          parent_brand: 'Example Studio',
          classification: 'Active editorial publication',
          visibility: 'public',
          canonical_url: 'https://essays.example-portfolio.test/',
          routing_guidance: 'Publish engineering essays here.',
          authoring_workflow: 'Write Markdown.',
          approval_requirements: 'Owner editorial approval',
          tags: ['editorial'],
        }],
        do_not_publish_destinations: [],
      });
    }
    return jsonResp({ runs: [], snapshots: [] });
  });

  await new Promise(r => setTimeout(r, 30));

  // Overview loaded with honest unobservable review state & denominator
  const ovText = window.document.getElementById('overview-body').textContent;
  assert.match(ovText, /Unobservable \(1 unknown\)/);
  assert.match(ovText, /Denominator: 3/);
  assert.equal(window.document.getElementById('who').textContent, 'operator@example.test');

  // Switch to Destinations tab via keyboard ArrowRight
  const ovTab = window.document.getElementById('tabbtn-overview');
  ovTab.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await new Promise(r => setTimeout(r, 30));

  assert.equal(window.document.getElementById('tab-destinations').hidden, false);
  const tbody = window.document.getElementById('dest-tbody');
  // XSS payload must be escaped (zero <img> tags injected!)
  assert.equal(tbody.querySelectorAll('img').length, 0);
  assert.match(tbody.textContent, /Studio Essays <img src=x onerror=alert\(1\)>/);
  // Unknown status clearly rendered
  assert.match(tbody.textContent, /Unknown/);

  // Open detail drawer by clicking row
  const row = tbody.querySelector('tr[data-dest-id="studio-essays"]');
  row.click();
  await new Promise(r => setTimeout(r, 30));
  const drawer = window.document.getElementById('detail-drawer');
  assert.equal(drawer.hidden, false);
  assert.equal(drawer.querySelectorAll('img').length, 0);
  assert.match(drawer.textContent, /Post-Quantum Ready/);
  assert.match(drawer.textContent, /On-demand cadence/);

  // Escape dismisses drawer
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(drawer.hidden, true);

  // Switch to Routing Reference tab
  window.document.getElementById('tabbtn-routing').click();
  await new Promise(r => setTimeout(r, 30));
  assert.match(window.document.getElementById('routing-body').textContent, /never publishes automatically/);

  window.close();
});
