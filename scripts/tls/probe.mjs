#!/usr/bin/env node
// Lightweight, repeatable, read-only SNI-aware TLS inspection probe.
//
// Uses Node.js native `node:tls`, `node:crypto`, and `node:dns/promises` with
// zero external dependencies and zero calls to third-party scanning services.
//
// Key properties:
//   * Strictly distinguishes server-presented certificate chains (captured with
//     `ca: []` so local trust anchors are never appended) from client-validated
//     chains and trust anchors (default trust store).
//   * Detects runtime OpenSSL/Node cryptographic capabilities (hybrid ML-KEM
//     groups, X.509 ML-DSA inspection, MTC handshake limitation) and embeds them
//     with every observation so gaps are never misrepresented.
//   * Probes alternate certificate chains (RSA-only vs ECDSA-preferred sigalgs)
//     and TLS protocol version support (TLS 1.3 vs TLS 1.2).
//   * Submits normalized, idempotent results to CF Lab (`POST /api/tls/ingest`)
//     or writes a local JSON baseline artifact (`--out`).
//
// Usage:
//   node scripts/tls/probe.mjs --host example.com [--out report.json]
//   node scripts/tls/probe.mjs --targets targets.json [--out report.json]
//   node scripts/tls/probe.mjs --api-url https://cflab.aismallbizguru.com --submit
//     (reads TLS_PROBE_INGEST_TOKEN from environment)

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { normalizeCertificateFromDer } from './x509.mjs';

export const PROBE_VERSION = '1.0.0';

function parseOpenSslMajorMinor(versionStr) {
  const match = /^(\d+)\.(\d+)/.exec(String(versionStr || ''));
  if (!match) return { major: 0, minor: 0 };
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function detectProbeCapabilities() {
  const opensslVersion = process.versions.openssl || 'unknown';
  const { major, minor } = parseOpenSslMajorMinor(opensslVersion);
  // OpenSSL 3.5+ and 4.x include native ML-KEM hybrid TLS 1.3 groups and ML-DSA.
  const hasOpenSslPq = major > 3 || (major === 3 && minor >= 5);
  let supportedPqGroups = [];
  if (hasOpenSslPq) {
    // Verify the runtime accepts configuring X25519MLKEM768 in a TLS context.
    for (const group of ['X25519MLKEM768', 'SecP256r1MLKEM768', 'SecP384r1MLKEM1024']) {
      try {
        tls.createSecureContext({ ecdhCurve: group });
        supportedPqGroups.push(group);
      } catch {
        // Group not compiled in this OpenSSL build.
      }
    }
  }
  const supportsPqKex = supportedPqGroups.length > 0;
  return {
    probe_version: PROBE_VERSION,
    node_version: process.version,
    openssl_version: opensslVersion,
    supports_pq_kex_probe: supportsPqKex,
    supported_pq_kex_groups: supportedPqGroups,
    supports_pq_auth_x509_inspection: true,
    // Standard Node.js/OpenSSL does not yet implement PLANTS MTC TLS extension
    // negotiation (`draft-ietf-plants-merkle-tree-certs`).
    supports_mtc_handshake: false,
    supports_ipv6_probe: true,
    notes: [
      supportsPqKex
        ? `Hybrid ML-KEM groups supported by probe: ${supportedPqGroups.join(', ')}.`
        : 'OpenSSL runtime does not support ML-KEM hybrid key exchange groups.',
      'PLANTS Merkle Tree Certificate (MTC) wire negotiation is not yet supported by standard Node/OpenSSL TLS clients.',
    ],
  };
}

function extractChainFromPeer(peer) {
  const chain = [];
  const seen = new Set();
  let cur = peer;
  while (cur && cur.raw && Buffer.isBuffer(cur.raw)) {
    const cert = normalizeCertificateFromDer(cur.raw);
    if (seen.has(cert.fingerprint_sha256)) break;
    seen.add(cert.fingerprint_sha256);
    chain.push(cert);
    if (cur.issuerCertificate && cur.issuerCertificate !== cur) {
      cur = cur.issuerCertificate;
    } else {
      break;
    }
  }
  return chain;
}

function singleHandshake(hostname, port, extraOptions = {}, timeoutMs = 8000) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let sock;
    try {
      sock = tls.connect({
        host: hostname,
        port,
        servername: hostname,
        rejectUnauthorized: false,
        timeout: timeoutMs,
        ...extraOptions,
      }, () => {
        try {
          const peer = sock.getPeerCertificate(true);
          const chain = extractChainFromPeer(peer);
          const cipher = sock.getCipher();
          const kex = sock.getEphemeralKeyInfo();
          const protocol = sock.getProtocol();
          const authorized = Boolean(sock.authorized);
          const authError = sock.authorizationError ? String(sock.authorizationError) : null;
          let hostnameValid = null;
          if (peer && peer.raw) {
            const checkErr = tls.checkServerIdentity(hostname, peer);
            hostnameValid = !checkErr;
          }
          sock.end();
          finish({
            ok: true,
            authorized,
            authorizationError: authError,
            hostnameValid,
            protocol,
            cipherSuite: cipher?.standardName || cipher?.name || null,
            keyExchangeGroup: kex && typeof kex === 'object'
              ? (kex.name || (kex.type && kex.size ? `${kex.type}-${kex.size}` : kex.type || null))
              : null,
            chain,
          });
        } catch (err) {
          sock.destroy();
          finish({ ok: false, error: err?.message || 'handshake inspection error', chain: [] });
        }
      });
    } catch (err) {
      finish({ ok: false, error: err?.message || 'tls connect init error', chain: [] });
      return;
    }
    sock.setTimeout(timeoutMs, () => {
      sock.destroy();
      finish({ ok: false, error: 'ETIMEDOUT', chain: [] });
    });
    sock.on('error', err => {
      finish({ ok: false, error: err?.code || err?.message || 'TLS_ERROR', chain: [] });
    });
  });
}

function chainKey(chain) {
  return chain.map(c => c.fingerprint_sha256).join('>');
}

export async function probeEndpoint(target, { location = 'local', capabilities = detectProbeCapabilities(), timeoutMs = 8000 } = {}) {
  const hostname = String(target.hostname).trim().toLowerCase();
  const port = Number(target.port || 443);
  const endpointId = target.id || `${hostname}:${port}`;
  const observedAt = new Date().toISOString();

  // 1. DNS resolution (IPv4 + IPv6)
  let v4 = [];
  let v6 = [];
  let dnsError = null;
  try { v4 = await dns.resolve4(hostname); } catch (err) { dnsError = err?.code || err?.message || 'DNS_V4_ERROR'; }
  try { v6 = await dns.resolve6(hostname); } catch (err) {
    if (!v4.length && !dnsError) dnsError = err?.code || err?.message || 'DNS_V6_ERROR';
  }
  const dnsOk = v4.length > 0 || v6.length > 0;
  if (!dnsOk) {
    return {
      endpoint_id: endpointId,
      hostname,
      port,
      observed_at: observedAt,
      probe_location: location,
      probe_version: PROBE_VERSION,
      dns_ok: false,
      ipv4_available: false,
      ipv6_available: false,
      dns_error: dnsError || 'ENOTFOUND',
      tls_ok: false,
      tls_error: null,
      tls_version: null,
      supported_tls_versions: [],
      cipher_suite: null,
      key_exchange_group: null,
      hostname_valid: null,
      chain_valid: null,
      authorization_error: null,
      presented_chain: [],
      validated_chain: [],
      alternate_chains: [],
      mtc_observed: false,
      mtc_validated: false,
      mtc_detail: null,
      capabilities,
    };
  }

  // 2. Primary handshake with default trust store (validated chain + PQ KEX)
  const primary = await singleHandshake(hostname, port, {}, timeoutMs);
  if (!primary.ok) {
    return {
      endpoint_id: endpointId,
      hostname,
      port,
      observed_at: observedAt,
      probe_location: location,
      probe_version: PROBE_VERSION,
      dns_ok: true,
      ipv4_available: v4.length > 0,
      ipv6_available: v6.length > 0,
      dns_error: null,
      tls_ok: false,
      tls_error: primary.error || 'TLS_HANDSHAKE_FAILED',
      tls_version: null,
      supported_tls_versions: [],
      cipher_suite: null,
      key_exchange_group: null,
      hostname_valid: null,
      chain_valid: null,
      authorization_error: null,
      presented_chain: [],
      validated_chain: [],
      alternate_chains: [],
      mtc_observed: false,
      mtc_validated: false,
      mtc_detail: null,
      capabilities,
    };
  }

  // 3. Wire-presented chain capture (`ca: []` prevents OpenSSL from appending local roots)
  const wire = await singleHandshake(hostname, port, { ca: [] }, timeoutMs);
  const presentedChain = wire.ok && wire.chain.length > 0 ? wire.chain : primary.chain;
  const validatedChain = primary.authorized ? primary.chain : [];

  // 4. Protocol version support probes (TLS 1.3 and TLS 1.2)
  const supportedVersions = new Set();
  if (primary.protocol) supportedVersions.add(primary.protocol);
  const otherVersion = primary.protocol === 'TLSv1.3' ? 'TLSv1.2' : 'TLSv1.3';
  const versionCheck = await singleHandshake(hostname, port, { minVersion: otherVersion, maxVersion: otherVersion }, Math.min(timeoutMs, 4000));
  if (versionCheck.ok && versionCheck.protocol) supportedVersions.add(versionCheck.protocol);

  // 5. Alternate signature-algorithm probe (detect dual RSA/ECDSA chains)
  const alternateChains = [];
  const primaryKey = chainKey(primary.chain);
  const leafAlgo = primary.chain[0]?.public_key_algorithm || '';
  const altSpec = leafAlgo === 'EC'
    ? { label: 'rsa-sigalgs', sigalgs: 'rsa_pss_rsae_sha256:rsa_pss_rsae_sha384:rsa_pkcs1_sha256:rsa_pkcs1_sha384' }
    : { label: 'ecdsa-sigalgs', sigalgs: 'ecdsa_secp384r1_sha384:ecdsa_secp256r1_sha256' };
  const altProbe = await singleHandshake(hostname, port, { sigalgs: altSpec.sigalgs }, Math.min(timeoutMs, 4000));
  if (altProbe.ok && altProbe.chain.length > 0 && chainKey(altProbe.chain) !== primaryKey) {
    alternateChains.push({
      probe_label: altSpec.label,
      sigalgs_offered: altSpec.sigalgs,
      chain_valid: altProbe.authorized,
      authorization_error: altProbe.authorizationError,
      chain: altProbe.chain,
    });
  }

  return {
    endpoint_id: endpointId,
    hostname,
    port,
    observed_at: observedAt,
    probe_location: location,
    probe_version: PROBE_VERSION,
    dns_ok: true,
    ipv4_available: v4.length > 0,
    ipv6_available: v6.length > 0,
    dns_error: null,
    tls_ok: true,
    tls_error: null,
    tls_version: primary.protocol,
    supported_tls_versions: [...supportedVersions].sort(),
    cipher_suite: primary.cipherSuite,
    key_exchange_group: primary.keyExchangeGroup,
    hostname_valid: primary.hostnameValid,
    chain_valid: primary.authorized,
    authorization_error: primary.authorizationError,
    presented_chain: presentedChain,
    validated_chain: validatedChain,
    alternate_chains: alternateChains,
    mtc_observed: false,
    mtc_validated: false,
    mtc_detail: null,
    capabilities,
  };
}

export async function runProbeBatch(targets, {
  location = 'local',
  trigger = 'manual',
  concurrency = 6,
  timeoutMs = 8000,
  runId = crypto.randomUUID(),
} = {}) {
  const capabilities = detectProbeCapabilities();
  const startedAt = new Date().toISOString();
  const observations = new Array(targets.length);
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const idx = cursor++;
      observations[idx] = await probeEndpoint(targets[idx], { location, capabilities, timeoutMs });
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, targets.length || 1)) }, () => worker());
  await Promise.all(workers);

  const finishedAt = new Date().toISOString();
  return {
    run_id: runId,
    probe_location: location,
    probe_version: PROBE_VERSION,
    node_version: process.version,
    openssl_version: process.versions.openssl || 'unknown',
    capabilities,
    trigger,
    started_at: startedAt,
    finished_at: finishedAt,
    detail: `Probed ${targets.length} target(s) from ${location}.`,
    observations,
  };
}

function parseArgs(argv) {
  const opts = {
    hosts: [],
    targetsFile: null,
    apiUrl: process.env.CFLAB_API_URL || null,
    submit: false,
    outFile: null,
    location: process.env.TLS_PROBE_LOCATION || 'local',
    trigger: 'manual',
    concurrency: 6,
    timeoutMs: 8000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host') opts.hosts.push(argv[++i]);
    else if (arg === '--targets') opts.targetsFile = argv[++i];
    else if (arg === '--api-url') opts.apiUrl = argv[++i];
    else if (arg === '--submit') opts.submit = true;
    else if (arg === '--out') opts.outFile = argv[++i];
    else if (arg === '--location') opts.location = argv[++i];
    else if (arg === '--trigger') opts.trigger = argv[++i];
    else if (arg === '--concurrency') opts.concurrency = Number(argv[++i]);
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

async function fetchTargetsFromApi(apiUrl, token) {
  const url = `${apiUrl.replace(/\/$/, '')}/api/tls/targets`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  const data = await res.json();
  return data.targets || [];
}

async function submitRunToApi(apiUrl, token, payload) {
  const url = `${apiUrl.replace(/\/$/, '')}/api/tls/ingest`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${url} failed with HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/tls/probe.mjs [--host <h>] [--targets <file>] [--api-url <url>] [--submit] [--out <file>] [--location <name>] [--trigger <scheduled|manual|ci|local>]');
    return;
  }

  const token = process.env.TLS_PROBE_INGEST_TOKEN || process.env.CFLAB_ADMIN_TOKEN || '';
  let targets = [];
  if (opts.hosts.length > 0) {
    targets = opts.hosts.map(raw => {
      const [h, p] = String(raw).split(':');
      const port = p ? Number(p) : 443;
      return { id: `${h.toLowerCase()}:${port}`, hostname: h.toLowerCase(), port };
    });
  } else if (opts.targetsFile) {
    const parsed = JSON.parse(readFileSync(opts.targetsFile, 'utf8'));
    targets = Array.isArray(parsed) ? parsed : (parsed.targets || []);
  } else if (opts.apiUrl) {
    if (!token) throw new Error('TLS_PROBE_INGEST_TOKEN (or CFLAB_ADMIN_TOKEN) is required to fetch targets from --api-url');
    targets = await fetchTargetsFromApi(opts.apiUrl, token);
  } else {
    throw new Error('Specify --host, --targets <file>, or --api-url <url>');
  }

  const run = await runProbeBatch(targets, {
    location: opts.location,
    trigger: opts.trigger,
    concurrency: opts.concurrency,
    timeoutMs: opts.timeoutMs,
  });

  if (opts.outFile) {
    mkdirSync(dirname(opts.outFile), { recursive: true });
    writeFileSync(opts.outFile, `${JSON.stringify(run, null, 2)}\n`);
  }

  const okCount = run.observations.filter(o => o.dns_ok && o.tls_ok).length;
  console.log(`TLS probe run ${run.run_id} (${run.probe_location}): ${okCount}/${run.observations.length} reachable`);

  if (opts.submit) {
    if (!opts.apiUrl) throw new Error('--submit requires --api-url (or CFLAB_API_URL)');
    if (!token) throw new Error('--submit requires TLS_PROBE_INGEST_TOKEN (or CFLAB_ADMIN_TOKEN)');
    const result = await submitRunToApi(opts.apiUrl, token, run);
    console.log(`Submitted to ${opts.apiUrl}: ingested=${result.observations_ingested}, duplicates=${result.observations_skipped}, alerts_opened=${result.alerts_opened}, alerts_resolved=${result.alerts_resolved}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(`TLS probe failed: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
