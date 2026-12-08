// Strict runtime validator and canonical SHA-256 content digest for
// publishing-registry.json (schema_version 2). Mirrors elasticbanana's
// schemas/publishing-registry.schema.json so CFLab never ingests malformed,
// secret-bearing, or dynamic-observation-polluted registry snapshots.

import type {
  AnalyticsProvider,
  AnalyticsStatus,
  Classification,
  DeploymentPlatform,
  EvidenceStatus,
  LifecycleStatus,
  PrepCadenceMode,
  PublicationCategory,
  PublishingCadenceMode,
  RegistryDestination,
  RegistryDocument,
  Visibility,
} from './types';

export const SCHEMA_VERSION = 2;
export const SCHEMA_REF = 'schemas/publishing-registry.schema.json';

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ANALYTICS_SITE_ID_RE = /^as_[A-Za-z0-9]{8,64}$/;

const CATEGORIES = new Set<PublicationCategory>([
  'editorial_publication',
  'research_publication',
  'artifact_library',
  'application',
  'social_channel',
  'media_channel',
  'internal_infrastructure',
  'preview_environment',
]);

const LIFECYCLE_STATUSES = new Set<LifecycleStatus>([
  'active',
  'preview',
  'dormant',
  'retired',
  'unverified_candidate',
]);

const CLASSIFICATIONS = new Set<Classification>([
  'Active editorial publication',
  'Active research publication',
  'Active artifact library',
  'Active application',
  'Social distribution channel',
  'Internal infrastructure',
  'Development or preview environment',
  'Dormant project',
  'Retired property',
  'Unverified candidate',
]);

const VISIBILITIES = new Set<Visibility>(['public', 'authenticated', 'private', 'unverified']);
const REPO_VISIBILITIES = new Set(['public', 'private', 'unknown']);
const PLATFORMS = new Set<DeploymentPlatform>([
  'cloudflare_workers',
  'cloudflare_pages',
  'cloudflare_workers_and_pages',
  'github_pages',
  'third_party_hosted',
  'manual_external',
  'legacy_self_hosted',
  'none',
  'unverified',
]);
const PUB_CADENCE_MODES = new Set<PublishingCadenceMode>(['on_demand', 'scheduled', 'continuous', 'none', 'unverified']);
const PREP_CADENCE_MODES = new Set<PrepCadenceMode>(['on_demand', 'scheduled', 'none', 'unverified']);
const ANALYTICS_PROVIDERS = new Set<AnalyticsProvider>(['cflab', 'none', 'unverified']);
const ANALYTICS_STATUSES = new Set<AnalyticsStatus>(['registered', 'unregistered', 'not_applicable', 'unverified']);
const EVIDENCE_STATUSES = new Set<EvidenceStatus>(['verified', 'documented', 'partial', 'history_only', 'unverified']);
const EVIDENCE_SOURCES = new Set([
  'repo_docs',
  'github_api',
  'cloudflare_api',
  'cflab_analytics',
  'live_http',
  'prior_history',
  'unverified',
]);

const FORBIDDEN_DYNAMIC_KEYS = new Set([
  'last_verified_at',
  'last_observed_at',
  'last_checked_at',
  'last_known_publication_date',
  'last_known_publication_url',
  'last_published_at',
  'last_deployed_at',
  'live_status',
  'http_status',
  'current_commit',
  'observed_at',
  'observation_status',
  'health_status',
]);

const SECRET_KEY_RE = /(?:^|_|-)(?:secret|token|password|passwd|api_?key|private_?key|access_?key|auth_?code|bearer|cookie|session_?id|credential|signing_?key|client_?secret)(?:$|_|-)/i;

const SECRET_VALUE_PATTERNS: [string, RegExp][] = [
  ['aws_access_key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['cflab_token', /\b(?:cfl|cflu)_[A-Za-z0-9_-]{16,}\b/],
  ['provider_secret', /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,})\b/],
  ['private_key_pem', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['bearer_header', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i],
  ['url_credentials', /https?:\/\/[^\s/:@"'<>]+:[^\s/@"'<>]+@/],
  ['credential_assignment', /\b(?:CLOUDFLARE_API_TOKEN|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|DEV_ADMIN_TOKEN|TLS_PROBE_INGEST_TOKEN)\s*[:=]\s*['"]?[A-Za-z0-9_+/=.-]{8,}/i],
];

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isPublicHttpsUrl(value: unknown, allowFragment = false): { ok: true; parsed: URL } | { ok: false; reason: string } {
  if (typeof value !== 'string' || !value || value.length > 500) {
    return { ok: false, reason: 'must be a non-empty https URL string (<= 500 chars)' };
  }
  if (/\s/.test(value)) {
    return { ok: false, reason: 'URL must not contain whitespace' };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: 'malformed URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'URL must use https:' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL must not embed credentials' };
  }
  if (parsed.hash && !allowFragment) {
    return { ok: false, reason: 'URL must not include a fragment' };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || !host.includes('.')) {
    return { ok: false, reason: 'URL must use a public fully qualified domain name' };
  }
  if (
    host === 'localhost'
    || host === 'ip6-localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.invalid')
  ) {
    return { ok: false, reason: 'URL must not target local or reserved hostnames' };
  }
  if (host.startsWith('[') || host.includes(':') || IPV4_RE.test(host)) {
    return { ok: false, reason: 'URL must use a domain name rather than an IP literal' };
  }
  return { ok: true, parsed };
}

export function expectedClassification(category: PublicationCategory, lifecycle: LifecycleStatus): Classification {
  if (lifecycle === 'unverified_candidate') return 'Unverified candidate';
  if (lifecycle === 'retired') return 'Retired property';
  if (lifecycle === 'dormant') return 'Dormant project';
  if (lifecycle === 'preview') return 'Development or preview environment';
  switch (category) {
    case 'editorial_publication': return 'Active editorial publication';
    case 'research_publication': return 'Active research publication';
    case 'artifact_library': return 'Active artifact library';
    case 'application': return 'Active application';
    case 'social_channel':
    case 'media_channel': return 'Social distribution channel';
    case 'internal_infrastructure': return 'Internal infrastructure';
    case 'preview_environment': return 'Development or preview environment';
  }
}

function scanSecretsAndDynamic(node: unknown, path: string, errors: string[]): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      scanSecretsAndDynamic(node[i], `${path}[${i}]`, errors);
    }
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      const next = path ? `${path}.${key}` : key;
      if (FORBIDDEN_DYNAMIC_KEYS.has(key)) {
        errors.push(`${next}: dynamic operational observation key is forbidden in canonical static registry`);
      }
      if (SECRET_KEY_RE.test(key)) {
        errors.push(`${next}: accidental secret-like field name is forbidden`);
      }
      scanSecretsAndDynamic(val, next, errors);
    }
    return;
  }
  if (typeof node === 'string') {
    for (const [rule, pattern] of SECRET_VALUE_PATTERNS) {
      if (pattern.test(node)) {
        errors.push(`${path}: matched forbidden secret pattern (${rule})`);
      }
    }
  }
}

function isNonEmptyString(v: unknown, min = 1, max = 1000): v is string {
  return typeof v === 'string' && v.trim().length >= min && v.length <= max;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkExactKeys(obj: unknown, allowed: string[], path: string, errors: string[]): obj is Record<string, unknown> {
  if (!isObject(obj)) {
    errors.push(`${path}: must be a JSON object`);
    return false;
  }
  const allowedSet = new Set(allowed);
  let ok = true;
  for (const key of allowed) {
    if (!(key in obj)) {
      errors.push(`${path}: missing required field '${key}'`);
      ok = false;
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      errors.push(`${path}: unexpected field '${key}'`);
      ok = false;
    }
  }
  return ok;
}

export function validateRegistryDocument(input: unknown): { ok: true; document: RegistryDocument } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  scanSecretsAndDynamic(input, '', errors);

  if (!checkExactKeys(input, ['schema_version', 'schema_ref', 'registry_revision', 'owner', 'scope', 'policy', 'destinations'], 'root', errors)) {
    return { ok: false, errors };
  }

  if (input.schema_version !== SCHEMA_VERSION) errors.push(`root.schema_version: must equal ${SCHEMA_VERSION}`);
  if (input.schema_ref !== SCHEMA_REF) errors.push(`root.schema_ref: must equal '${SCHEMA_REF}'`);
  if (typeof input.registry_revision !== 'string' || !DATE_RE.test(input.registry_revision)) {
    errors.push('root.registry_revision: must be YYYY-MM-DD');
  }
  if (!isNonEmptyString(input.owner, 1, 120)) errors.push('root.owner: must be a non-empty string');
  if (!isNonEmptyString(input.scope, 10, 500)) errors.push('root.scope: must be 10..500 characters');

  if (checkExactKeys(input.policy, ['coordination_not_replacement', 'automatic_social_posting', 'registry_grants_publish_authority'], 'root.policy', errors)) {
    if (input.policy.coordination_not_replacement !== true) errors.push('root.policy.coordination_not_replacement: must be true');
    if (input.policy.automatic_social_posting !== false) errors.push('root.policy.automatic_social_posting: must be false');
    if (input.policy.registry_grants_publish_authority !== false) errors.push('root.policy.registry_grants_publish_authority: must be false');
  }

  if (!Array.isArray(input.destinations) || input.destinations.length === 0) {
    errors.push('root.destinations: must be a non-empty array');
    return { ok: false, errors };
  }

  const byId = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < input.destinations.length; i += 1) {
    const raw = input.destinations[i];
    let prefix = `destinations[${i}]`;
    if (!checkExactKeys(raw, [
      'id', 'name', 'parent_brand', 'category', 'lifecycle_status', 'classification',
      'visibility', 'canonical_url', 'alternate_urls', 'repository', 'content_source_paths',
      'purpose', 'routing_guidance', 'authoring_workflow', 'validation_commands',
      'publishing_mechanism', 'deployment_workflow', 'approval_requirements',
      'publishing_cadence', 'editorial_preparation_cadence', 'endpoints',
      'social_distribution_targets', 'analytics', 'documentation_refs', 'evidence', 'tags',
    ], prefix, errors)) {
      continue;
    }

    const id = raw.id;
    if (typeof id !== 'string' || !ID_RE.test(id) || id.length < 2 || id.length > 64) {
      errors.push(`${prefix}.id: invalid identifier`);
    } else {
      prefix = `destinations[${id}]`;
      if (byId.has(id)) errors.push(`${prefix}: duplicate destination identifier '${id}'`);
      else byId.set(id, raw);
    }

    if (!isNonEmptyString(raw.name, 1, 120)) errors.push(`${prefix}.name: required`);
    if (!isNonEmptyString(raw.parent_brand, 1, 80)) errors.push(`${prefix}.parent_brand: required`);
    if (!CATEGORIES.has(raw.category as PublicationCategory)) errors.push(`${prefix}.category: unsupported`);
    if (!LIFECYCLE_STATUSES.has(raw.lifecycle_status as LifecycleStatus)) errors.push(`${prefix}.lifecycle_status: unsupported`);
    if (!CLASSIFICATIONS.has(raw.classification as Classification)) {
      errors.push(`${prefix}.classification: unsupported`);
    } else if (CATEGORIES.has(raw.category as PublicationCategory) && LIFECYCLE_STATUSES.has(raw.lifecycle_status as LifecycleStatus)) {
      const exp = expectedClassification(raw.category as PublicationCategory, raw.lifecycle_status as LifecycleStatus);
      if (raw.classification !== exp) {
        errors.push(`${prefix}.classification: '${String(raw.classification)}' does not match expected '${exp}'`);
      }
    }
    if (!VISIBILITIES.has(raw.visibility as Visibility)) errors.push(`${prefix}.visibility: unsupported`);

    if (raw.canonical_url !== null) {
      const u = isPublicHttpsUrl(raw.canonical_url);
      if (!u.ok) errors.push(`${prefix}.canonical_url: ${u.reason}`);
    }

    if (!Array.isArray(raw.alternate_urls)) {
      errors.push(`${prefix}.alternate_urls: must be an array`);
    } else {
      for (let j = 0; j < raw.alternate_urls.length; j += 1) {
        const u = isPublicHttpsUrl(raw.alternate_urls[j]);
        if (!u.ok) errors.push(`${prefix}.alternate_urls[${j}]: ${u.reason}`);
      }
    }

    if (raw.repository !== null) {
      if (checkExactKeys(raw.repository, ['full_name', 'default_branch', 'visibility'], `${prefix}.repository`, errors)) {
        if (typeof raw.repository.full_name !== 'string' || !REPO_RE.test(raw.repository.full_name)) {
          errors.push(`${prefix}.repository.full_name: must be owner/repo`);
        }
        if (!isNonEmptyString(raw.repository.default_branch, 1, 80)) {
          errors.push(`${prefix}.repository.default_branch: required`);
        }
        if (!REPO_VISIBILITIES.has(String(raw.repository.visibility))) {
          errors.push(`${prefix}.repository.visibility: unsupported`);
        }
      }
    }

    if (!Array.isArray(raw.content_source_paths) || !raw.content_source_paths.every(p => isNonEmptyString(p, 1, 200))) {
      errors.push(`${prefix}.content_source_paths: must be array of strings`);
    }
    if (!isNonEmptyString(raw.purpose, 4, 300)) errors.push(`${prefix}.purpose: invalid`);
    if (!isNonEmptyString(raw.routing_guidance, 4, 500)) errors.push(`${prefix}.routing_guidance: invalid`);
    if (!isNonEmptyString(raw.authoring_workflow, 4, 600)) errors.push(`${prefix}.authoring_workflow: invalid`);
    if (!Array.isArray(raw.validation_commands) || !raw.validation_commands.every(c => isNonEmptyString(c, 1, 200))) {
      errors.push(`${prefix}.validation_commands: must be array of strings`);
    }
    if (!isNonEmptyString(raw.publishing_mechanism, 4, 400)) errors.push(`${prefix}.publishing_mechanism: invalid`);
    if (!isNonEmptyString(raw.approval_requirements, 2, 300)) errors.push(`${prefix}.approval_requirements: invalid`);

    if (checkExactKeys(raw.deployment_workflow, ['platform', 'workflow_path', 'gate', 'target'], `${prefix}.deployment_workflow`, errors)) {
      if (!PLATFORMS.has(raw.deployment_workflow.platform as DeploymentPlatform)) errors.push(`${prefix}.deployment_workflow.platform: unsupported`);
      if (raw.deployment_workflow.workflow_path !== null && !isNonEmptyString(raw.deployment_workflow.workflow_path, 1, 200)) {
        errors.push(`${prefix}.deployment_workflow.workflow_path: invalid`);
      }
      if (!isNonEmptyString(raw.deployment_workflow.gate, 2, 300)) errors.push(`${prefix}.deployment_workflow.gate: invalid`);
      if (raw.deployment_workflow.target !== null && !isNonEmptyString(raw.deployment_workflow.target, 1, 200)) {
        errors.push(`${prefix}.deployment_workflow.target: invalid`);
      }
    }

    if (checkExactKeys(raw.publishing_cadence, ['mode', 'schedule', 'expected_interval_hours', 'stale_after_hours', 'notes'], `${prefix}.publishing_cadence`, errors)) {
      const mode = raw.publishing_cadence.mode as PublishingCadenceMode;
      if (!PUB_CADENCE_MODES.has(mode)) errors.push(`${prefix}.publishing_cadence.mode: unsupported`);
      const expH = raw.publishing_cadence.expected_interval_hours;
      const staleH = raw.publishing_cadence.stale_after_hours;
      if (expH !== null && (typeof expH !== 'number' || !Number.isInteger(expH) || expH < 1 || expH > 8760)) {
        errors.push(`${prefix}.publishing_cadence.expected_interval_hours: invalid`);
      }
      if (staleH !== null && (typeof staleH !== 'number' || !Number.isInteger(staleH) || staleH < 1 || staleH > 8760)) {
        errors.push(`${prefix}.publishing_cadence.stale_after_hours: invalid`);
      }
      if (typeof expH === 'number' && typeof staleH === 'number' && staleH < expH) {
        errors.push(`${prefix}.publishing_cadence.stale_after_hours: must be >= expected_interval_hours`);
      }
      if ((mode === 'on_demand' || mode === 'none' || mode === 'unverified') && (expH !== null || staleH !== null)) {
        errors.push(`${prefix}.publishing_cadence: mode '${mode}' must not set expected_interval_hours or stale_after_hours`);
      }
      if (raw.lifecycle_status === 'retired' && mode !== 'none') {
        errors.push(`${prefix}.publishing_cadence.mode: retired property must have mode 'none'`);
      }
    }

    if (checkExactKeys(raw.editorial_preparation_cadence, ['mode', 'schedule', 'timezone', 'notes'], `${prefix}.editorial_preparation_cadence`, errors)) {
      if (!PREP_CADENCE_MODES.has(raw.editorial_preparation_cadence.mode as PrepCadenceMode)) {
        errors.push(`${prefix}.editorial_preparation_cadence.mode: unsupported`);
      }
    }

    if (checkExactKeys(raw.endpoints, ['feeds', 'sitemaps', 'version', 'health', 'manifests'], `${prefix}.endpoints`, errors)) {
      for (const listKey of ['feeds', 'sitemaps', 'manifests'] as const) {
        const list = raw.endpoints[listKey];
        if (!Array.isArray(list)) errors.push(`${prefix}.endpoints.${listKey}: must be array`);
        else {
          for (let j = 0; j < list.length; j += 1) {
            const u = isPublicHttpsUrl(list[j]);
            if (!u.ok) errors.push(`${prefix}.endpoints.${listKey}[${j}]: ${u.reason}`);
          }
        }
      }
      for (const optKey of ['version', 'health'] as const) {
        if (raw.endpoints[optKey] !== null) {
          const u = isPublicHttpsUrl(raw.endpoints[optKey]);
          if (!u.ok) errors.push(`${prefix}.endpoints.${optKey}: ${u.reason}`);
        }
      }
    }

    if (checkExactKeys(raw.analytics, ['provider', 'site_id', 'site_slug', 'status'], `${prefix}.analytics`, errors)) {
      if (!ANALYTICS_PROVIDERS.has(raw.analytics.provider as AnalyticsProvider)) errors.push(`${prefix}.analytics.provider: unsupported`);
      if (!ANALYTICS_STATUSES.has(raw.analytics.status as AnalyticsStatus)) errors.push(`${prefix}.analytics.status: unsupported`);
      if (raw.analytics.site_id !== null && (typeof raw.analytics.site_id !== 'string' || !ANALYTICS_SITE_ID_RE.test(raw.analytics.site_id))) {
        errors.push(`${prefix}.analytics.site_id: invalid`);
      }
      if (raw.analytics.status === 'registered') {
        if (raw.analytics.provider !== 'cflab' || !raw.analytics.site_id) {
          errors.push(`${prefix}.analytics: registered status requires provider 'cflab' and site_id`);
        }
      } else if (raw.analytics.site_id !== null) {
        errors.push(`${prefix}.analytics.site_id: must be null unless registered`);
      }
    }

    if (!Array.isArray(raw.documentation_refs)) {
      errors.push(`${prefix}.documentation_refs: must be array`);
    } else {
      for (let j = 0; j < raw.documentation_refs.length; j += 1) {
        const ref = raw.documentation_refs[j];
        if (checkExactKeys(ref, ['title', 'url', 'repo_path'], `${prefix}.documentation_refs[${j}]`, errors)) {
          if (!isNonEmptyString(ref.title, 1, 120)) errors.push(`${prefix}.documentation_refs[${j}].title: required`);
          const u = isPublicHttpsUrl(ref.url, true);
          if (!u.ok) errors.push(`${prefix}.documentation_refs[${j}].url: ${u.reason}`);
        }
      }
    }

    if (checkExactKeys(raw.evidence, ['status', 'sources', 'notes'], `${prefix}.evidence`, errors)) {
      if (!EVIDENCE_STATUSES.has(raw.evidence.status as EvidenceStatus)) errors.push(`${prefix}.evidence.status: unsupported`);
      if (!Array.isArray(raw.evidence.sources) || raw.evidence.sources.length === 0 || !raw.evidence.sources.every(s => EVIDENCE_SOURCES.has(String(s)))) {
        errors.push(`${prefix}.evidence.sources: invalid`);
      }
    }

    if (!Array.isArray(raw.tags) || !raw.tags.every(t => typeof t === 'string' && ID_RE.test(t) && t.length <= 40)) {
      errors.push(`${prefix}.tags: must be array of kebab-case strings`);
    }
  }

  for (const [id, raw] of byId.entries()) {
    const targets = raw.social_distribution_targets;
    if (!Array.isArray(targets)) {
      errors.push(`destinations[${id}].social_distribution_targets: must be array`);
      continue;
    }
    const seen = new Set<string>();
    for (const targetId of targets) {
      if (typeof targetId !== 'string' || !ID_RE.test(targetId)) {
        errors.push(`destinations[${id}].social_distribution_targets: invalid target id`);
        continue;
      }
      if (seen.has(targetId)) errors.push(`destinations[${id}].social_distribution_targets: duplicate '${targetId}'`);
      seen.add(targetId);
      if (targetId === id) errors.push(`destinations[${id}].social_distribution_targets: self-reference`);
      const target = byId.get(targetId);
      if (!target) errors.push(`destinations[${id}].social_distribution_targets: dangling reference '${targetId}'`);
      else if (target.category !== 'social_channel' && target.category !== 'media_channel') {
        errors.push(`destinations[${id}].social_distribution_targets: target '${targetId}' must be a social or media channel`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, document: input as unknown as RegistryDocument };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(doc: RegistryDocument): string {
  return JSON.stringify(canonicalizeValue(doc));
}

export async function computeRegistryDigest(doc: RegistryDocument): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(doc));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export function extractAllowedProbeUrls(dest: RegistryDestination): { url: string; source_type: 'rss_feed' | 'sitemap' | 'version_endpoint' | 'health_endpoint' | 'manifest' }[] {
  const probes: { url: string; source_type: 'rss_feed' | 'sitemap' | 'version_endpoint' | 'health_endpoint' | 'manifest' }[] = [];
  const seen = new Set<string>();
  const add = (url: string | null | undefined, source_type: 'rss_feed' | 'sitemap' | 'version_endpoint' | 'health_endpoint' | 'manifest') => {
    if (!url || seen.has(url)) return;
    const check = isPublicHttpsUrl(url);
    if (!check.ok) return;
    seen.add(url);
    probes.push({ url, source_type });
  };
  for (const feed of dest.endpoints.feeds) add(feed, 'rss_feed');
  for (const manifest of dest.endpoints.manifests) add(manifest, 'manifest');
  add(dest.endpoints.version, 'version_endpoint');
  add(dest.endpoints.health, 'health_endpoint');
  for (const sitemap of dest.endpoints.sitemaps) add(sitemap, 'sitemap');
  return probes;
}
