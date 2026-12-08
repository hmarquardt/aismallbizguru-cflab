import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Window } from 'happy-dom';
import { PUBLISHING_SCRIPT, publishingPage } from '../../src/publishing/dashboard.js';
import { classifyMigration } from '../../scripts/ci/migration-gate.mjs';

const execFile = promisify(execFileCb);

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

function buildLargeSyntheticRegistry(count = 47) {
  const destinations = [];
  for (let i = 1; i <= count; i += 1) {
    const slug = `ui-synthetic-${String(i).padStart(2, '0')}`;
    destinations.push({
      id: slug,
      name: `Synthetic Destination ${i}`,
      parent_brand: 'Example Studio',
      category: 'editorial_publication',
      lifecycle_status: 'active',
      classification: 'Active editorial publication',
      visibility: 'public',
      canonical_url: `https://${slug}.example-portfolio.test/`,
      alternate_urls: [],
      repository: { full_name: `example-org/${slug}`, default_branch: 'main', visibility: 'public' },
      content_source_paths: [`content/${slug}/<slug>.md`, `templates/${slug}/page.html`],
      purpose: `Synthetic destination ${i} for browser and CLI large-snapshot (> 100 KiB) ingestion testing.`,
      routing_guidance: `Publish synthetic track ${i} posts in example-org/${slug} through the repository's reviewed workflow and never bypass deployment gates.`,
      authoring_workflow: `Author Markdown in content/${slug}/, run local tests and validation checks, open a pull request, and deploy only after approval.`,
      validation_commands: [`npm test -- --target ${slug}`, `npm run check -- --dest ${slug}`],
      publishing_mechanism: 'Static generator deployed via gated workflow',
      deployment_workflow: { platform: 'cloudflare_workers', workflow_path: '.github/workflows/site.yml', gate: 'Manual production gate', target: slug },
      approval_requirements: 'Owner editorial approval',
      publishing_cadence: { mode: 'on_demand', schedule: null, expected_interval_hours: null, stale_after_hours: null, notes: 'On-demand cadence for synthetic destination.' },
      editorial_preparation_cadence: { mode: 'on_demand', schedule: null, timezone: null, notes: null },
      endpoints: {
        feeds: [`https://${slug}.example-portfolio.test/feed.xml`],
        sitemaps: [`https://${slug}.example-portfolio.test/sitemap.xml`],
        version: `https://${slug}.example-portfolio.test/version.json`,
        health: null,
        manifests: [],
      },
      social_distribution_targets: [],
      analytics: { provider: 'cflab', site_id: 'as_Example1234', site_slug: slug, status: 'registered' },
      documentation_refs: [{ title: `${slug} contract`, url: `https://github.com/example-org/${slug}/blob/main/README.md`, repo_path: 'README.md' }],
      evidence: { status: 'verified', sources: ['repo_docs', 'live_http'], notes: `Synthetic verification note for ${slug}.` },
      tags: ['synthetic', 'large-snapshot'],
    });
  }
  return {
    schema_version: 2,
    schema_ref: 'schemas/publishing-registry.schema.json',
    registry_revision: '2026-12-08',
    owner: 'Example Operator',
    scope: 'Synthetic 47-destination registry fixture (> 100 KiB) for browser & CLI regression tests.',
    policy: {
      coordination_not_replacement: true,
      automatic_social_posting: false,
      registry_grants_publish_authority: false,
    },
    destinations,
  };
}

test('browser snapshot form submits > 100 KiB 47-destination JSON and surfaces actionable 413 errors', async () => {
  const largeDoc = buildLargeSyntheticRegistry(47);
  const prettyJson = JSON.stringify(largeDoc, null, 2);
  assert.ok(Buffer.byteLength(prettyJson, 'utf8') > 110 * 1024);

  const capturedPosts = [];
  let rejectOversized = false;

  const { window } = mount(async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('/api/admin/publishing/snapshot') && init.method === 'POST') {
      const bodyStr = String(init.body || '');
      capturedPosts.push({ headers: init.headers, byteLength: Buffer.byteLength(bodyStr, 'utf8'), parsed: JSON.parse(bodyStr) });
      if (rejectOversized) {
        return jsonResp({
          error: {
            code: 'body_too_large',
            message: 'Publishing registry snapshot exceeds the 256 KiB request body limit. Minify the JSON or remove non-registry data before retrying.',
          },
        }, 413);
      }
      return jsonResp({
        snapshot: {
          id: 'snap-47',
          destination_count: 47,
          content_sha256: 'b'.repeat(64),
        },
        deduplicated: false,
      }, 201);
    }
    if (u.startsWith('/api/admin/publishing/overview')) return jsonResp(sampleOverview());
    if (u.startsWith('/api/admin/publishing/destinations')) return jsonResp(sampleDestinations());
    return jsonResp({ runs: [], snapshots: [] });
  });

  await new Promise(r => setTimeout(r, 30));
  window.document.getElementById('tabbtn-monitoring').click();
  await new Promise(r => setTimeout(r, 30));

  window.document.getElementById('s-repo').value = 'example-org/private-registry';
  window.document.getElementById('s-branch').value = 'main';
  window.document.getElementById('s-commit').value = '0aa204b5794f8cad9a746f180a3a6636386d77df';
  window.document.getElementById('s-json').value = prettyJson;

  const form = window.document.getElementById('snap-form');
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 40));

  assert.equal(capturedPosts.length, 1);
  assert.ok(capturedPosts[0].byteLength > 95 * 1024, `expected serialized browser POST > 95 KiB, got ${capturedPosts[0].byteLength}`);
  assert.ok(capturedPosts[0].byteLength < 256 * 1024);
  assert.equal(capturedPosts[0].parsed.document.destinations.length, 47);
  assert.equal(capturedPosts[0].headers.Authorization, 'Bearer cflu_test_session');

  // Verify 413 error surfaces the actionable 256 KiB message in the browser form
  rejectOversized = true;
  window.document.getElementById('s-repo').value = 'example-org/private-registry';
  window.document.getElementById('s-branch').value = 'main';
  window.document.getElementById('s-commit').value = '0aa204b5794f8cad9a746f180a3a6636386d77df';
  window.document.getElementById('s-json').value = prettyJson;
  window.document.getElementById('snap-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 40));
  const errMsg = window.document.getElementById('snap-msg');
  assert.match(errMsg.className, /msg-error/);
  assert.match(errMsg.textContent, /256 KiB/);

  window.close();
});

test('CLI sync-snapshot.mjs ingests > 100 KiB 47-destination snapshot idempotently without exposing token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cflab-pub-cli-'));
  const registryPath = join(dir, 'registry-47.json');
  const oversizedPath = join(dir, 'registry-oversized.json');
  const largeDoc = buildLargeSyntheticRegistry(47);
  writeFileSync(registryPath, JSON.stringify(largeDoc, null, 2));
  writeFileSync(oversizedPath, JSON.stringify({ ...largeDoc, scope: 'x'.repeat(260 * 1024) }));

  const secretToken = 'cflu_secret_cli_test_token_never_print_1234567890';
  const seenDigests = new Set();
  let lastByteLength = 0;

  const server = http.createServer((req, res) => {
    if (req.url !== '/api/admin/publishing/snapshot' || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${secretToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid or expired session' } }));
      return;
    }
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total <= 256 * 1024) chunks.push(chunk);
    });
    req.on('end', () => {
      if (total > 256 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            code: 'body_too_large',
            message: 'Publishing registry snapshot exceeds the 256 KiB request body limit. Minify the JSON or remove non-registry data before retrying.',
          },
        }));
        return;
      }
      lastByteLength = total;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const dedup = seenDigests.has(body.expected_sha256);
      seenDigests.add(body.expected_sha256);
      res.writeHead(dedup ? 200 : 201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        snapshot: {
          id: 'snap-cli-47',
          destination_count: body.document.destinations.length,
          content_sha256: body.expected_sha256,
        },
        deduplicated: dedup,
      }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const scriptPath = fileURLToPath(new URL('../../scripts/publishing/sync-snapshot.mjs', import.meta.url));

  try {
    // 1. Initial import (HTTP 201)
    const { stdout: out1, stderr: err1 } = await execFile(process.execPath, [
      scriptPath,
      '--file', registryPath,
      '--repo', 'example-org/private-registry',
      '--branch', 'main',
      '--commit', '0aa204b5794f8cad9a746f180a3a6636386d77df',
      '--api-url', `http://127.0.0.1:${port}`,
    ], { env: { ...process.env, CFLAB_ADMIN_SESSION: secretToken }, encoding: 'utf8' });

    assert.ok(lastByteLength > 95 * 1024, `expected CLI POST > 95 KiB, got ${lastByteLength}`);
    assert.match(out1, /HTTP 201/);
    assert.match(out1, /"destinations": 47/);
    assert.equal(out1.includes(secretToken), false, 'CLI must never print session token');
    assert.equal(err1.includes(secretToken), false, 'CLI must never print session token to stderr');

    // 2. Idempotent reimport (HTTP 200 deduplicated)
    const { stdout: out2, stderr: err2 } = await execFile(process.execPath, [
      scriptPath,
      '--file', registryPath,
      '--repo', 'example-org/private-registry',
      '--branch', 'main',
      '--commit', '0aa204b5794f8cad9a746f180a3a6636386d77df',
      '--api-url', `http://127.0.0.1:${port}`,
    ], { env: { ...process.env, CFLAB_ADMIN_SESSION: secretToken }, encoding: 'utf8' });

    assert.match(out2, /HTTP 200/);
    assert.match(out2, /"deduplicated":true/);
    assert.equal(out2.includes(secretToken), false);
    assert.equal(err2.includes(secretToken), false);

    // 3. Oversized (> 256 KiB) payload fails with actionable 413 message
    let failed = false;
    try {
      await execFile(process.execPath, [
        scriptPath,
        '--file', oversizedPath,
        '--repo', 'example-org/private-registry',
        '--branch', 'main',
        '--commit', '0aa204b5794f8cad9a746f180a3a6636386d77df',
        '--api-url', `http://127.0.0.1:${port}`,
      ], { env: { ...process.env, CFLAB_ADMIN_SESSION: secretToken }, encoding: 'utf8' });
    } catch (err) {
      failed = true;
      const stderr = String(err.stderr || '');
      assert.match(stderr, /HTTP 413/);
      assert.match(stderr, /256 KiB/);
      assert.equal(stderr.includes(secretToken), false);
    }
    assert.equal(failed, true, 'expected oversized CLI upload to fail with 413');

    // Verify canonical SHA-256 format from output
    const digestMatch = /"content_sha256": "([a-f0-9]{64})"/.exec(out1);
    assert.ok(digestMatch, 'expected 64-char sha256 digest in CLI output');
    assert.ok(createHash('sha256').digest('hex').length === 64);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('monitoring runs table, overview outcomes, and run completion toast expose targets_not_applicable and reconcile to total', async () => {
  const sampleRun = {
    id: 'run-47',
    trigger: 'manual',
    started_at: '2026-12-08T14:51:00.000Z',
    finished_at: '2026-12-08T14:51:09.000Z',
    status: 'partial',
    targets_total: 47,
    targets_probed: 24,
    targets_healthy: 17,
    targets_stale: 0,
    targets_failed: 4,
    targets_unknown: 12,
    targets_not_applicable: 14,
    triggered_by: 'operator@example.test',
    notes: 'Full allowlisted portfolio run',
  };
  assert.equal(
    sampleRun.targets_healthy
      + sampleRun.targets_stale
      + sampleRun.targets_failed
      + sampleRun.targets_unknown
      + sampleRun.targets_not_applicable,
    sampleRun.targets_total,
  );

  const overviewWithRun = { ...sampleOverview(), last_run: sampleRun, recent_runs: [sampleRun] };
  const { window } = mount(async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('/api/admin/publishing/overview')) return jsonResp(overviewWithRun);
    if (u.startsWith('/api/admin/publishing/runs')) return jsonResp({ runs: [sampleRun] });
    if (u.startsWith('/api/admin/publishing/snapshots')) return jsonResp({ snapshots: [overviewWithRun.active_snapshot] });
    if (u.startsWith('/api/admin/publishing/monitor/run') && init.method === 'POST') {
      return jsonResp({ run: sampleRun, observations_recorded: 47 });
    }
    return jsonResp(sampleDestinations());
  });

  await new Promise(r => setTimeout(r, 30));

  // Overview card includes N/A count so all 47 destinations reconcile visibly
  const ovText = window.document.getElementById('overview-body').textContent;
  assert.match(ovText, /17 ok · 0 stale · 4 fail · 12 unk · 14 N\/A/);

  // Monitoring tab recent runs table includes N/A header and reconciling row counts
  window.document.getElementById('tabbtn-monitoring').click();
  await new Promise(r => setTimeout(r, 30));
  const monitoringBody = window.document.getElementById('monitoring-body');
  const headers = [...monitoringBody.querySelectorAll('table thead th')].map(th => th.textContent.trim());
  assert.ok(headers.includes('N/A'), `expected N/A column in headers: ${JSON.stringify(headers)}`);
  const firstRowCells = [...monitoringBody.querySelectorAll('table tbody tr:first-child td')].map(td => td.textContent.trim());
  assert.equal(firstRowCells[3], '24/47');
  assert.equal(firstRowCells[4], '17');
  assert.equal(firstRowCells[5], '0');
  assert.equal(firstRowCells[6], '4');
  assert.equal(firstRowCells[7], '12');
  assert.equal(firstRowCells[8], '14');
  const rowSum = Number(firstRowCells[4]) + Number(firstRowCells[5]) + Number(firstRowCells[6]) + Number(firstRowCells[7]) + Number(firstRowCells[8]);
  assert.equal(rowSum, 47);

  // Manual run completion message includes targets_not_applicable and probed/total
  window.document.getElementById('btn-run-monitor').click();
  await new Promise(r => setTimeout(r, 40));
  const toast = window.document.getElementById('global-msg').textContent;
  assert.match(toast, /17 healthy, 0 stale, 4 failed, 12 unknown, 14 not applicable \(24\/47 probed\)/);

  window.close();
});
