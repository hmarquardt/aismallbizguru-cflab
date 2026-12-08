import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import production from '../../src/index';
import { createSession } from '../../src/auth/human';
import type { Bindings } from '../../src/types';
import {
  classifyDestinationObservation,
  probeAllowedUrl,
  runPublishingDailyMaintenance,
  runPublishingMonitor,
  type FetchLike,
} from '../../src/publishing/monitor';
import { computeRegistryDigest } from '../../src/publishing/schema';
import type { RegistryDestination, RegistryDocument } from '../../src/publishing/types';

const bindings = env as unknown as Bindings & {
  TEST_MIGRATIONS: { name: string; queries: string[] }[];
};

function makeDestination(overrides: Partial<RegistryDestination> & { id: string; name: string }): RegistryDestination {
  return {
    parent_brand: 'Example Studio',
    category: 'editorial_publication',
    lifecycle_status: 'active',
    classification: 'Active editorial publication',
    visibility: 'public',
    canonical_url: `https://${overrides.id}.example-portfolio.test/`,
    alternate_urls: [],
    repository: { full_name: `example-org/${overrides.id}`, default_branch: 'main', visibility: 'public' },
    content_source_paths: ['content/posts/<slug>.md'],
    purpose: 'Synthetic editorial stream for testing',
    routing_guidance: 'Publish engineering essays and technical walkthroughs here.',
    authoring_workflow: 'Author Markdown, validate locally, merge to main after review.',
    validation_commands: ['npm test'],
    publishing_mechanism: 'Static generator deployed via gated workflow',
    deployment_workflow: {
      platform: 'cloudflare_workers',
      workflow_path: '.github/workflows/site.yml',
      gate: 'Manual production gate',
      target: overrides.id,
    },
    approval_requirements: 'Owner editorial approval',
    publishing_cadence: {
      mode: 'on_demand',
      schedule: null,
      expected_interval_hours: null,
      stale_after_hours: null,
      notes: 'On-demand cadence',
    },
    editorial_preparation_cadence: {
      mode: 'on_demand',
      schedule: null,
      timezone: null,
      notes: null,
    },
    endpoints: {
      feeds: [`https://${overrides.id}.example-portfolio.test/feed.xml`],
      sitemaps: [`https://${overrides.id}.example-portfolio.test/sitemap.xml`],
      version: `https://${overrides.id}.example-portfolio.test/version.json`,
      health: null,
      manifests: [],
    },
    social_distribution_targets: [],
    analytics: {
      provider: 'cflab',
      site_id: 'as_ExampleSiteId1234',
      site_slug: overrides.id,
      status: 'registered',
    },
    documentation_refs: [
      { title: 'Publishing contract', url: `https://github.com/example-org/${overrides.id}/blob/main/README.md`, repo_path: 'README.md' },
    ],
    evidence: {
      status: 'verified',
      sources: ['repo_docs', 'live_http'],
      notes: 'Verified synthetic fixture.',
    },
    tags: ['editorial', 'engineering'],
    ...overrides,
  };
}

function sampleRegistry(): RegistryDocument {
  const social = makeDestination({
    id: 'studio-x',
    name: 'Example Studio X',
    category: 'social_channel',
    classification: 'Social distribution channel',
    canonical_url: 'https://x.com/examplestudio',
    repository: null,
    content_source_paths: [],
    validation_commands: [],
    deployment_workflow: { platform: 'manual_external', workflow_path: null, gate: 'Manual posting only', target: null },
    endpoints: { feeds: [], sitemaps: [], version: null, health: null, manifests: [] },
    analytics: { provider: 'none', site_id: null, site_slug: null, status: 'not_applicable' },
    tags: ['social', 'manual'],
  });
  const onDemand = makeDestination({
    id: 'studio-essays',
    name: 'Studio Essays',
    social_distribution_targets: ['studio-x'],
  });
  const weekly = makeDestination({
    id: 'weekly-digest',
    name: 'Weekly Digest',
    publishing_cadence: {
      mode: 'scheduled',
      schedule: 'Weekly on Mondays',
      expected_interval_hours: 168,
      stale_after_hours: 240,
      notes: null,
    },
    editorial_preparation_cadence: {
      mode: 'scheduled',
      schedule: 'Monday 08:00 prep',
      timezone: 'America/Chicago',
      notes: null,
    },
    endpoints: {
      feeds: ['https://weekly-digest.example-portfolio.test/feed.xml'],
      sitemaps: [],
      version: null,
      health: null,
      manifests: [],
    },
  });
  const deployOnly = makeDestination({
    id: 'studio-app',
    name: 'Studio Web App',
    category: 'application',
    classification: 'Active application',
    endpoints: {
      feeds: [],
      sitemaps: ['https://studio-app.example-portfolio.test/sitemap.xml'],
      version: 'https://studio-app.example-portfolio.test/version.json',
      health: 'https://studio-app.example-portfolio.test/api/health',
      manifests: [],
    },
    tags: ['application'],
  });
  const unobservable = makeDestination({
    id: 'quiet-candidate',
    name: 'Unverified Candidate',
    category: 'application',
    lifecycle_status: 'unverified_candidate',
    classification: 'Unverified candidate',
    visibility: 'unverified',
    canonical_url: null,
    repository: null,
    content_source_paths: [],
    validation_commands: [],
    deployment_workflow: { platform: 'unverified', workflow_path: null, gate: 'unverified', target: null },
    publishing_cadence: { mode: 'unverified', schedule: null, expected_interval_hours: null, stale_after_hours: null, notes: null },
    endpoints: { feeds: [], sitemaps: [], version: null, health: null, manifests: [] },
    analytics: { provider: 'unverified', site_id: null, site_slug: null, status: 'unverified' },
    evidence: { status: 'unverified', sources: ['unverified'], notes: null },
    tags: ['candidate'],
  });
  const retired = makeDestination({
    id: 'retired-site',
    name: 'Retired Site',
    category: 'application',
    lifecycle_status: 'retired',
    classification: 'Retired property',
    deployment_workflow: { platform: 'none', workflow_path: null, gate: 'Do not publish', target: null },
    publishing_cadence: { mode: 'none', schedule: null, expected_interval_hours: null, stale_after_hours: null, notes: null },
    endpoints: { feeds: [], sitemaps: [], version: null, health: null, manifests: [] },
    analytics: { provider: 'none', site_id: null, site_slug: null, status: 'not_applicable' },
    tags: ['retired'],
  });
  return {
    schema_version: 2,
    schema_ref: 'schemas/publishing-registry.schema.json',
    registry_revision: '2026-12-07',
    owner: 'Example Operator',
    scope: 'Synthetic publishing registry fixture for automated CFLab tests.',
    policy: {
      coordination_not_replacement: true,
      automatic_social_posting: false,
      registry_grants_publish_authority: false,
    },
    destinations: [onDemand, weekly, deployOnly, social, unobservable, retired],
  };
}

let adminToken = '';
let memberToken = '';

async function req(path: string, opts: { method?: string; token?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  return production.fetch(
    new Request(`https://cflab.example.test${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    bindings,
  );
}

beforeAll(async () => {
  await applyD1Migrations(bindings.DB, bindings.TEST_MIGRATIONS);
  const now = '2026-12-07T00:00:00.000Z';
  await bindings.DB.prepare(
    'INSERT OR IGNORE INTO users (id, email, password_hash, is_admin, active, created_at, updated_at) VALUES (?, ?, NULL, 1, 1, ?, ?)',
  ).bind('u-pub-admin', 'pub-admin@example.test', now, now).run();
  await bindings.DB.prepare(
    'INSERT OR IGNORE INTO users (id, email, password_hash, is_admin, active, created_at, updated_at) VALUES (?, ?, NULL, 0, 1, ?, ?)',
  ).bind('u-pub-member', 'pub-member@example.test', now, now).run();

  adminToken = (await createSession(bindings, 'u-pub-admin')).token;
  memberToken = (await createSession(bindings, 'u-pub-member')).token;
});

describe('CFLab Publishing Console API, auth boundaries, and schema enforcement', () => {
  it('serves an empty-shell /publishing HTML page with zero leaked registry data', async () => {
    const res = await req('/publishing');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Publishing Operations Console');
    expect(html).toContain('data:image/svg+xml,');
    expect(html).not.toContain('studio-essays.example-portfolio.test');
    expect(html).not.toContain('example-org/studio-essays');
    expect(html).not.toContain('pub-admin@example.test');
  });

  it('rejects unauthenticated, non-admin, and machine-token requests across all admin routes', async () => {
    const routes: [string, string][] = [
      ['GET', '/api/admin/publishing/overview'],
      ['GET', '/api/admin/publishing/destinations'],
      ['GET', '/api/admin/publishing/destinations/studio-essays'],
      ['GET', '/api/admin/publishing/routing'],
      ['GET', '/api/admin/publishing/snapshots'],
      ['GET', '/api/admin/publishing/runs'],
      ['GET', '/api/admin/publishing/settings'],
      ['POST', '/api/admin/publishing/snapshot'],
      ['POST', '/api/admin/publishing/monitor/run'],
      ['PATCH', '/api/admin/publishing/settings'],
    ];
    for (const [method, path] of routes) {
      const anon = await req(path, { method });
      expect(anon.status, `${method} ${path} anon`).toBe(401);

      const machine = await req(path, { method, token: 'cfl_fake_machine_token_1234567890' });
      expect(machine.status, `${method} ${path} machine`).toBe(401);

      const nonAdmin = await req(path, { method, token: memberToken });
      expect(nonAdmin.status, `${method} ${path} member`).toBe(403);
    }
  });

  it('rejects invalid snapshots, digest mismatches, dynamic keys, and secret-like fields', async () => {
    const doc = sampleRegistry();
    // Digest mismatch
    const badDigest = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: {
        source_repo: 'example-org/registry',
        source_branch: 'main',
        source_commit: 'abcdef1',
        expected_sha256: '0'.repeat(64),
        document: doc,
      },
    });
    expect(badDigest.status).toBe(400);
    expect((await badDigest.json() as { error: { code: string } }).error.code).toBe('digest_mismatch');

    // Dynamic operational field rejected
    const withDynamic = JSON.parse(JSON.stringify(doc));
    withDynamic.destinations[0].last_verified_at = '2026-12-07T00:00:00Z';
    const dynRes = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: { source_repo: 'example-org/registry', source_branch: 'main', source_commit: 'abcdef1', document: withDynamic },
    });
    expect(dynRes.status).toBe(400);

    // Secret-like field rejected
    const withSecret = JSON.parse(JSON.stringify(doc));
    withSecret.destinations[0].api_token = 'not-real';
    const secRes = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: { source_repo: 'example-org/registry', source_branch: 'main', source_commit: 'abcdef1', document: withSecret },
    });
    expect(secRes.status).toBe(400);
  });

  it('ingests a reviewed snapshot with digest verification and serves overview, inventory, detail, and routing', async () => {
    const doc = sampleRegistry();
    const digest = await computeRegistryDigest(doc);

    const res1 = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: {
        source_repo: 'example-org/registry',
        source_branch: 'main',
        source_commit: '1234567890abcdef1234567890abcdef12345678',
        expected_sha256: digest,
        document: doc,
      },
    });
    expect(res1.status).toBe(201);
    const body1 = await res1.json() as { snapshot: { content_sha256: string; destination_count: number }; deduplicated: boolean };
    expect(body1.snapshot.content_sha256).toBe(digest);
    expect(body1.snapshot.destination_count).toBe(6);
    expect(body1.deduplicated).toBe(false);

    // Re-ingesting identical digest is idempotent
    const res2 = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: {
        source_repo: 'example-org/registry',
        source_branch: 'main',
        source_commit: '1234567890abcdef1234567890abcdef12345678',
        expected_sha256: digest,
        document: doc,
      },
    });
    expect(res2.status).toBe(200);
    expect((await res2.json() as { deduplicated: boolean }).deduplicated).toBe(true);

    // Overview counts and honest unobservable editorial reviews
    const ovRes = await req('/api/admin/publishing/overview', { token: adminToken });
    expect(ovRes.status).toBe(200);
    const ov = await ovRes.json() as {
      totals: { total_destinations: number; active_editorial: number; unverified_destinations: number };
      outstanding_editorial_reviews: { total_outstanding: number | null; unknown_destinations: number };
      settings: { notifications_enabled: boolean; monitoring_enabled: boolean };
    };
    expect(ov.totals.total_destinations).toBe(6);
    expect(ov.totals.active_editorial).toBe(2);
    expect(ov.totals.unverified_destinations).toBe(1);
    expect(ov.outstanding_editorial_reviews.total_outstanding).toBeNull();
    expect(ov.outstanding_editorial_reviews.unknown_destinations).toBe(2);
    expect(ov.settings.notifications_enabled).toBe(false);
    expect(ov.settings.monitoring_enabled).toBe(false);

    // Filtered inventory
    const listRes = await req('/api/admin/publishing/destinations?q=weekly', { token: adminToken });
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as { total_filtered: number; destinations: { id: string }[] };
    expect(list.total_filtered).toBe(1);
    expect(list.destinations[0]!.id).toBe('weekly-digest');

    // Detail view with distribution relationships and limitations
    const detRes = await req('/api/admin/publishing/destinations/studio-essays', { token: adminToken });
    expect(detRes.status).toBe(200);
    const det = await detRes.json() as {
      destination: { id: string };
      distribution_relationships: { targets: { id: string; manual_only: boolean }[] };
      known_limitations: string[];
    };
    expect(det.destination.id).toBe('studio-essays');
    expect(det.distribution_relationships.targets).toHaveLength(1);
    expect(det.distribution_relationships.targets[0]!.manual_only).toBe(true);
    expect(det.known_limitations.some(l => l.includes('On-demand'))).toBe(true);

    // Routing reference excludes retired/candidate from active recommendations
    const routeRes = await req('/api/admin/publishing/routing?q=engineering', { token: adminToken });
    expect(routeRes.status).toBe(200);
    const route = await routeRes.json() as {
      advisory_notice: string;
      matches: { id: string }[];
      do_not_publish_destinations: { id: string }[];
    };
    expect(route.advisory_notice).toContain('never publishes');
    expect(route.matches.some(m => m.id === 'studio-essays')).toBe(true);
    expect(route.do_not_publish_destinations.some(d => d.id === 'retired-site')).toBe(true);
  });

  it('rejects arbitrary URLs in monitor/run and keeps notifications disabled by policy', async () => {
    const ssrfAttempt = await req('/api/admin/publishing/monitor/run', {
      method: 'POST',
      token: adminToken,
      body: { url: 'http://169.254.169.254/latest/meta-data/' },
    });
    expect(ssrfAttempt.status).toBe(400);
    expect((await ssrfAttempt.json() as { error: { code: string } }).error.code).toBe('arbitrary_url_forbidden');

    const notifAttempt = await req('/api/admin/publishing/settings', {
      method: 'PATCH',
      token: adminToken,
      body: { notifications_enabled: true },
    });
    expect(notifAttempt.status).toBe(400);
    expect((await notifAttempt.json() as { error: { code: string } }).error.code).toBe('notifications_disabled_by_policy');
  });
});

describe('Phase 4 read-only operational monitoring: allowlist, SSRF, timeouts, staleness, and unknowns', () => {
  it('blocks non-allowlisted URLs, cross-origin redirects, private redirects, timeouts, and oversize payloads', async () => {
    const dest = sampleRegistry().destinations[0]!;
    const noopFetch: FetchLike = async () => new Response('should not be called');

    // Non-allowlisted URL rejected without fetching
    const notAllowed = await probeAllowedUrl('https://evil.example.net/feed.xml', 'rss_feed', dest, {
      timeoutMs: 2000,
      maxBytes: 1024,
      fetchImpl: noopFetch,
    });
    expect(notAllowed.ok).toBe(false);
    expect(notAllowed.error_code).toBe('url_not_allowlisted');

    // Redirect to private IP blocked
    const ssrfRedirect: FetchLike = async () => new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1/admin' },
    });
    const blockedPrivate = await probeAllowedUrl(dest.endpoints.feeds[0]!, 'rss_feed', dest, {
      timeoutMs: 2000,
      maxBytes: 1024,
      fetchImpl: ssrfRedirect,
    });
    expect(blockedPrivate.ok).toBe(false);
    expect(blockedPrivate.error_code).toBe('redirect_blocked_ssrf');

    // Cross-origin redirect outside declared destination origins blocked
    const crossOrigin: FetchLike = async () => new Response(null, {
      status: 301,
      headers: { location: 'https://other-host.example.com/feed.xml' },
    });
    const blockedCross = await probeAllowedUrl(dest.endpoints.feeds[0]!, 'rss_feed', dest, {
      timeoutMs: 2000,
      maxBytes: 1024,
      fetchImpl: crossOrigin,
    });
    expect(blockedCross.ok).toBe(false);
    expect(blockedCross.error_code).toBe('redirect_outside_allowlist');

    // Timeout handled cleanly
    const hangingFetch: FetchLike = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('timeout');
        err.name = 'AbortError';
        reject(err);
      });
    });
    const timedOut = await probeAllowedUrl(dest.endpoints.feeds[0]!, 'rss_feed', dest, {
      timeoutMs: 40,
      maxBytes: 1024,
      fetchImpl: hangingFetch,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error_code).toBe('probe_timeout');

    // Oversize response safely truncated without OOM
    const hugeBody = `<?xml version="1.0"?><rss><channel><item><title>Big</title><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>${'x'.repeat(20_000)}`;
    const hugeFetch: FetchLike = async () => new Response(hugeBody, { status: 200 });
    const bounded = await probeAllowedUrl(dest.endpoints.feeds[0]!, 'rss_feed', dest, {
      timeoutMs: 2000,
      maxBytes: 512,
      fetchImpl: hugeFetch,
    });
    expect(bounded.ok).toBe(true);
    expect(bounded.truncated).toBe(true);
  });

  it('enforces honest staleness, quiet on-demand tolerance, deployment vs publication split, and unavailable-feed semantics', () => {
    const now = new Date('2026-12-08T00:00:00.000Z');
    const doc = sampleRegistry();
    const [onDemand, weekly, deployOnly, social, unobservable, retired] = doc.destinations;

    // 1. On-demand publication quiet for 180 days is STILL healthy (never overdue!)
    const quietOnDemand = classifyDestinationObservation(
      onDemand!,
      [{
        url: onDemand!.endpoints.feeds[0]!,
        source_type: 'rss_feed',
        ok: true,
        http_status: 200,
        duration_ms: 25,
        error_code: null,
        truncated: false,
        editorial_published_at: '2026-06-01T12:00:00.000Z',
        editorial_title: 'Quiet Essay',
        editorial_url: 'https://studio-essays.example-portfolio.test/quiet/',
        deployment_revision: null,
        deployment_at: null,
        data_refresh_at: null,
        item_count: 1,
        detail: 'RSS feed OK (1 item)',
      }],
      now,
    );
    expect(quietOnDemand.status).toBe('healthy');
    expect(quietOnDemand.latest_editorial_published_at).toBe('2026-06-01T12:00:00.000Z');
    expect(quietOnDemand.latest_deployment_revision).toBeNull();

    // 2. Scheduled weekly publication older than 240h IS stale
    const staleWeekly = classifyDestinationObservation(
      weekly!,
      [{
        url: weekly!.endpoints.feeds[0]!,
        source_type: 'rss_feed',
        ok: true,
        http_status: 200,
        duration_ms: 20,
        error_code: null,
        truncated: false,
        editorial_published_at: '2026-11-20T12:00:00.000Z',
        editorial_title: 'Old Edition',
        editorial_url: null,
        deployment_revision: null,
        deployment_at: null,
        data_refresh_at: null,
        item_count: 1,
        detail: 'RSS feed OK',
      }],
      now,
    );
    expect(staleWeekly.status).toBe('stale');
    expect(staleWeekly.expected_next_publication_at).not.toBeNull();
    expect(staleWeekly.expected_next_prep_at).not.toBeNull();

    // 3. Unavailable feed alone does NOT mark destination failed ("unknown" with explicit caveat)
    const missingFeed = classifyDestinationObservation(
      weekly!,
      [{
        url: weekly!.endpoints.feeds[0]!,
        source_type: 'rss_feed',
        ok: false,
        http_status: 503,
        duration_ms: 50,
        error_code: 'http_503',
        truncated: false,
        editorial_published_at: null,
        editorial_title: null,
        editorial_url: null,
        deployment_revision: null,
        deployment_at: null,
        data_refresh_at: null,
        item_count: null,
        detail: 'HTTP 503',
      }],
      now,
    );
    expect(missingFeed.status).toBe('unknown');
    expect(missingFeed.evidence_summary).toContain('does not prove the destination is down');

    // 4. Deployment revision NEVER fabricates an editorial publication timestamp
    const deployedApp = classifyDestinationObservation(
      deployOnly!,
      [{
        url: deployOnly!.endpoints.version!,
        source_type: 'version_endpoint',
        ok: true,
        http_status: 200,
        duration_ms: 15,
        error_code: null,
        truncated: false,
        editorial_published_at: null,
        editorial_title: null,
        editorial_url: null,
        deployment_revision: 'abcdef1234567890',
        deployment_at: '2026-12-07T20:00:00.000Z',
        data_refresh_at: null,
        item_count: null,
        detail: 'Version endpoint OK',
      }],
      now,
    );
    expect(deployedApp.status).toBe('healthy');
    expect(deployedApp.latest_deployment_revision).toBe('abcdef1234567890');
    expect(deployedApp.latest_editorial_published_at).toBeNull();

    // 5. Manual social & retired are not_applicable; unobservable candidate is unknown
    expect(classifyDestinationObservation(social!, [], now).status).toBe('not_applicable');
    expect(classifyDestinationObservation(retired!, [], now).status).toBe('not_applicable');
    expect(classifyDestinationObservation(unobservable!, [], now).status).toBe('unknown');
  });

  it('runs a full fixture-driven monitor pass with failure isolation and skips daily cron while disabled', async () => {
    const now = new Date('2026-12-08T00:00:00.000Z');
    const mockFetch: FetchLike = async input => {
      const u = String(input);
      if (u === 'https://studio-essays.example-portfolio.test/feed.xml') {
        return new Response(
          '<rss version="2.0"><channel><item><title>Latest Essay</title><link>https://studio-essays.example-portfolio.test/latest/</link><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>',
          { status: 200, headers: { 'content-type': 'application/xml' } },
        );
      }
      if (u === 'https://studio-essays.example-portfolio.test/sitemap.xml') {
        return new Response('<urlset><url><loc>https://studio-essays.example-portfolio.test/</loc><lastmod>2026-12-07</lastmod></url></urlset>', { status: 200 });
      }
      if (u === 'https://studio-essays.example-portfolio.test/version.json') {
        return new Response(JSON.stringify({ version: '1.0.0', commit: '1111111111111111111111111111111111111111' }), { status: 200 });
      }
      if (u === 'https://weekly-digest.example-portfolio.test/feed.xml') {
        return new Response(
          '<rss version="2.0"><channel><item><title>Stale Weekly</title><pubDate>Mon, 16 Nov 2026 12:00:00 GMT</pubDate></item></channel></rss>',
          { status: 200 },
        );
      }
      if (u.startsWith('https://studio-app.example-portfolio.test/')) {
        throw new Error('simulated upstream failure');
      }
      return new Response('not found', { status: 404 });
    };

    // Daily cron stays skipped while monitoring_enabled = 0
    const skipped = await runPublishingDailyMaintenance(bindings.DB, { fetchImpl: mockFetch, now });
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('monitoring_disabled');

    // Manual bounded run records isolated observations for all 6 destinations
    const { run, observations } = await runPublishingMonitor(bindings.DB, {
      trigger: 'manual',
      triggered_by: 'pub-admin@example.test',
      fetchImpl: mockFetch,
      now,
    });
    expect(run.targets_total).toBe(6);
    expect(run.targets_healthy).toBe(1); // studio-essays
    expect(run.targets_stale).toBe(1); // weekly-digest
    expect(run.targets_failed).toBe(1); // studio-app (isolated!)
    expect(run.targets_unknown).toBe(1); // quiet-candidate
    expect(run.targets_not_applicable).toBe(2); // studio-x, retired-site
    expect(observations).toHaveLength(6);

    const essays = observations.find(o => o.destination_id === 'studio-essays')!;
    expect(essays.latest_editorial_title).toBe('Latest Essay');
    expect(essays.latest_deployment_revision).toBe('1111111111111111111111111111111111111111');
  });

  it('ingests a synthetic 47-destination registry (> 100 KiB), supports idempotent reimport, and preserves size/auth boundaries', async () => {
    // Build a realistic 47-destination schema-v2 registry whose request envelope
    // exceeds 100 KiB (well above the 64 KiB default) while staying under 256 KiB.
    const destinations: RegistryDestination[] = [];
    for (let i = 1; i <= 47; i += 1) {
      const slug = `synthetic-dest-${String(i).padStart(2, '0')}`;
      destinations.push(makeDestination({
        id: slug,
        name: `Synthetic Publishing Destination ${i}`,
        parent_brand: i % 3 === 0 ? 'North Studio' : i % 3 === 1 ? 'Example Studio' : 'Field Research',
        purpose: `Synthetic destination ${i} representing a reconciled property with detailed operational scope, ownership notes, and archive boundaries for regression testing.`,
        routing_guidance: `Route ${slug} work here when the deliverable matches synthetic track ${i}; keep editorial drafts, validation artifacts, and manual approval gates inside the authoritative repository rather than delegating publishing authority to CFLab.`,
        authoring_workflow: `Author content in content/${slug}/, run local build and schema validation commands, open a pull request for owner review, verify preview output, and release only through the repository's documented deployment workflow.`,
        validation_commands: [
          `npm run validate -- --target ${slug}`,
          `npm run test -- --suite ${slug}`,
          `node scripts/check-output.mjs --destination ${slug}`,
        ],
        content_source_paths: [
          `content/${slug}/posts/<slug>.md`,
          `content/${slug}/manifests/index.json`,
          `templates/${slug}/layout.html`,
        ],
        documentation_refs: [
          {
            title: `${slug} publishing contract`,
            url: `https://github.com/example-org/${slug}/blob/main/docs/publishing.md`,
            repo_path: 'docs/publishing.md',
          },
          {
            title: `${slug} deployment runbook`,
            url: `https://github.com/example-org/${slug}/blob/main/docs/deployment.md`,
            repo_path: 'docs/deployment.md',
          },
        ],
        evidence: {
          status: 'verified',
          sources: ['repo_docs', 'live_http', 'cloudflare_api'],
          notes: `Synthetic verification note for ${slug}: confirmed canonical origin, workflow configuration, and read-only endpoint inventory without storing volatile runtime timestamps.`,
        },
        tags: ['synthetic', `track-${i % 5}`, 'regression-47'],
      }));
    }

    const largeDoc: RegistryDocument = {
      schema_version: 2,
      schema_ref: 'schemas/publishing-registry.schema.json',
      registry_revision: '2026-12-08',
      owner: 'Example Operator',
      scope: 'Synthetic 47-destination publishing registry exceeding 100 KiB for size-limit regression coverage.',
      policy: {
        coordination_not_replacement: true,
        automatic_social_posting: false,
        registry_grants_publish_authority: false,
      },
      destinations,
    };

    const largeDigest = await computeRegistryDigest(largeDoc);
    const envelope = {
      source_repo: 'example-org/private-registry',
      source_branch: 'main',
      source_commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      expected_sha256: largeDigest,
      document: largeDoc,
    };
    const envelopeBytes = new TextEncoder().encode(JSON.stringify(envelope)).byteLength;
    expect(envelopeBytes).toBeGreaterThan(100 * 1024);
    expect(envelopeBytes).toBeLessThan(256 * 1024);

    // 1. Unauthorized requests with > 100 KiB payload remain rejected before ingestion
    const anonLarge = await req('/api/admin/publishing/snapshot', { method: 'POST', body: envelope });
    expect(anonLarge.status).toBe(401);
    const machineLarge = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: 'cfl_fake_machine_token_1234567890',
      body: envelope,
    });
    expect(machineLarge.status).toBe(401);
    const memberLarge = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: memberToken,
      body: envelope,
    });
    expect(memberLarge.status).toBe(403);

    // 2. Secret-like field inside a > 64 KiB snapshot is still rejected
    const largeWithSecret = JSON.parse(JSON.stringify(largeDoc));
    largeWithSecret.destinations[46].api_token = 'should-be-rejected';
    const secretRes = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: {
        source_repo: 'example-org/private-registry',
        source_branch: 'main',
        source_commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        document: largeWithSecret,
      },
    });
    expect(secretRes.status).toBe(400);

    // 3. Valid 47-destination > 100 KiB snapshot ingests cleanly (HTTP 201)
    const first = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: envelope,
    });
    expect(first.status).toBe(201);
    const firstBody = await first.json() as {
      snapshot: { id: string; destination_count: number; content_sha256: string };
      deduplicated: boolean;
    };
    expect(firstBody.deduplicated).toBe(false);
    expect(firstBody.snapshot.destination_count).toBe(47);
    expect(firstBody.snapshot.content_sha256).toBe(largeDigest);

    // Verify all 47 destinations are active and queryable
    const ov = await (await req('/api/admin/publishing/overview', { token: adminToken })).json() as {
      totals: { total_destinations: number };
      active_snapshot: { content_sha256: string; destination_count: number };
    };
    expect(ov.totals.total_destinations).toBe(47);
    expect(ov.active_snapshot.content_sha256).toBe(largeDigest);
    expect(ov.active_snapshot.destination_count).toBe(47);

    // 4. Idempotent reimport of the same > 100 KiB snapshot returns HTTP 200 deduplicated
    const second = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: envelope,
    });
    expect(second.status).toBe(200);
    const secondBody = await second.json() as {
      snapshot: { id: string; destination_count: number; content_sha256: string };
      deduplicated: boolean;
    };
    expect(secondBody.deduplicated).toBe(true);
    expect(secondBody.snapshot.id).toBe(firstBody.snapshot.id);
    expect(secondBody.snapshot.destination_count).toBe(47);

    // 5. Snapshots exceeding 256 KiB are rejected with 413 and an actionable message
    const oversizedPadding = 'x'.repeat(260 * 1024);
    const tooLarge = await req('/api/admin/publishing/snapshot', {
      method: 'POST',
      token: adminToken,
      body: {
        source_repo: 'example-org/private-registry',
        source_branch: 'main',
        source_commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        document: { padding: oversizedPadding },
      },
    });
    expect(tooLarge.status).toBe(413);
    const tooLargeBody = await tooLarge.json() as { error: { code: string; message: string } };
    expect(tooLargeBody.error.code).toBe('body_too_large');
    expect(tooLargeBody.error.message).toContain('256 KiB');

    // 6. Unrelated endpoints retain the existing 64 KiB default body limit
    const eightyKiB = { padding: 'z'.repeat(80 * 1024) };
    const settingsLarge = await req('/api/admin/publishing/settings', {
      method: 'PATCH',
      token: adminToken,
      body: eightyKiB,
    });
    expect(settingsLarge.status).toBe(413);
    const settingsLargeBody = await settingsLarge.json() as { error: { code: string; message: string } };
    expect(settingsLargeBody.error.code).toBe('body_too_large');
    expect(settingsLargeBody.error.message).toBe('Body exceeds size limit');

    const appsLarge = await req('/api/admin/apps', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Oversized App', slug: 'oversized-app', padding: 'z'.repeat(80 * 1024) },
    });
    expect(appsLarge.status).toBe(413);
    const appsLargeBody = await appsLarge.json() as { error: { code: string; message: string } };
    expect(appsLargeBody.error.code).toBe('body_too_large');
    expect(appsLargeBody.error.message).toBe('Body exceeds size limit');
  });
});
