import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { TLS_SCRIPT, tlsReadinessPage } from '../../src/tls/dashboard.js';
import { classifyMigration } from '../../scripts/ci/migration-gate.mjs';

const ORIGIN = 'http://localhost:8799';
const UI_SOURCE = readFileSync(new URL('../../src/ui.ts', import.meta.url), 'utf8');

function cflabFavicon() {
  const match = /const FAVICON_SVG = ('[^']*');/.exec(UI_SOURCE);
  const svg = new Function(`return ${match[1]}`)();
  return '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'
    + encodeURIComponent(svg).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/'/g, '%27') + '">';
}

function response(body, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => text,
    blob: async () => text,
  };
}

function sampleSummary() {
  return {
    generated_at: '2026-12-04T12:00:00.000Z',
    policy_version: '2026-12-04.1',
    policy_name: 'Chrome March 2027 Baseline',
    policy_verified_at: '2026-12-04T00:00:00.000Z',
    totals: { total_active: 44, monitored_eligible: 44, excluded_ineligible: 0, requiring_attention: 27, unverified_or_stale: 0 },
    validity: { valid: 42, expiring_soon: 0, invalid: 0, unreachable: 2, unverified: 0 },
    compliance: { compliant: 16, at_risk: 0, noncompliant: 26, future_policy_exposure: 26, insufficient_evidence: 2, not_applicable: 0 },
    coverage: {
      denominator: 44,
      pq_kex: { verified: 42, classical_only: 0, unsupported_by_probe: 0, unknown: 2, unknown_total: 2, verified_pct: 95.5 },
      pq_auth: { verified: 0, classical_only: 42, unsupported_by_probe: 0, unknown: 2, unknown_total: 2, verified_pct: 0 },
      mtc: { verified: 0, not_observed: 0, probe_insufficient: 42, unknown: 2, unknown_total: 44, verified_pct: 0 },
    },
    deadlines: {
      internal_target_date: '2027-02-15',
      days_to_internal_target: 73,
      google_enforcement_date: '2027-03-15',
      days_to_google_enforcement: 101,
      operational_milestones: [
        { date: '2027-01-15', title: 'Review Cloudflare published migration progress', days_remaining: 42 },
        { date: '2027-02-15', title: 'Internal remediation target', days_remaining: 73 },
      ],
    },
    upcoming_expirations: [{ endpoint_id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', not_after: '2027-01-10T00:00:00.000Z', days_remaining: 37, issuing_ca: 'Google Trust Services LLC WE1' }],
    probe_health: { last_successful_scan_at: '2026-12-04T12:00:00.000Z', age_hours: 0.1, stale: false, recent_runs: [{ started_at: '2026-12-04T12:00:00.000Z', probe_location: 'local', status: 'ok', targets_succeeded: 42, targets_total: 44 }] },
    open_alerts: [{
      id: 'a1',
      severity: 'warning',
      status: 'open',
      title: 'Future-policy exposure (Chrome Mar 15, 2027) via Google Trust Services LLC WE1 (26 endpoints)',
      detail: '26 monitored endpoints share GTS WE1.',
      affected_count: 26,
      affected_endpoints: ['cflab.aismallbizguru.com:443'],
      first_detected_at: '2026-12-04T10:00:00.000Z',
      last_seen_at: '2026-12-04T12:00:00.000Z',
    }],
    five_questions: {
      q1_valid_now: '42/44 valid (2 unreachable).',
      q2_browser_policies: '16/44 compliant, 26 noncompliant.',
      q3_pq_kex: '42/44 verified hybrid ML-KEM.',
      q4_pq_auth_mtc: 'PQ auth: 0/44 verified. MTC: 0/44 verified (42 probe-insufficient).',
      q5_operator_action: '27 endpoint(s) require operator review.',
    },
  };
}

function sampleEndpoints() {
  return {
    total: 3,
    filters_available: {
      providers: ['cloudflare-workers', 'github-pages'],
      certificate_authorities: ['Google Trust Services LLC WE1', 'ISRG YE1'],
      applications: ['<img src=x onerror=alert(1)>', 'Docs Site', 'Retired Site'],
    },
    endpoints: [
      {
        id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', port: 443,
        provider: 'cloudflare-workers', applications: ['<img src=x onerror=alert(1)>', 'Admin Console'],
        issuing_ca: 'Google Trust Services LLC WE1', leaf_not_after: '2027-01-10T00:00:00.000Z', days_until_expiry: 37,
        tls_version: 'TLSv1.3', key_exchange_group: 'X25519MLKEM768',
        validity_status: 'valid', policy_status: 'noncompliant', future_policy_exposure: true,
        pq_kex_status: 'verified_hybrid_pq', pq_auth_status: 'classical_only', mtc_status: 'probe_insufficient',
        last_scan_at: '2026-12-04T12:00:00.000Z', stale: false, potentially_retired: false,
        recommended_action: 'Long operator instruction paragraph that must stay out of compact default table rows.',
      },
      {
        id: 'docs.example.org:443', hostname: 'docs.example.org', port: 443,
        provider: 'github-pages', applications: ['Docs Site'],
        issuing_ca: 'ISRG YE1', leaf_not_after: '2027-02-20T00:00:00.000Z', days_until_expiry: 78,
        tls_version: 'TLSv1.3', key_exchange_group: 'X25519MLKEM768',
        validity_status: 'valid', policy_status: 'compliant', future_policy_exposure: false,
        pq_kex_status: 'verified_hybrid_pq', pq_auth_status: 'classical_only', mtc_status: 'probe_insufficient',
        last_scan_at: '2026-12-04T12:00:00.000Z', stale: false, potentially_retired: false,
        recommended_action: 'No operator action currently required.',
      },
      {
        id: 'retired.example.site:443', hostname: 'retired.example.site', port: 443,
        provider: 'github-pages', applications: ['Retired Site'],
        issuing_ca: null, leaf_not_after: null, days_until_expiry: null,
        tls_version: null, key_exchange_group: null,
        validity_status: 'unreachable', policy_status: 'insufficient_evidence', future_policy_exposure: false,
        pq_kex_status: 'unknown', pq_auth_status: 'unknown', mtc_status: 'unknown',
        last_scan_at: '2026-12-04T12:00:00.000Z', stale: false, potentially_retired: true,
        recommended_action: 'Verify whether asset is retired.',
      },
    ],
  };
}

function sampleIntel() {
  return {
    active_policy: {
      version: '2026-12-04.1',
      rules: [{
        id: 'chrome-p256-ca', title: 'Chrome distrust of ECDSA P-256 CA keys',
        summary: 'Chrome stops trusting P-256 CAs on March 15, 2027.',
        kind: 'mandatory', enforcement_status: 'announced_mandatory',
        effective_date: '2027-03-15', internal_target_date: '2027-02-15',
        verified_at: '2026-12-04', source_name: 'Google Security Blog', source_url: 'https://blog.google/security/',
      }],
    },
    timeline: [
      { date: '2026-03-15', kind: 'confirmed_deadline', provider: 'CA/B Forum', title: '200-day limit', detail: 'Enforced.', days_remaining: -264, source_url: 'https://cabforum.org/', verified_at: '2026-12-04' },
      { date: '2027-01-15', kind: 'internal_target', provider: 'CF Lab', title: 'Review Cloudflare migration', detail: 'Checkpoint.', days_remaining: 42, source_url: 'https://blog.cloudflare.com/', verified_at: '2026-12-04' },
      { date: '2027-03-15', kind: 'confirmed_deadline', provider: 'Google Chrome', title: 'ECDSA P-256 CA cutoff', detail: 'Mandatory.', days_remaining: 101, source_url: 'https://blog.google/security/', verified_at: '2026-12-04' },
    ],
    pending_review_count: 1,
    provider_intel: [
      {
        id: 'intel-reviewed', provider: 'Cloudflare', title: 'Project Quantum Leap',
        published_at: '2026-12-01', effective_date: '2027-03-01', source_url: 'https://blog.cloudflare.com/',
        summary: 'PQ migration roadmap.', affected_technologies: ['TLS 1.3', 'ML-KEM'],
        portfolio_applicability: 'Covers Cloudflare endpoints.', capability_state: 'deployed',
        confidence: 'verified_primary', verified_at: '2026-12-04T00:00:00Z',
        recommended_action: 'Monitor rollout.', review_status: 'reviewed',
      },
      {
        id: 'intel-pending', provider: 'Google Trust Services', title: 'GTS WE1 transition note',
        published_at: '2026-12-04', effective_date: null, source_url: 'https://pki.goog/',
        summary: 'Informational status update.', affected_technologies: ['GTS WE1'],
        portfolio_applicability: 'Covers 26 WE1 endpoints.', capability_state: 'announced',
        confidence: 'provider_commitment', verified_at: '2026-12-04T00:00:00Z',
        recommended_action: 'Human review required.', review_status: 'pending_review',
      },
    ],
  };
}

function sampleSettings(dispatchConfigured = false) {
  return {
    notifications: { enabled: false, email_to: 'ops@example.com', weekly_digest_day_utc: 1, immediate_alerts: true, recovery_alerts: true },
    thresholds: { expiry_warning_days: 21, expiry_critical_days: 7, stale_after_hours: 36, failure_streak_threshold: 2, detailed_retention_days: 180, internal_target_date: '2027-02-15' },
    milestones: [],
    scan_schedule: { cron: '23 5 * * *', label: 'Daily 05:23 UTC', workflow_file: '.github/workflows/tls-observatory.yml', workflow_name: 'tls cryptographic readiness scan' },
    probe_ingest_configured: true,
    email_binding_configured: true,
    github_dispatch_configured: dispatchConfigured,
    recent_rescans: [],
  };
}

async function waitFor(fn) {
  for (let i = 0; i < 150; i += 1) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('timed out waiting for UI render');
}

function createHarness(overrides = {}) {
  const window = new Window({ url: `${ORIGIN}/tls-readiness` });
  window.document.write(tlsReadinessPage().replace(/<script>[\s\S]*<\/script>/, ''));
  window.sessionStorage.setItem('cflab_session', 'admin-tok');
  const requests = [];
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, ORIGIN);
    const path = url.pathname;
    requests.push({ path, method: init?.method || 'GET' });
    if (overrides[path]) return overrides[path](url, init);
    if (path === '/api/auth/me') return response({ user: { email: 'admin@example.com', is_admin: true } });
    if (path === '/api/admin/tls/summary') return response(sampleSummary());
    if (path === '/api/admin/tls/endpoints') return response(sampleEndpoints());
    if (path.startsWith('/api/admin/tls/endpoints/')) {
      return response({
        endpoint: { id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', port: 443, provider: 'cloudflare-workers', proxy_status: 'proxied', discovery_source: 'cloudflare-dns', applications: ['CF Lab'] },
        latest_observation: {
          observed_at: '2026-12-04T12:00:00.000Z', probe_location: 'github-actions-ubuntu-24.04', probe_version: '1.0.0', policy_version: '2026-12-04.1',
          tls_version: 'TLSv1.3', cipher_suite: 'TLS_AES_256_GCM_SHA384', key_exchange_group: 'X25519MLKEM768',
          ipv4_available: true, ipv6_available: true, validity_status: 'valid', policy_status: 'noncompliant',
          pq_kex_status: 'verified_hybrid_pq', pq_auth_status: 'classical_only', mtc_status: 'probe_insufficient',
          assessment: { future_policy_exposure: true, requires_operator_action: true, recommended_action: 'Monitor WE1 rotation', rules: [], limitations: ['MTC not supported by probe'] },
        },
        presented_chain: [], validated_chain: [], alternate_chains: [], certificate_changes: [], compliance_changes: [], acknowledgments: [],
      });
    }
    if (path === '/api/admin/tls/intel') return response(sampleIntel());
    if (path === '/api/admin/tls/trends') return response({ points: [{ summary_day: '2026-12-04', total_eligible: 44, validity_valid: 42, policy_compliant: 16, policy_noncompliant: 26, policy_at_risk: 0, pq_kex_verified: 42, pq_auth_verified: 0, mtc_verified: 0, validity_invalid: 0, validity_unreachable: 2, validity_unverified: 0, ca_distribution: { 'Google Trust Services LLC WE1': 26, 'ISRG YE1': 16 } }] });
    if (path === '/api/admin/tls/settings') return response(sampleSettings(false));
    if (path === '/api/admin/tls/report/weekly') return response({ text: 'Weekly report text' });
    if (path === '/api/admin/tls/alerts') return response({ alerts: sampleSummary().open_alerts, notifications: [] });
    if (path === '/api/admin/tls/report/test-email') return response({ sent: true, test: true, recipient: 'ops@example.com' });
    return response({});
  };
  return { window, requests };
}

test('TLS readiness shell uses the exact CFLab favicon and embeds no private inventory data', () => {
  const html = tlsReadinessPage();
  assert.ok(html.includes(cflabFavicon()), 'must reuse exact CFLab flask favicon');
  assert.equal((html.match(/rel="icon"/g) || []).length, 1);
  assert.equal(html.includes('cflab.aismallbizguru.com'), false, 'shell must not embed live hostnames');
  assert.equal(html.includes('collectingnichols'), false, 'shell must not embed private project names');
});

test('scan schedule metadata stays reconciled with GitHub Actions cron and is not hardcoded in dashboard.js', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/tls-observatory.yml', import.meta.url), 'utf8');
  const policySource = readFileSync(new URL('../../src/tls/policy.ts', import.meta.url), 'utf8');
  const dashboardSource = readFileSync(new URL('../../src/tls/dashboard.js', import.meta.url), 'utf8');

  const cronMatch = /cron:\s*'([^']+)'/.exec(workflow);
  assert.ok(cronMatch, 'tls-observatory.yml must define a cron schedule');
  const workflowCron = cronMatch[1];
  assert.ok(policySource.includes(`cron: '${workflowCron}'`), `DEFAULT_SCAN_SCHEDULE must match workflow cron '${workflowCron}'`);
  assert.equal(dashboardSource.includes('06:00 UTC'), false, 'dashboard must not hardcode 06:00 UTC');
  assert.equal(dashboardSource.includes('05:23 UTC'), false, 'dashboard must not hardcode 05:23 UTC');
  assert.equal(dashboardSource.includes('tls-observatory.yml'), false, 'dashboard must read workflow_file from API metadata');
});

test('0014_tls_observatory.sql is classified additive-safe by the D1 migration gate', () => {
  const sql = readFileSync(new URL('../../migrations/0014_tls_observatory.sql', import.meta.url), 'utf8');
  const res = classifyMigration(sql);
  assert.equal(res.verdict, 'additive-safe');
});

test('dashboard renders executive summary with denominators, escapes XSS, uses compact 7-column inventory, and opens/closes detail drawer with Escape', async () => {
  const { window } = createHarness();
  window.eval(TLS_SCRIPT);

  await waitFor(() => window.document.getElementById('summary-cards').textContent.includes('42 / 44'));
  const summaryText = window.document.getElementById('summary-cards').textContent;
  assert.ok(summaryText.includes('42 / 44 (95.5%)'), 'must expose denominator for PQ KEX coverage');
  assert.ok(summaryText.includes('2 unknown/unsupported'), 'must expose unknown count');
  assert.ok(summaryText.includes('42 probe-insufficient'), 'must expose MTC probe-insufficient count');
  assert.ok(summaryText.includes('Not a TLS failure'), 'MTC probe limitation must not be presented as operational failure');

  // Rescan button stays hidden when github_dispatch_configured is false, and pill reflects API scan_schedule
  assert.equal(window.document.getElementById('btn-rescan').hidden, true);
  assert.equal(window.document.getElementById('rescan-mode-pill').hidden, false);
  await waitFor(() => window.document.getElementById('rescan-mode-pill').textContent.includes('Daily 05:23 UTC'));

  // Switch to Endpoints tab and verify compact 7-column layout & concise display names
  window.document.getElementById('tabbtn-endpoints').click();
  await waitFor(() => window.document.getElementById('endpoints-table').textContent.includes('cflab.aismallbizguru.com'));
  assert.equal(window.document.querySelectorAll('#endpoints-table img').length, 0, 'XSS markup must be escaped');

  const headers = Array.from(window.document.querySelectorAll('#endpoints-table thead th')).map(th => th.textContent.trim());
  assert.equal(headers.length, 7, 'compact default inventory must render 7 operational columns');
  const tblText = window.document.getElementById('endpoints-table').textContent;
  assert.ok(tblText.includes('GTS WE1'), 'must use concise CA display name GTS WE1');
  assert.ok(tblText.includes('Cloudflare Workers'), 'must use readable provider display name');
  assert.ok(tblText.includes('Hybrid PQ'), 'must use concise PQ KEX label');
  assert.ok(tblText.includes("Exposed (Mar '27)"), 'must distinguish future policy exposure from current TLS failure');
  assert.equal(tblText.includes('Long operator instruction paragraph'), false, 'compact rows must not contain operator instruction paragraphs');

  // Preserve full original CA in accessible title attribute
  const caEl = window.document.querySelector('#endpoints-table .ca-name');
  assert.equal(caEl.getAttribute('title'), 'Google Trust Services LLC WE1');

  // Open endpoint detail drawer and close with Escape
  window.document.querySelector('#endpoints-table button[data-endpoint]').click();
  await waitFor(() => window.document.getElementById('detail-body').textContent.includes('X25519MLKEM768'));
  assert.equal(window.document.getElementById('endpoint-detail-panel').hidden, false);
  assert.ok(window.document.getElementById('detail-body').textContent.includes('Monitor WE1 rotation'), 'detail drawer preserves operator guidance');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(window.document.getElementById('endpoint-detail-panel').hidden, true, 'Escape key must close detail drawer');
  window.close();
});

test('endpoint inventory filters, correlated incident filter, reset, and all-columns toggle work cleanly', async () => {
  const { window } = createHarness();
  window.eval(TLS_SCRIPT);

  await waitFor(() => window.document.getElementById('summary-cards').textContent.includes('42 / 44'));
  window.document.getElementById('tabbtn-endpoints').click();
  await waitFor(() => window.document.querySelectorAll('#endpoints-table tbody tr').length === 3);

  // Correlated incident banner is rendered and filters table when clicked
  const incBtn = window.document.querySelector('button[data-toggle-incident]');
  assert.ok(incBtn, 'correlated incident banner must render filter action');
  incBtn.click();
  assert.equal(window.document.querySelectorAll('#endpoints-table tbody tr').length, 1);
  assert.equal(window.document.getElementById('btn-reset-filters').hidden, false);

  // Reset filters restores all 3 endpoints
  window.document.getElementById('btn-reset-filters').click();
  assert.equal(window.document.querySelectorAll('#endpoints-table tbody tr').length, 3);
  assert.equal(window.document.getElementById('btn-reset-filters').hidden, true);

  // Quick filter pill: Unreachable
  window.document.querySelector('button[data-qf="unreachable"]').click();
  assert.equal(window.document.querySelectorAll('#endpoints-table tbody tr').length, 1);
  assert.ok(window.document.getElementById('endpoints-table').textContent.includes('retired.example.site'));
  window.document.querySelector('button[data-qf="all"]').click();

  // Optional "All columns" technical view shows 13 columns including PQ Auth & MTC
  window.document.getElementById('view-technical').click();
  const techHeaders = Array.from(window.document.querySelectorAll('#endpoints-table thead th'));
  assert.equal(techHeaders.length, 13, 'technical view must show all technical columns');
  assert.ok(window.document.querySelector('#endpoints-table table').classList.contains('tech-table'));
  window.close();
});

test('timeline sparse snapshot, provider intelligence inbox review separation, and settings alerts/test-email work', async () => {
  const { window, requests } = createHarness();
  window.eval(TLS_SCRIPT);
  await waitFor(() => window.document.getElementById('summary-cards').textContent.includes('42 / 44'));

  // Tab 3: Timeline & sparse 1-day baseline snapshot
  window.document.getElementById('tabbtn-timeline').click();
  await waitFor(() => window.document.getElementById('trends-charts').textContent.includes('Baseline snapshot'));
  assert.ok(window.document.getElementById('trends-charts').textContent.includes('Multi-day trend lines pending'));

  // Tab 4: Provider Intelligence inbox prioritizes pending_review and shows Not specified for null effective_date
  window.document.getElementById('tabbtn-intel').click();
  await waitFor(() => window.document.getElementById('intel-list').textContent.includes('GTS WE1 transition note'));
  assert.ok(window.document.getElementById('intel-list').textContent.includes('Not specified'));
  assert.ok(window.document.getElementById('policy-rules').textContent.includes('Chrome distrust of ECDSA P-256 CA keys'));

  // Tab 5: Alerts & Settings separates incidents, explains manual GH Actions rescan, and supports test email
  window.document.getElementById('tabbtn-settings').click();
  await waitFor(() => window.document.getElementById('rescan-status-body').textContent.includes('workflow_dispatch'));
  assert.ok(window.document.getElementById('settings-alerts-open').textContent.includes('Google Trust Services LLC WE1'));
  assert.ok(window.document.getElementById('settings-alerts-open').textContent.includes('2026-12-04 10:00Z'), 'alerts table must display first_detected_at');
  assert.ok(window.document.getElementById('notif-disabled-banner').textContent.includes('currently off'));

  window.document.getElementById('btn-test-email').click();
  await waitFor(() => window.document.getElementById('notif-msg').textContent.includes('Test email sent to ops@example.com'));
  assert.ok(requests.some(r => r.path === '/api/admin/tls/report/test-email' && r.method === 'POST'));
  window.close();
});

test('keyboard arrow navigation switches observatory tabs', async () => {
  const { window } = createHarness();
  window.eval(TLS_SCRIPT);
  await waitFor(() => window.document.getElementById('summary-cards').textContent.includes('42 / 44'));

  const overviewTab = window.document.getElementById('tabbtn-overview');
  overviewTab.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal(window.document.getElementById('tabbtn-endpoints').getAttribute('aria-selected'), 'true');
  assert.equal(window.document.getElementById('tab-endpoints').hidden, false);
  window.close();
});

test('unauthenticated visitors are redirected to /admin/login with return path', async () => {
  const window = new Window({ url: `${ORIGIN}/tls-readiness` });
  window.document.write(tlsReadinessPage().replace(/<script>[\s\S]*<\/script>/, ''));
  window.fetch = async () => response({ error: { code: 'unauthorized', message: 'Unauthorized' } }, 401);
  window.eval(TLS_SCRIPT);
  await waitFor(() => window.location.pathname === '/admin/login');
  assert.equal(window.location.search, '?next=%2Ftls-readiness');
  window.close();
});
