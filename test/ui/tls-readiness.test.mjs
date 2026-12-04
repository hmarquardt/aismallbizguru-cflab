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
    compliance: { compliant: 16, at_risk: 0, noncompliant: 26, insufficient_evidence: 2, not_applicable: 0 },
    coverage: {
      denominator: 44,
      pq_kex: { verified: 42, classical_only: 0, unsupported_by_probe: 0, unknown: 2, unknown_total: 2, verified_pct: 95.5 },
      pq_auth: { verified: 0, classical_only: 42, unsupported_by_probe: 0, unknown: 2, unknown_total: 2, verified_pct: 0 },
      mtc: { verified: 0, not_observed: 0, probe_insufficient: 42, unknown: 2, unknown_total: 44, verified_pct: 0 },
    },
    deadlines: { internal_target_date: '2027-02-15', days_to_internal_target: 73, google_enforcement_date: '2027-03-15', days_to_google_enforcement: 101 },
    upcoming_expirations: [{ endpoint_id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', not_after: '2027-01-10T00:00:00.000Z', days_remaining: 37, issuing_ca: 'Google Trust Services WE1' }],
    probe_health: { last_successful_scan_at: '2026-12-04T12:00:00.000Z', age_hours: 0.1, stale: false, recent_runs: [{ started_at: '2026-12-04T12:00:00.000Z', probe_location: 'local', status: 'ok', targets_succeeded: 42, targets_total: 44 }] },
    open_alerts: [{ id: 'a1', severity: 'warning', status: 'open', title: 'Browser policy noncompliance on cflab.aismallbizguru.com', detail: 'GTS WE1 P-256 CA' }],
    five_questions: {
      q1_valid_now: '42/44 valid (2 unreachable).',
      q2_browser_policies: '16/44 compliant, 26 noncompliant.',
      q3_pq_kex: '42/44 verified hybrid ML-KEM.',
      q4_pq_auth_mtc: 'PQ auth: 0/44 verified. MTC: 0/44 verified (42 probe-insufficient).',
      q5_operator_action: '27 endpoint(s) require operator review.',
    },
  };
}

async function waitFor(fn) {
  for (let i = 0; i < 150; i += 1) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('timed out waiting for UI render');
}

test('TLS readiness shell uses the exact CFLab favicon and embeds no private inventory data', () => {
  const html = tlsReadinessPage();
  assert.ok(html.includes(cflabFavicon()), 'must reuse exact CFLab flask favicon');
  assert.equal((html.match(/rel="icon"/g) || []).length, 1);
  assert.equal(html.includes('cflab.aismallbizguru.com'), false, 'shell must not embed live hostnames');
  assert.equal(html.includes('collectingnichols'), false, 'shell must not embed private project names');
});

test('0014_tls_observatory.sql is classified additive-safe by the D1 migration gate', () => {
  const sql = readFileSync(new URL('../../migrations/0014_tls_observatory.sql', import.meta.url), 'utf8');
  const res = classifyMigration(sql);
  assert.equal(res.verdict, 'additive-safe');
});

test('dashboard renders executive summary with denominators, escapes XSS, and loads endpoint detail', async () => {
  const window = new Window({ url: `${ORIGIN}/tls-readiness` });
  window.document.write(tlsReadinessPage().replace(/<script>[\s\S]*<\/script>/, ''));
  window.sessionStorage.setItem('cflab_session', 'admin-tok');
  window.fetch = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname;
    if (path === '/api/auth/me') return response({ user: { email: 'admin@example.com', is_admin: true } });
    if (path === '/api/admin/tls/summary') return response(sampleSummary());
    if (path === '/api/admin/tls/endpoints') {
      return response({
        total: 1,
        filters_available: { providers: ['cloudflare-workers'], certificate_authorities: ['Google Trust Services WE1'], applications: ['<img src=x onerror=alert(1)>'] },
        endpoints: [{
          id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', port: 443,
          provider: 'cloudflare-workers', applications: ['<img src=x onerror=alert(1)>'],
          issuing_ca: 'Google Trust Services WE1', leaf_not_after: '2027-01-10T00:00:00.000Z', days_until_expiry: 37,
          validity_status: 'valid', policy_status: 'noncompliant', pq_kex_status: 'verified_hybrid_pq',
          pq_auth_status: 'classical_only', mtc_status: 'probe_insufficient', last_scan_at: '2026-12-04T12:00:00.000Z',
          stale: false, recommended_action: 'Monitor WE1 rotation',
        }],
      });
    }
    if (path.startsWith('/api/admin/tls/endpoints/')) {
      return response({
        endpoint: { id: 'cflab.aismallbizguru.com:443', hostname: 'cflab.aismallbizguru.com', port: 443, provider: 'cloudflare-workers', proxy_status: 'proxied', applications: ['CF Lab'] },
        latest_observation: {
          observed_at: '2026-12-04T12:00:00.000Z', probe_location: 'local', probe_version: '1.0.0', policy_version: '2026-12-04.1',
          tls_version: 'TLSv1.3', cipher_suite: 'TLS_AES_256_GCM_SHA384', key_exchange_group: 'X25519MLKEM768',
          ipv4_available: true, ipv6_available: true, validity_status: 'valid', policy_status: 'noncompliant',
          pq_kex_status: 'verified_hybrid_pq', pq_auth_status: 'classical_only', mtc_status: 'probe_insufficient',
          assessment: { recommended_action: 'Monitor WE1 rotation', rules: [], limitations: ['MTC not supported by probe'] },
        },
        presented_chain: [], validated_chain: [], alternate_chains: [], certificate_changes: [], compliance_changes: [],
      });
    }
    return response({});
  };

  window.eval(TLS_SCRIPT);
  await waitFor(() => window.document.getElementById('summary-cards').textContent.includes('42 / 44'));
  const summaryText = window.document.getElementById('summary-cards').textContent;
  assert.ok(summaryText.includes('42 / 44 (95.5%)'), 'must expose denominator for PQ KEX coverage');
  assert.ok(summaryText.includes('2 unknown/unsupported'), 'must expose unknown count');
  assert.ok(summaryText.includes('42 probe-insufficient'), 'must expose MTC probe-insufficient count');

  // Switch to Endpoints tab and check XSS escaping
  window.document.getElementById('tabbtn-endpoints').click();
  await waitFor(() => window.document.getElementById('endpoints-table').textContent.includes('cflab.aismallbizguru.com'));
  assert.equal(window.document.querySelectorAll('#endpoints-table img').length, 0, 'XSS markup must be escaped');

  // Open endpoint detail
  window.document.querySelector('button[data-endpoint]').click();
  await waitFor(() => window.document.getElementById('detail-body').textContent.includes('X25519MLKEM768'));
  assert.equal(window.document.getElementById('endpoint-detail-panel').hidden, false);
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
