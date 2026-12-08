// Phase 4 — Bounded, SSRF-safe, allowlist-only read-only operational monitoring.
//
// Invariants enforced here:
//   * Only probes URLs explicitly declared in the active reviewed registry snapshot.
//   * Rejects non-https, loopback, private, IP-literal, credentialed, or arbitrary URLs.
//   * Manual redirect handling (max 3 hops); redirect targets must remain within
//     the destination's declared public HTTPS origins.
//   * Bounded timeout, streaming byte cap, bounded concurrency, per-target failure isolation.
//   * Distinguishes editorial publication, software deployment, data refresh,
//     latest observation, expected next publication, and expected next preparation.
//   * On-demand publications are NEVER marked stale merely for being quiet.
//   * An unavailable feed does NOT prove the destination is down.
//   * Notifications remain disabled by default.

import { extractAllowedProbeUrls, isPublicHttpsUrl } from './schema';
import { getActiveDestinationsRaw, getPublishingSettings } from './storage';
import type {
  MonitorRunSummary,
  ObservationRecord,
  ObservationSourceType,
  ObservationStatus,
  RegistryDestination,
} from './types';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const MAX_REDIRECTS = 3;
const DEFAULT_USER_AGENT = 'CFLab-Publishing-Monitor/1.0 (+https://cflab.aismallbizguru.com/publishing)';

export interface SingleProbeResult {
  url: string;
  source_type: ObservationSourceType;
  ok: boolean;
  http_status: number | null;
  duration_ms: number;
  error_code: string | null;
  truncated: boolean;
  editorial_published_at: string | null;
  editorial_title: string | null;
  editorial_url: string | null;
  deployment_revision: string | null;
  deployment_at: string | null;
  data_refresh_at: string | null;
  item_count: number | null;
  detail: string;
}

export function allowedOriginsForDestination(dest: RegistryDestination): Set<string> {
  const origins = new Set<string>();
  const add = (u: string | null | undefined) => {
    if (!u) return;
    const checked = isPublicHttpsUrl(u);
    if (checked.ok) origins.add(checked.parsed.origin);
  };
  add(dest.canonical_url);
  for (const u of dest.alternate_urls) add(u);
  for (const u of dest.endpoints.feeds) add(u);
  for (const u of dest.endpoints.sitemaps) add(u);
  for (const u of dest.endpoints.manifests) add(u);
  add(dest.endpoints.version);
  add(dest.endpoints.health);
  return origins;
}

export function isUrlAllowedForDestination(url: string, dest: RegistryDestination): { ok: true; parsed: URL } | { ok: false; reason: string } {
  const checked = isPublicHttpsUrl(url);
  if (!checked.ok) return checked;
  const declared = new Set(extractAllowedProbeUrls(dest).map(p => p.url));
  if (!declared.has(url)) {
    return { ok: false, reason: 'URL is not in the destination declared endpoint allowlist' };
  }
  return checked;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean; bytes: number }> {
  if (!response.body) {
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    return { text: truncated ? raw.slice(0, maxBytes) : raw, truncated, bytes: Math.min(raw.length, maxBytes) };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return { text: new TextDecoder('utf-8').decode(combined), truncated, bytes: total };
}

function parseIsoDate(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  // Reject wildly out-of-range dates
  if (ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null;
  return new Date(ms).toISOString();
}

function stripCdata(value: string): string {
  return value.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

export function parseFeedXml(xml: string): {
  kind: 'rss_feed' | 'atom_feed';
  item_count: number;
  latest_published_at: string | null;
  latest_title: string | null;
  latest_url: string | null;
} | null {
  const isAtom = /<feed[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const isRss = /<rss[\s>]/i.test(xml) || /<channel[\s>]/i.test(xml);
  if (!isAtom && !isRss) return null;

  const blockRe = isAtom ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const items: { published: string | null; title: string | null; url: string | null }[] = [];
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const dateMatch = isAtom
      ? /<(?:published|updated)[^>]*>([\s\S]*?)<\/(?:published|updated)>/i.exec(block)
      : /<(?:pubDate|dc:date|date)[^>]*>([\s\S]*?)<\/(?:pubDate|dc:date|date)>/i.exec(block);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    let url: string | null = null;
    if (isAtom) {
      const linkHref = /<link[^>]+href=["']([^"']+)["']/i.exec(block);
      url = linkHref?.[1] ? linkHref[1].trim() : null;
    } else {
      const linkTag = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block);
      url = linkTag?.[1] ? stripCdata(linkTag[1]) : null;
    }
    const safeUrl = url && isPublicHttpsUrl(url).ok ? url : null;
    items.push({
      published: dateMatch?.[1] ? parseIsoDate(stripCdata(dateMatch[1])) : null,
      title: titleMatch?.[1] ? stripCdata(titleMatch[1]).slice(0, 180) : null,
      url: safeUrl,
    });
  }

  let latest = items[0] ?? null;
  for (const item of items) {
    if (item.published && (!latest?.published || item.published > latest.published)) {
      latest = item;
    }
  }
  return {
    kind: isAtom ? 'atom_feed' : 'rss_feed',
    item_count: items.length,
    latest_published_at: latest?.published ?? null,
    latest_title: latest?.title ?? null,
    latest_url: latest?.url ?? null,
  };
}

export function parseSitemapXml(xml: string): { url_count: number; latest_lastmod: string | null } | null {
  if (!/<(?:urlset|sitemapindex)[\s>]/i.test(xml)) return null;
  const urlMatches = xml.match(/<(?:url|sitemap)\b/gi);
  const lastmodRe = /<lastmod[^>]*>([\s\S]*?)<\/lastmod>/gi;
  let newest: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = lastmodRe.exec(xml)) !== null) {
    if (!m[1]) continue;
    const iso = parseIsoDate(stripCdata(m[1]));
    if (iso && (!newest || iso > newest)) newest = iso;
  }
  return { url_count: urlMatches ? urlMatches.length : 0, latest_lastmod: newest };
}

export function parseVersionJson(text: string): { revision: string | null; version: string | null; deployed_at: string | null } | null {
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const rev = typeof obj.commit === 'string' ? obj.commit : (typeof obj.revision === 'string' ? obj.revision : null);
    const ver = typeof obj.version === 'string' ? obj.version : null;
    const dep = parseIsoDate(
      typeof obj.deployed_at === 'string' ? obj.deployed_at : (typeof obj.built_at === 'string' ? obj.built_at : null),
    );
    if (!rev && !ver) return null;
    return { revision: rev ? rev.slice(0, 64) : null, version: ver ? ver.slice(0, 40) : null, deployed_at: dep };
  } catch {
    return null;
  }
}

export function parseManifestJson(text: string): {
  data_refresh_at: string | null;
  editorial_published_at: string | null;
  editorial_title: string | null;
  revision: string | null;
  summary: string;
} | null {
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

    const generatedAt = parseIsoDate(
      typeof obj.generated_at === 'string' ? obj.generated_at
        : typeof obj.generated_at_utc === 'string' ? obj.generated_at_utc
          : typeof obj.generatedAt === 'string' ? obj.generatedAt
            : typeof obj.updated_at === 'string' ? obj.updated_at : null,
    );
    const revision = typeof obj.release_id === 'string' ? obj.release_id.slice(0, 40)
      : typeof obj.datasetVersion === 'string' ? obj.datasetVersion.slice(0, 40)
        : typeof obj.artifact_id === 'string' ? obj.artifact_id.slice(0, 48) : null;

    let editorialAt: string | null = null;
    let editorialTitle: string | null = null;
    if (Array.isArray(obj.edition_index) && obj.edition_index.length > 0 && typeof obj.edition_index[0] === 'object' && obj.edition_index[0] !== null) {
      const first = obj.edition_index[0] as Record<string, unknown>;
      editorialAt = parseIsoDate(
        typeof first.published_at_utc === 'string' ? first.published_at_utc
          : typeof first.edition_date === 'string' ? first.edition_date : null,
      );
      editorialTitle = typeof first.title === 'string' ? first.title.slice(0, 140) : null;
    }

    const parts: string[] = [];
    if (typeof obj.schema === 'string') parts.push(`schema=${obj.schema}`);
    else if (typeof obj.schema_version === 'string' || typeof obj.schema_version === 'number') parts.push(`schema=${String(obj.schema_version)}`);
    else if (typeof obj.schemaVersion === 'number') parts.push(`schemaVersion=${obj.schemaVersion}`);
    if (revision) parts.push(`id=${revision.slice(0, 16)}`);
    if (generatedAt) parts.push(`generated=${generatedAt}`);

    return {
      data_refresh_at: generatedAt,
      editorial_published_at: editorialAt,
      editorial_title: editorialTitle,
      revision,
      summary: parts.join(', ') || 'Valid JSON manifest',
    };
  } catch {
    return null;
  }
}

export async function probeAllowedUrl(
  url: string,
  sourceType: ObservationSourceType,
  dest: RegistryDestination,
  options: { timeoutMs: number; maxBytes: number; fetchImpl: FetchLike },
): Promise<SingleProbeResult> {
  const start = Date.now();
  const baseFail = (error_code: string, detail: string, http_status: number | null = null): SingleProbeResult => ({
    url,
    source_type: sourceType,
    ok: false,
    http_status,
    duration_ms: Math.max(0, Date.now() - start),
    error_code,
    truncated: false,
    editorial_published_at: null,
    editorial_title: null,
    editorial_url: null,
    deployment_revision: null,
    deployment_at: null,
    data_refresh_at: null,
    item_count: null,
    detail,
  });

  const allowCheck = isUrlAllowedForDestination(url, dest);
  if (!allowCheck.ok) {
    return baseFail('url_not_allowlisted', allowCheck.reason);
  }

  const allowedOrigins = allowedOriginsForDestination(dest);
  let currentUrl = url;
  let response: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), options.timeoutMs);
    try {
      response = await options.fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: sourceType === 'rss_feed' || sourceType === 'atom_feed' || sourceType === 'sitemap'
            ? 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9'
            : 'application/json, text/plain;q=0.5',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
      return baseFail(isTimeout ? 'probe_timeout' : 'network_error', isTimeout ? `Timed out after ${options.timeoutMs}ms` : 'Network request failed');
    }
    clearTimeout(timer);

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc) return baseFail('invalid_redirect', `HTTP ${response.status} without Location header`, response.status);
      if (hop === MAX_REDIRECTS) return baseFail('too_many_redirects', `Exceeded max ${MAX_REDIRECTS} redirects`, response.status);
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        return baseFail('invalid_redirect', 'Malformed redirect Location', response.status);
      }
      const nextCheck = isPublicHttpsUrl(nextUrl.toString());
      if (!nextCheck.ok) {
        return baseFail('redirect_blocked_ssrf', `Blocked redirect target: ${nextCheck.reason}`, response.status);
      }
      if (!allowedOrigins.has(nextCheck.parsed.origin)) {
        return baseFail('redirect_outside_allowlist', `Blocked cross-origin redirect to ${nextCheck.parsed.origin}`, response.status);
      }
      currentUrl = nextCheck.parsed.toString();
      continue;
    }
    break;
  }

  if (!response) return baseFail('network_error', 'No response received');
  if (response.status < 200 || response.status >= 300) {
    return baseFail(`http_${response.status}`, `HTTP ${response.status}`, response.status);
  }

  const { text, truncated } = await readBoundedText(response, options.maxBytes);
  const duration_ms = Math.max(0, Date.now() - start);
  const lastModified = parseIsoDate(response.headers.get('last-modified'));

  if (sourceType === 'rss_feed' || sourceType === 'atom_feed') {
    const parsed = parseFeedXml(text);
    if (!parsed) {
      return {
        ...baseFail('invalid_feed_xml', 'Response was HTTP 200 but not valid RSS/Atom XML', response.status),
        duration_ms,
        truncated,
      };
    }
    return {
      url,
      source_type: parsed.kind,
      ok: true,
      http_status: response.status,
      duration_ms,
      error_code: null,
      truncated,
      editorial_published_at: parsed.latest_published_at,
      editorial_title: parsed.latest_title,
      editorial_url: parsed.latest_url,
      deployment_revision: null,
      deployment_at: null,
      data_refresh_at: null,
      item_count: parsed.item_count,
      detail: `${parsed.kind === 'atom_feed' ? 'Atom' : 'RSS'} feed OK (${parsed.item_count} item(s))${parsed.latest_published_at ? `, latest ${parsed.latest_published_at}` : ''}`,
    };
  }

  if (sourceType === 'sitemap') {
    const parsed = parseSitemapXml(text);
    if (!parsed) {
      return {
        ...baseFail('invalid_sitemap_xml', 'Response was HTTP 200 but not valid sitemap XML', response.status),
        duration_ms,
        truncated,
      };
    }
    return {
      url,
      source_type: 'sitemap',
      ok: true,
      http_status: response.status,
      duration_ms,
      error_code: null,
      truncated,
      editorial_published_at: null,
      editorial_title: null,
      editorial_url: null,
      deployment_revision: null,
      deployment_at: null,
      data_refresh_at: parsed.latest_lastmod,
      item_count: parsed.url_count,
      detail: `Sitemap OK (${parsed.url_count} URL(s))${parsed.latest_lastmod ? `, latest lastmod ${parsed.latest_lastmod}` : ''}`,
    };
  }

  if (sourceType === 'version_endpoint') {
    const parsed = parseVersionJson(text);
    if (!parsed) {
      return {
        ...baseFail('invalid_version_json', 'Version endpoint did not return JSON with commit/revision', response.status),
        duration_ms,
        truncated,
      };
    }
    return {
      url,
      source_type: 'version_endpoint',
      ok: true,
      http_status: response.status,
      duration_ms,
      error_code: null,
      truncated,
      editorial_published_at: null,
      editorial_title: null,
      editorial_url: null,
      deployment_revision: parsed.revision,
      deployment_at: parsed.deployed_at ?? lastModified,
      data_refresh_at: null,
      item_count: null,
      detail: `Version endpoint OK${parsed.revision ? ` (rev ${parsed.revision.slice(0, 12)})` : ''}`,
    };
  }

  if (sourceType === 'health_endpoint') {
    let detail = 'Health endpoint OK';
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      if (obj.status && String(obj.status).toLowerCase() !== 'ok' && String(obj.status).toLowerCase() !== 'healthy') {
        return {
          ...baseFail('unhealthy_status', `Health endpoint reported status='${String(obj.status)}'`, response.status),
          duration_ms,
          truncated,
        };
      }
      if (typeof obj.service === 'string') detail = `Health OK (service=${obj.service})`;
    } catch {
      return {
        ...baseFail('invalid_health_json', 'Health endpoint returned non-JSON payload', response.status),
        duration_ms,
        truncated,
      };
    }
    return {
      url,
      source_type: 'health_endpoint',
      ok: true,
      http_status: response.status,
      duration_ms,
      error_code: null,
      truncated,
      editorial_published_at: null,
      editorial_title: null,
      editorial_url: null,
      deployment_revision: null,
      deployment_at: lastModified,
      data_refresh_at: null,
      item_count: null,
      detail,
    };
  }

  // Manifest JSON
  const manifest = parseManifestJson(text);
  if (!manifest) {
    return {
      ...baseFail('invalid_manifest_json', 'Manifest endpoint returned non-JSON payload', response.status),
      duration_ms,
      truncated,
    };
  }
  return {
    url,
    source_type: 'manifest',
    ok: true,
    http_status: response.status,
    duration_ms,
    error_code: null,
    truncated,
    editorial_published_at: manifest.editorial_published_at,
    editorial_title: manifest.editorial_title,
    editorial_url: null,
    deployment_revision: manifest.revision,
    deployment_at: null,
    data_refresh_at: manifest.data_refresh_at,
    item_count: null,
    detail: `Manifest OK (${manifest.summary})`,
  };
}

export function computeExpectedNext(dest: RegistryDestination, latestPublishedOrRefresh: string | null, now: Date): {
  expected_next_publication_at: string | null;
  expected_next_prep_at: string | null;
} {
  let nextPub: string | null = null;
  if (
    (dest.publishing_cadence.mode === 'scheduled' || dest.publishing_cadence.mode === 'continuous')
    && dest.publishing_cadence.expected_interval_hours
  ) {
    const anchorMs = latestPublishedOrRefresh ? Date.parse(latestPublishedOrRefresh) : now.getTime();
    if (!Number.isNaN(anchorMs)) {
      const intervalMs = dest.publishing_cadence.expected_interval_hours * 3600 * 1000;
      let candidate = anchorMs + intervalMs;
      // If we are anchored from a known historical publish, show the next window after it
      // (even if overdue, so operators can see when it was expected).
      nextPub = new Date(candidate).toISOString();
    }
  }

  let nextPrep: string | null = null;
  if (dest.editorial_preparation_cadence.mode === 'scheduled' && dest.editorial_preparation_cadence.schedule) {
    const sched = dest.editorial_preparation_cadence.schedule.toLowerCase();
    if (sched.includes('monday')) {
      // Compute next Monday 14:00 UTC (~08:00 America/Chicago) deterministically from `now`.
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 14, 0, 0));
      const day = d.getUTCDay(); // 0 Sun, 1 Mon
      let delta = (1 - day + 7) % 7;
      if (delta === 0 && d.getTime() <= now.getTime()) delta = 7;
      d.setUTCDate(d.getUTCDate() + delta);
      nextPrep = d.toISOString();
    } else if (sched.includes('daily')) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 14, 0, 0));
      nextPrep = d.toISOString();
    }
  }

  return { expected_next_publication_at: nextPub, expected_next_prep_at: nextPrep };
}

export function classifyDestinationObservation(
  dest: RegistryDestination,
  probeResults: SingleProbeResult[],
  now: Date,
): {
  status: ObservationStatus;
  primary_source: ObservationSourceType;
  primary_url: string | null;
  http_status: number | null;
  duration_ms: number | null;
  latest_editorial_published_at: string | null;
  latest_editorial_title: string | null;
  latest_editorial_url: string | null;
  latest_deployment_at: string | null;
  latest_deployment_revision: string | null;
  latest_data_refresh_at: string | null;
  expected_next_publication_at: string | null;
  expected_next_prep_at: string | null;
  evidence_summary: string;
  error_code: string | null;
} {
  // Non-monitored categories & lifecycles
  if (
    dest.lifecycle_status === 'retired'
    || dest.lifecycle_status === 'dormant'
    || dest.category === 'social_channel'
    || (dest.category === 'media_channel' && probeResults.length === 0)
  ) {
    return {
      status: 'not_applicable',
      primary_source: 'none',
      primary_url: null,
      http_status: null,
      duration_ms: null,
      latest_editorial_published_at: null,
      latest_editorial_title: null,
      latest_editorial_url: null,
      latest_deployment_at: null,
      latest_deployment_revision: null,
      latest_data_refresh_at: null,
      expected_next_publication_at: null,
      expected_next_prep_at: computeExpectedNext(dest, null, now).expected_next_prep_at,
      evidence_summary: `Monitoring not applicable (${dest.classification}).`,
      error_code: null,
    };
  }

  if (probeResults.length === 0) {
    return {
      status: 'unknown',
      primary_source: 'none',
      primary_url: null,
      http_status: null,
      duration_ms: null,
      latest_editorial_published_at: null,
      latest_editorial_title: null,
      latest_editorial_url: null,
      latest_deployment_at: null,
      latest_deployment_revision: null,
      latest_data_refresh_at: null,
      expected_next_publication_at: null,
      expected_next_prep_at: computeExpectedNext(dest, null, now).expected_next_prep_at,
      evidence_summary: 'No public feed, sitemap, manifest, version, or health endpoint declared; operational state is unknown.',
      error_code: 'no_observable_endpoints',
    };
  }

  const succeeded = probeResults.filter(r => r.ok);
  const failed = probeResults.filter(r => !r.ok);

  let latestEditorialAt: string | null = null;
  let latestEditorialTitle: string | null = null;
  let latestEditorialUrl: string | null = null;
  let latestDeployRev: string | null = null;
  let latestDeployAt: string | null = null;
  let latestDataRefreshAt: string | null = null;

  for (const r of succeeded) {
    if (r.editorial_published_at && (!latestEditorialAt || r.editorial_published_at > latestEditorialAt)) {
      latestEditorialAt = r.editorial_published_at;
      latestEditorialTitle = r.editorial_title;
      latestEditorialUrl = r.editorial_url;
    }
    if (r.deployment_revision && !latestDeployRev) {
      latestDeployRev = r.deployment_revision;
    }
    if (r.deployment_at && (!latestDeployAt || r.deployment_at > latestDeployAt)) {
      latestDeployAt = r.deployment_at;
    }
    if (r.data_refresh_at && (!latestDataRefreshAt || r.data_refresh_at > latestDataRefreshAt)) {
      latestDataRefreshAt = r.data_refresh_at;
    }
  }

  const primary = succeeded[0] ?? failed[0]!;
  const totalDuration = probeResults.reduce((acc, p) => acc + p.duration_ms, 0);
  const freshnessAnchor = dest.category === 'editorial_publication'
    ? latestEditorialAt
    : (latestDataRefreshAt ?? latestEditorialAt);
  const { expected_next_publication_at, expected_next_prep_at } = computeExpectedNext(dest, freshnessAnchor, now);

  // Case 1: Every configured probe failed
  if (succeeded.length === 0) {
    const onlyFeedProbed = failed.every(f => f.source_type === 'rss_feed' || f.source_type === 'atom_feed');
    return {
      status: onlyFeedProbed ? 'unknown' : 'failed',
      primary_source: primary.source_type,
      primary_url: primary.url,
      http_status: primary.http_status,
      duration_ms: totalDuration,
      latest_editorial_published_at: null,
      latest_editorial_title: null,
      latest_editorial_url: null,
      latest_deployment_at: null,
      latest_deployment_revision: null,
      latest_data_refresh_at: null,
      expected_next_publication_at,
      expected_next_prep_at,
      evidence_summary: onlyFeedProbed
        ? `Feed probe unavailable (${primary.detail}). An unavailable feed does not prove the destination is down.`
        : `All ${failed.length} allowlisted probe(s) failed (${failed.map(f => `${f.source_type}: ${f.detail}`).join('; ')}).`,
      error_code: primary.error_code,
    };
  }

  // Case 2: Partial probe failure (e.g. feed unavailable while sitemap/version/health succeeded)
  if (failed.length > 0) {
    const failedFeeds = failed.filter(f => f.source_type === 'rss_feed' || f.source_type === 'atom_feed');
    const summaryParts = [
      `${succeeded.length}/${probeResults.length} probes succeeded`,
      ...succeeded.map(s => s.detail),
      ...failed.map(f => `${f.source_type} failed (${f.detail})`),
    ];
    if (failedFeeds.length > 0) {
      summaryParts.push('An unavailable feed does not prove the destination is down.');
    }
    return {
      status: 'unknown',
      primary_source: primary.source_type,
      primary_url: primary.url,
      http_status: primary.http_status,
      duration_ms: totalDuration,
      latest_editorial_published_at: latestEditorialAt,
      latest_editorial_title: latestEditorialTitle,
      latest_editorial_url: latestEditorialUrl,
      latest_deployment_at: latestDeployAt,
      latest_deployment_revision: latestDeployRev,
      latest_data_refresh_at: latestDataRefreshAt,
      expected_next_publication_at,
      expected_next_prep_at,
      evidence_summary: summaryParts.join(' · '),
      error_code: failed[0]!.error_code,
    };
  }

  // Case 3: All probes succeeded — evaluate staleness ONLY for scheduled/continuous cadences!
  // On-demand publications MUST NEVER be marked stale merely because they have been quiet.
  const cadenceMode = dest.publishing_cadence.mode;
  const staleAfterHours = dest.publishing_cadence.stale_after_hours;

  if ((cadenceMode === 'scheduled' || cadenceMode === 'continuous') && staleAfterHours !== null) {
    if (!freshnessAnchor) {
      return {
        status: 'unknown',
        primary_source: primary.source_type,
        primary_url: primary.url,
        http_status: primary.http_status,
        duration_ms: totalDuration,
        latest_editorial_published_at: latestEditorialAt,
        latest_editorial_title: latestEditorialTitle,
        latest_editorial_url: latestEditorialUrl,
        latest_deployment_at: latestDeployAt,
        latest_deployment_revision: latestDeployRev,
        latest_data_refresh_at: latestDataRefreshAt,
        expected_next_publication_at,
        expected_next_prep_at,
        evidence_summary: `${succeeded.map(s => s.detail).join(' · ')} · Reachable, but no content/data freshness timestamp was exposed to evaluate the ${staleAfterHours}h schedule.`,
        error_code: null,
      };
    }

    const ageHours = (now.getTime() - Date.parse(freshnessAnchor)) / (3600 * 1000);
    if (ageHours > staleAfterHours) {
      return {
        status: 'stale',
        primary_source: primary.source_type,
        primary_url: primary.url,
        http_status: primary.http_status,
        duration_ms: totalDuration,
        latest_editorial_published_at: latestEditorialAt,
        latest_editorial_title: latestEditorialTitle,
        latest_editorial_url: latestEditorialUrl,
        latest_deployment_at: latestDeployAt,
        latest_deployment_revision: latestDeployRev,
        latest_data_refresh_at: latestDataRefreshAt,
        expected_next_publication_at,
        expected_next_prep_at,
        evidence_summary: `Latest content/data timestamp (${freshnessAnchor}) is ${ageHours.toFixed(1)}h old, exceeding ${staleAfterHours}h stale threshold. (${succeeded.map(s => s.detail).join(' · ')})`,
        error_code: 'stale_content',
      };
    }
  }

  return {
    status: 'healthy',
    primary_source: primary.source_type,
    primary_url: primary.url,
    http_status: primary.http_status,
    duration_ms: totalDuration,
    latest_editorial_published_at: latestEditorialAt,
    latest_editorial_title: latestEditorialTitle,
    latest_editorial_url: latestEditorialUrl,
    latest_deployment_at: latestDeployAt,
    latest_deployment_revision: latestDeployRev,
    latest_data_refresh_at: latestDataRefreshAt,
    expected_next_publication_at,
    expected_next_prep_at,
    evidence_summary: succeeded.map(s => s.detail).join(' · '),
    error_code: null,
  };
}

async function runWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runPublishingMonitor(
  db: D1Database,
  options: {
    trigger: 'manual' | 'cron';
    triggered_by: string | null;
    destination_id?: string | null;
    fetchImpl?: FetchLike;
    now?: Date;
  },
): Promise<{ run: MonitorRunSummary; observations: ObservationRecord[] }> {
  const now = options.now ?? new Date();
  const startedAt = now.toISOString();
  const settings = await getPublishingSettings(db);
  const { destinations } = await getActiveDestinationsRaw(db);

  const selected = options.destination_id
    ? destinations.filter(d => d.id === options.destination_id)
    : destinations;

  const runId = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO pub_monitor_runs (id, trigger, started_at, finished_at, status, targets_total, triggered_by, notes)
     VALUES (?, ?, ?, NULL, 'running', ?, ?, ?)`,
  ).bind(
    runId,
    options.trigger,
    startedAt,
    selected.length,
    options.triggered_by,
    options.destination_id ? `Single-target bounded run (${options.destination_id})` : 'Full allowlisted portfolio run',
  ).run();

  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));

  const records = await runWithConcurrency(selected, settings.max_concurrency, async dest => {
    const probes = extractAllowedProbeUrls(dest);
    const probeResults: SingleProbeResult[] = [];
    for (const p of probes) {
      try {
        probeResults.push(
          await probeAllowedUrl(p.url, p.source_type, dest, {
            timeoutMs: settings.probe_timeout_ms,
            maxBytes: settings.max_response_bytes,
            fetchImpl,
          }),
        );
      } catch {
        probeResults.push({
          url: p.url,
          source_type: p.source_type,
          ok: false,
          http_status: null,
          duration_ms: 0,
          error_code: 'probe_exception',
          truncated: false,
          editorial_published_at: null,
          editorial_title: null,
          editorial_url: null,
          deployment_revision: null,
          deployment_at: null,
          data_refresh_at: null,
          item_count: null,
          detail: 'Isolated probe exception',
        });
      }
    }

    const classified = classifyDestinationObservation(dest, probeResults, now);
    const obs: ObservationRecord = {
      id: crypto.randomUUID(),
      run_id: runId,
      destination_id: dest.id,
      observed_at: now.toISOString(),
      source_type: classified.primary_source,
      probe_url: classified.primary_url,
      status: classified.status,
      http_status: classified.http_status,
      duration_ms: classified.duration_ms,
      latest_editorial_published_at: classified.latest_editorial_published_at,
      latest_editorial_title: classified.latest_editorial_title,
      latest_editorial_url: classified.latest_editorial_url,
      latest_deployment_at: classified.latest_deployment_at,
      latest_deployment_revision: classified.latest_deployment_revision,
      latest_data_refresh_at: classified.latest_data_refresh_at,
      expected_next_publication_at: classified.expected_next_publication_at,
      expected_next_prep_at: classified.expected_next_prep_at,
      outstanding_reviews_count: null,
      evidence_summary: classified.evidence_summary,
      error_code: classified.error_code,
      raw_evidence: {
        probes: probeResults.map(r => ({
          url: r.url,
          source_type: r.source_type,
          ok: r.ok,
          http_status: r.http_status,
          duration_ms: r.duration_ms,
          error_code: r.error_code,
          detail: r.detail,
        })),
      },
    };
    return obs;
  });

  const counts = { healthy: 0, stale: 0, failed: 0, unknown: 0, not_applicable: 0 };
  let probed = 0;
  const statements: D1PreparedStatement[] = [];
  for (const obs of records) {
    counts[obs.status] += 1;
    if (obs.source_type !== 'none') probed += 1;
    statements.push(
      db.prepare(
        `INSERT INTO pub_observations (
          id, run_id, destination_id, observed_at, source_type, probe_url, status,
          http_status, duration_ms, latest_editorial_published_at, latest_editorial_title,
          latest_editorial_url, latest_deployment_at, latest_deployment_revision,
          latest_data_refresh_at, expected_next_publication_at, expected_next_prep_at,
          outstanding_reviews_count, evidence_summary, error_code, raw_evidence_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        obs.id,
        obs.run_id,
        obs.destination_id,
        obs.observed_at,
        obs.source_type,
        obs.probe_url,
        obs.status,
        obs.http_status,
        obs.duration_ms,
        obs.latest_editorial_published_at,
        obs.latest_editorial_title,
        obs.latest_editorial_url,
        obs.latest_deployment_at,
        obs.latest_deployment_revision,
        obs.latest_data_refresh_at,
        obs.expected_next_publication_at,
        obs.expected_next_prep_at,
        obs.outstanding_reviews_count,
        obs.evidence_summary,
        obs.error_code,
        JSON.stringify(obs.raw_evidence),
      ),
    );
  }

  const finishedAt = new Date().toISOString();
  const runStatus: MonitorRunSummary['status'] = counts.failed > 0 && counts.healthy === 0 && probed > 0
    ? 'failed'
    : counts.failed > 0 ? 'partial' : 'ok';

  statements.push(
    db.prepare(
      `UPDATE pub_monitor_runs
       SET finished_at = ?, status = ?, targets_probed = ?, targets_healthy = ?,
           targets_stale = ?, targets_failed = ?, targets_unknown = ?, targets_not_applicable = ?
       WHERE id = ?`,
    ).bind(
      finishedAt,
      runStatus,
      probed,
      counts.healthy,
      counts.stale,
      counts.failed,
      counts.unknown,
      counts.not_applicable,
      runId,
    ),
  );

  if (statements.length > 0) {
    await db.batch(statements);
  }

  const run: MonitorRunSummary = {
    id: runId,
    trigger: options.trigger,
    started_at: startedAt,
    finished_at: finishedAt,
    status: runStatus,
    targets_total: selected.length,
    targets_probed: probed,
    targets_healthy: counts.healthy,
    targets_stale: counts.stale,
    targets_failed: counts.failed,
    targets_unknown: counts.unknown,
    targets_not_applicable: counts.not_applicable,
    triggered_by: options.triggered_by,
    notes: options.destination_id ? `Single-target bounded run (${options.destination_id})` : 'Full allowlisted portfolio run',
  };
  return { run, observations: records };
}

export async function runPublishingDailyMaintenance(
  db: D1Database,
  options?: { fetchImpl?: FetchLike; now?: Date },
): Promise<{ skipped: boolean; reason?: string; run?: MonitorRunSummary }> {
  const settings = await getPublishingSettings(db);
  if (!settings.monitoring_enabled) {
    return { skipped: true, reason: 'monitoring_disabled' };
  }
  const { snapshot } = await getActiveDestinationsRaw(db);
  if (!snapshot) {
    return { skipped: true, reason: 'no_active_snapshot' };
  }
  const { run } = await runPublishingMonitor(db, {
    trigger: 'cron',
    triggered_by: 'daily-cron',
    fetchImpl: options?.fetchImpl,
    now: options?.now,
  });
  // Prune observations older than 180 days (keep bounded D1 size)
  const cutoff = new Date((options?.now ?? new Date()).getTime() - 180 * 86400 * 1000).toISOString();
  await db.prepare('DELETE FROM pub_observations WHERE observed_at < ?').bind(cutoff).run();
  return { skipped: false, run };
}
