#!/usr/bin/env node
// Lightweight, read-only provider intelligence monitor for authoritative TLS &
// Web PKI primary sources.
//
// Collects updates from official RSS/Atom feeds and living specification pages,
// filters strictly for relevant cryptographic/certificate/PQC/MTC keywords,
// deduplicates by canonical URL and content hash, distinguishes publication
// dates from effective dates, and submits candidates to CF Lab as
// `review_status: "pending_review"`.
//
// Provider announcements NEVER modify executable compliance policies (`tls_policies`).
//
// Usage:
//   node scripts/tls/intel-collect.mjs [--out intel.json] [--api-url <url> --submit]

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const INTEL_SOURCES = [
  {
    id: 'google-security-rss',
    provider: 'Google Chrome',
    category: 'browser_policy',
    kind: 'feed',
    url: 'https://blog.google/security/rss/',
    confidence: 'verified_primary',
    applicability: 'Browser trust requirements affecting all public portfolio HTTPS endpoints.',
  },
  {
    id: 'chrome-root-policy',
    provider: 'Chrome Root Program',
    category: 'browser_policy',
    kind: 'page',
    url: 'https://googlechrome.github.io/chromerootprogram/crp/policy',
    confidence: 'verified_primary',
    applicability: 'Authoritative Chrome Root Program X.509 policy governing all trusted public CAs.',
  },
  {
    id: 'chrome-cqrp-testing',
    provider: 'Chrome Root Program',
    category: 'standard',
    kind: 'page',
    url: 'https://googlechrome.github.io/chromerootprogram/cqrp/testing/',
    confidence: 'draft_standard',
    applicability: 'Chrome Quantum-resistant Root Program (MTC) testing and production readiness status.',
  },
  {
    id: 'cloudflare-blog-rss',
    provider: 'Cloudflare',
    category: 'hosting_provider',
    kind: 'feed',
    url: 'https://blog.cloudflare.com/rss/',
    confidence: 'provider_commitment',
    applicability: 'Covers 43 Cloudflare Workers, Pages, R2, and proxied custom-domain endpoints.',
  },
  {
    id: 'letsencrypt-feed',
    provider: "Let's Encrypt",
    category: 'ca_plan',
    kind: 'feed',
    url: 'https://letsencrypt.org/feed.xml',
    confidence: 'verified_primary',
    applicability: "Covers GitHub Pages (YR1) and Cloudflare Let's Encrypt (YE1/YE2) endpoints.",
  },
  {
    id: 'github-pages-changelog',
    provider: 'GitHub Pages',
    category: 'hosting_provider',
    kind: 'feed',
    url: 'https://github.blog/changelog/feed/',
    requireExtraMatch: /\bgithub pages\b|\bpages\b/i,
    confidence: 'verified_primary',
    applicability: 'Covers hmarquardt.github.io (12 apps), tophatferals.com, and www.tophatferals.com.',
  },
  {
    id: 'gts-pki-goog',
    provider: 'Google Trust Services',
    category: 'ca_plan',
    kind: 'page',
    url: 'https://pki.goog/',
    confidence: 'verified_primary',
    applicability: 'Covers 27 Cloudflare Universal SSL endpoints currently chaining through GTS WE1.',
  },
  {
    id: 'ietf-plants-mtc',
    provider: 'IETF PLANTS WG',
    category: 'standard',
    kind: 'page',
    url: 'https://datatracker.ietf.org/doc/draft-ietf-plants-merkle-tree-certs/',
    confidence: 'draft_standard',
    applicability: 'IETF standardization status for Merkle Tree Certificates (MTCs).',
  },
];

const RELEVANCE_RE = /\b(tls|ssl|https|x\.?509|certificate|cert\b|p-256|p-384|secp256r1|ecdsa|ml-kem|ml-dsa|post-quantum|quantum|merkle tree|mtc\b|root program|root store|acme|sc-081|google trust services|we1|let'?s encrypt)\b/i;

function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toIsoDate(raw) {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function sha256(str) {
  return createHash('sha256').update(str).digest('hex');
}

export function parseFeedItems(xml, source, maxAgeDays = 90) {
  const items = [];
  const cutoffMs = Date.now() - maxAgeDays * 86_400_000;
  const blocks = [...xml.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)];
  for (const match of blocks.slice(0, 30)) {
    const block = match[1];
    const title = decodeXml((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(block) || [])[1] || '');
    const linkHref = (/<link[^>]+href="([^"]+)"/i.exec(block) || [])[1]
      || decodeXml((/<link[^>]*>([\s\S]*?)<\/link>/i.exec(block) || [])[1] || '');
    const pubRaw = decodeXml(
      (/<(?:pubDate|published|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i.exec(block) || [])[1] || '',
    );
    const desc = decodeXml(
      (/<(?:description|summary)[^>]*>([\s\S]*?)<\/(?:description|summary)>/i.exec(block) || [])[1] || '',
    );
    if (!title || !/^https:\/\//.test(linkHref)) continue;
    const haystack = `${title} ${desc}`;
    if (!RELEVANCE_RE.test(haystack)) continue;
    if (source.requireExtraMatch && !source.requireExtraMatch.test(haystack)) continue;
    const publishedAt = toIsoDate(pubRaw) || new Date().toISOString().slice(0, 10);
    const pubMs = Date.parse(`${publishedAt}T00:00:00Z`);
    if (Number.isFinite(pubMs) && pubMs < cutoffMs) continue;
    items.push({
      provider: source.provider,
      category: source.category,
      title: title.slice(0, 200),
      published_at: publishedAt,
      effective_date: null, // Never guess an effective date; human review sets it if stated.
      source_url: linkHref.trim(),
      summary: (desc || title).slice(0, 600),
      affected_technologies: extractTechTags(haystack),
      portfolio_applicability: source.applicability,
      capability_state: 'announced',
      confidence: source.confidence,
      recommended_action: 'Human review required: verify primary source before updating policy or escalation plans.',
      source_hash: sha256(`${linkHref.trim()}|${title}|${publishedAt}`),
    });
  }
  return items;
}

export function parseLivingPage(html, source) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = decodeXml(titleMatch?.[1] || source.id);
  const clean = decodeXml(html.replace(/<(script|style|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, ' '));
  const versionMatch = /(?:Version\s+\d+\.\d+(?:\.\d+)?|draft-ietf-plants-merkle-tree-certs-\d+)/i.exec(clean);
  const updatedMatch = /Last updated:?\s*([A-Za-z]+\s+\d{1,2},\s+\d{4}|\d{4}-\d{2}-\d{2})/i.exec(clean);
  const versionLabel = versionMatch ? versionMatch[0] : title.slice(0, 80);
  const publishedAt = toIsoDate(updatedMatch?.[1]) || new Date().toISOString().slice(0, 10);
  const fingerprintMaterial = `${source.url}|${versionLabel}|${publishedAt}`;
  return [{
    provider: source.provider,
    category: source.category,
    title: `${title.slice(0, 120)} (${versionLabel})`.slice(0, 200),
    published_at: publishedAt,
    effective_date: null,
    source_url: source.url,
    summary: `Monitored primary source snapshot: ${versionLabel}. Last updated metadata: ${updatedMatch?.[1] || 'not explicitly dated'}.`,
    affected_technologies: extractTechTags(`${title} ${versionLabel} ${clean.slice(0, 1500)}`),
    portfolio_applicability: source.applicability,
    capability_state: source.confidence === 'draft_standard' ? 'experimental' : 'announced',
    confidence: source.confidence,
    recommended_action: 'Compare against active policy registry; human review required before any policy version update.',
    source_hash: sha256(fingerprintMaterial),
  }];
}

function extractTechTags(text) {
  const tags = [];
  const checks = [
    ['ECDSA P-256', /\bp-?256|secp256r1/i],
    ['ECDSA P-384', /\bp-?384|secp384r1/i],
    ['ML-KEM', /\bml-?kem|x25519mlkem/i],
    ['ML-DSA', /\bml-?dsa/i],
    ['MTC', /\bmerkle tree|\bmtc\b/i],
    ['ACME/ARI', /\bacme\b|\bari\b/i],
    ['Chrome Root Store', /chrome root/i],
    ['GTS', /google trust services|\bwe1\b/i],
    ['TLS', /\btls\b/i],
  ];
  for (const [label, re] of checks) {
    if (re.test(text)) tags.push(label);
  }
  return tags.length ? tags : ['Web PKI'];
}

export async function collectProviderIntel({ timeoutMs = 10000 } = {}) {
  const collected = [];
  const errors = [];
  for (const source of INTEL_SOURCES) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(source.url, {
        headers: { 'User-Agent': 'CFLab-TLS-Intel-Monitor/1.0 (+https://cflab.aismallbizguru.com)' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        errors.push({ source: source.id, error: `HTTP ${res.status}` });
        continue;
      }
      const text = await res.text();
      const items = source.kind === 'feed' ? parseFeedItems(text, source) : parseLivingPage(text, source);
      collected.push(...items);
    } catch (err) {
      errors.push({ source: source.id, error: err?.message || 'fetch failed' });
    }
  }
  // Deduplicate by (source_url, source_hash)
  const seen = new Set();
  const deduped = [];
  for (const item of collected) {
    const key = `${item.source_url}|${item.source_hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return {
    collected_at: new Date().toISOString(),
    sources_checked: INTEL_SOURCES.length,
    errors,
    items: deduped,
  };
}

function parseArgs(argv) {
  const opts = { outFile: null, apiUrl: process.env.CFLAB_API_URL || null, submit: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') opts.outFile = argv[++i];
    else if (argv[i] === '--api-url') opts.apiUrl = argv[++i];
    else if (argv[i] === '--submit') opts.submit = true;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = await collectProviderIntel();
  if (opts.outFile) {
    mkdirSync(dirname(opts.outFile), { recursive: true });
    writeFileSync(opts.outFile, `${JSON.stringify(result, null, 2)}\n`);
  }
  console.log(`Intel monitor checked ${result.sources_checked} sources: ${result.items.length} relevant item(s), ${result.errors.length} fetch warning(s).`);

  if (opts.submit) {
    const token = process.env.TLS_PROBE_INGEST_TOKEN || '';
    if (!opts.apiUrl || !token) throw new Error('--submit requires --api-url and TLS_PROBE_INGEST_TOKEN');
    const url = `${opts.apiUrl.replace(/\/$/, '')}/api/tls/intel/ingest`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: result.items }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`POST ${url} failed with HTTP ${res.status}: ${text.slice(0, 300)}`);
    console.log('Intel submission result:', text);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(`Intel monitor failed: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
