// Versioned browser certificate policy registry and timeline definitions.
//
// Rules here are derived from independently verified primary sources and
// explicitly separate mandatory browser enforcement rules from recommendations,
// experimental standards, and provider commitments. Provider announcements in
// `tls_provider_intel` NEVER mutate executable rules automatically.

import type { ComplianceThresholds, NotificationSettings, OperationalMilestone, PolicyDefinition, ScanScheduleConfig } from './types';

export const CURRENT_POLICY_VERSION = '2026-12-04.1';
export const INTERNAL_REMEDIATION_TARGET = '2027-02-15';
export const GOOGLE_ENFORCEMENT_DEADLINE = '2027-03-15';

// Must match `.github/workflows/tls-observatory.yml` (enforced by automated parity test).
export const DEFAULT_SCAN_SCHEDULE: ScanScheduleConfig = {
  cron: '23 5 * * *',
  label: 'Daily 05:23 UTC',
  workflow_file: '.github/workflows/tls-observatory.yml',
  workflow_name: 'tls cryptographic readiness scan',
};

export const DEFAULT_OPERATIONAL_MILESTONES: readonly OperationalMilestone[] = [
  {
    id: 'monitor-auto-rotation',
    date: '2026-12-01',
    kind: 'internal_target',
    title: 'Monitor automatic certificate rotation (December 2026)',
    action: 'Observe Cloudflare Universal SSL automatic renewals and track GTS WE1 intermediate rotation without altering DNS or SSL settings.',
  },
  {
    id: 'review-cloudflare-progress',
    date: '2027-01-15',
    kind: 'internal_target',
    title: 'Review Cloudflare published migration progress',
    action: 'Verify Cloudflare and Google Trust Services public status on WE1 replacement across Free-plan Universal SSL zones.',
  },
  {
    id: 'escalate-unresolved-we1',
    date: '2027-02-01',
    kind: 'internal_target',
    title: 'Escalate unresolved WE1 exposure and establish verified remediation path',
    action: 'For any zones still on WE1, validate supported Free-plan vs targeted Advanced Certificate Manager options; do not toggle Universal SSL or modify CAA records blindly.',
  },
  {
    id: 'internal-remediation-target',
    date: '2027-02-15',
    kind: 'internal_target',
    title: 'Internal remediation target (30 days before Chrome cutoff)',
    action: 'Execute approved remediation for any remaining WE1-exposed endpoints so all production sites chain off non-P-256 CAs.',
  },
  {
    id: 'critical-escalation',
    date: '2027-03-01',
    kind: 'internal_target',
    title: 'Critical escalation for any remaining affected endpoints',
    action: 'Immediate operator intervention required for any endpoint still chaining to an ECDSA P-256 CA ahead of March 15.',
  },
  {
    id: 'chrome-enforcement-date',
    date: '2027-03-15',
    kind: 'confirmed_deadline',
    title: 'Announced Chrome enforcement date',
    action: 'Chrome stops trusting TLS certificates chaining to ECDSA P-256 CA keys regardless of issuance date; SC-081v3 100-day cap and serverAuth-only EKU take effect.',
  },
];

export const DEFAULT_THRESHOLDS: ComplianceThresholds = {
  expiry_warning_days: 21,
  expiry_critical_days: 7,
  stale_after_hours: 36,
  failure_streak_threshold: 2,
  detailed_retention_days: 180,
  internal_target_date: INTERNAL_REMEDIATION_TARGET,
  deadline_daily_review_window_days: 30,
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: false,
  email_to: '',
  weekly_digest_day_utc: 1, // Monday UTC
  weekly_digest_hour_utc: 7,
  immediate_alerts: true,
  recovery_alerts: true,
};

export const BUILTIN_POLICY: PolicyDefinition = {
  version: CURRENT_POLICY_VERSION,
  name: 'Chrome March 2027 CA & Web PKI Readiness Baseline',
  verified_at: '2026-12-04T00:00:00.000Z',
  internal_target_date: INTERNAL_REMEDIATION_TARGET,
  notes: 'Independently verified against primary sources on 2026-12-04. Distinguishes mandatory CA/leaf policies from CNSA 1.0 recommendations and experimental MTC timelines.',
  active: true,
  rules: [
    {
      id: 'chrome-ca-ecdsa-p256-distrust-2027',
      title: 'Chrome distrust of ECDSA P-256 CA keys',
      kind: 'mandatory',
      enforcement_status: 'announced_mandatory',
      effective_date: '2027-03-15',
      internal_target_date: '2027-02-15',
      applies_to: 'ca_chain',
      source_name: 'Google Security Blog — Keeping HTTPS Connections Safe in Chrome',
      source_url: 'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
      published_at: '2026-12-03',
      verified_at: '2026-12-04',
      summary: 'Starting March 15, 2027 (Chrome 164+), Chrome will stop trusting TLS certificates chaining to any Root or Intermediate CA whose public key uses ECDSA P-256 (secp256r1), regardless of leaf issuance date.',
    },
    {
      id: 'cabf-sc081-max-validity-200d-2026',
      title: 'CA/B Forum SC-081v3 200-day maximum leaf validity',
      kind: 'mandatory',
      enforcement_status: 'enforced',
      effective_date: '2026-03-15',
      internal_target_date: null,
      applies_to: 'leaf_certificate',
      source_name: 'CA/Browser Forum Ballot SC-081v3',
      source_url: 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/',
      published_at: '2025-04-11',
      verified_at: '2026-12-04',
      summary: 'Public TLS server certificates issued on or after March 15, 2026 must not exceed 200 days validity.',
    },
    {
      id: 'cabf-sc081-max-validity-100d-2027',
      title: 'CA/B Forum SC-081v3 100-day maximum leaf validity',
      kind: 'mandatory',
      enforcement_status: 'announced_mandatory',
      effective_date: '2027-03-15',
      internal_target_date: '2027-02-15',
      applies_to: 'leaf_certificate',
      source_name: 'CA/Browser Forum Ballot SC-081v3',
      source_url: 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/',
      published_at: '2025-04-11',
      verified_at: '2026-12-04',
      summary: 'Public TLS server certificates issued on or after March 15, 2027 must not exceed 100 days validity (automated renewal required).',
    },
    {
      id: 'chrome-crp18-serverauth-only-eku-2027',
      title: 'Chrome Root Program v1.8 serverAuth-only subscriber EKU',
      kind: 'mandatory',
      enforcement_status: 'announced_mandatory',
      effective_date: '2027-03-15',
      internal_target_date: '2027-02-15',
      applies_to: 'leaf_certificate',
      source_name: 'Chrome Root Program Policy, Version 1.8',
      source_url: 'https://googlechrome.github.io/chromerootprogram/crp/policy',
      published_at: '2026-02-05',
      verified_at: '2026-12-04',
      summary: 'Subscriber certificates issued on or after March 15, 2027 under Chrome Root Store CAs must include extendedKeyUsage asserting only id-kp-serverAuth (no dual-use clientAuth).',
    },
    {
      id: 'chrome-advisory-leaf-cnsa1-pqc-2026',
      title: 'CNSA 1.0 server key & RFC 10024 hybrid ML-KEM recommendation',
      kind: 'recommendation',
      enforcement_status: 'recommendation',
      effective_date: '2026-12-03',
      internal_target_date: null,
      applies_to: 'leaf_and_transport',
      source_name: 'Google Security Blog & IETF RFC 10024',
      source_url: 'https://datatracker.ietf.org/doc/rfc10024/',
      published_at: '2026-12-03',
      verified_at: '2026-12-04',
      summary: 'Google and Let\'s Encrypt strongly recommend migrating subscriber keys away from ECDSA P-256 (to P-384 or RSA-3072+) and enabling hybrid ML-KEM key agreement (X25519MLKEM768). Advisory only; does not cause noncompliance.',
    },
    {
      id: 'chrome-cqrp-mtc-readiness-2027',
      title: 'Merkle Tree Certificates (MTC) post-quantum authentication track',
      kind: 'experimental',
      enforcement_status: 'experimental',
      effective_date: '2027-03-01',
      internal_target_date: null,
      applies_to: 'authentication',
      source_name: 'IETF draft-ietf-plants-merkle-tree-certs-09 & Chrome CQRP Draft v0.4.0',
      source_url: 'https://datatracker.ietf.org/doc/draft-ietf-plants-merkle-tree-certs/',
      published_at: '2026-12-02',
      verified_at: '2026-12-04',
      summary: 'Post-quantum Web PKI authentication via Merkle Tree Certificates is in active IETF PLANTS standardization and Chrome opt-in testing, targeting early 2027 production rollout. Absence of MTCs is never classified as noncompliant.',
    },
  ],
};

export interface MigrationMilestone {
  id: string;
  date: string;
  kind: 'confirmed_deadline' | 'internal_target' | 'provider_milestone';
  provider: string;
  title: string;
  detail: string;
  source_url: string;
  verified_at: string;
}

export const MIGRATION_TIMELINE: readonly MigrationMilestone[] = [
  {
    id: 'sc081-200d',
    date: '2026-03-15',
    kind: 'confirmed_deadline',
    provider: 'CA/Browser Forum',
    title: '200-day maximum TLS certificate validity enforced',
    detail: 'Ballot SC-081v3 Phase 1: public TLS certificates issued on or after this date may not exceed 200 days.',
    source_url: 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/',
    verified_at: '2026-12-04',
  },
  {
    id: 'rfc10024-published',
    date: '2026-08-10',
    kind: 'provider_milestone',
    provider: 'IETF TLS WG',
    title: 'RFC 10024 hybrid ML-KEM key agreement published',
    detail: 'Proposed Standard defining X25519MLKEM768, SecP256r1MLKEM768, and SecP384r1MLKEM1024 for TLS 1.3.',
    source_url: 'https://datatracker.ietf.org/doc/rfc10024/',
    verified_at: '2026-12-04',
  },
  {
    id: 'cf-internal-pq-ca',
    date: '2026-12-31',
    kind: 'provider_milestone',
    provider: 'Cloudflare',
    title: 'Cloudflare internal CA post-quantum support milestone',
    detail: 'Project Quantum Leap milestone: key internal system components support PQ cryptography (provider commitment, not a browser deadline).',
    source_url: 'https://blog.cloudflare.com/project-quantum-leap/',
    verified_at: '2026-12-04',
  },
  {
    id: 'le-mtc-ga-target',
    date: '2027-02-01',
    kind: 'provider_milestone',
    provider: 'Let\'s Encrypt',
    title: 'Let\'s Encrypt ML-DSA Merkle Tree Certificates GA target (early Feb 2027)',
    detail: 'Provider commitment aiming for general availability of ML-DSA MTCs, subject to browser and root program coordination.',
    source_url: 'https://letsencrypt.org/2026/12/03/crypto-algorithms.html',
    verified_at: '2026-12-04',
  },
  {
    id: 'internal-remediation-target',
    date: '2027-02-15',
    kind: 'internal_target',
    provider: 'CF Lab Operations',
    title: 'Internal remediation target (30 days before Chrome cutoff)',
    detail: 'All portfolio endpoints must be off ECDSA P-256 CA chains (such as GTS WE1) by this date. Escalate or manually change CA if any remain.',
    source_url: 'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
    verified_at: '2026-12-04',
  },
  {
    id: 'chrome-march-2027-deadline',
    date: '2027-03-15',
    kind: 'confirmed_deadline',
    provider: 'Google Chrome & CA/B Forum',
    title: 'Chrome distrusts ECDSA P-256 CA keys; 100-day cap & serverAuth-only EKU take effect',
    detail: 'Confirmed enforcement deadline: Chrome stops trusting any TLS certificate chaining to an ECDSA P-256 CA regardless of issuance date. Newly issued certs also cap at 100 days and must assert serverAuth-only EKU.',
    source_url: 'https://blog.google/security/keeping-https-connections-safe-in-chrome/',
    verified_at: '2026-12-04',
  },
  {
    id: 'cf-mtc-q1-2027',
    date: '2027-03-31',
    kind: 'provider_milestone',
    provider: 'Cloudflare',
    title: 'Cloudflare Q1 2027 PQ Merkle Tree Certificate issuance readiness',
    detail: 'Project Quantum Leap milestone: Cloudflare ready to issue free post-quantum MTCs for proxied hostnames.',
    source_url: 'https://blog.cloudflare.com/project-quantum-leap/',
    verified_at: '2026-12-04',
  },
  {
    id: 'cf-full-pq-2027',
    date: '2027-12-31',
    kind: 'provider_milestone',
    provider: 'Cloudflare',
    title: 'Cloudflare full post-quantum completion target',
    detail: 'Project Quantum Leap milestone: all Cloudflare products and internal infrastructure migrated to post-quantum cryptography.',
    source_url: 'https://blog.cloudflare.com/project-quantum-leap/',
    verified_at: '2026-12-04',
  },
  {
    id: 'sc081-47d',
    date: '2029-03-15',
    kind: 'confirmed_deadline',
    provider: 'CA/Browser Forum',
    title: '47-day maximum TLS certificate validity enforced',
    detail: 'Ballot SC-081v3 final phase: maximum public TLS certificate validity drops to 47 days; domain validation reuse drops to 10 days.',
    source_url: 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/',
    verified_at: '2026-12-04',
  },
];

export function daysUntilDate(dateIso: string, now = new Date()): number {
  const targetMs = Date.parse(dateIso.length === 10 ? `${dateIso}T00:00:00.000Z` : dateIso);
  if (!Number.isFinite(targetMs)) return 0;
  return Math.ceil((targetMs - now.getTime()) / 86_400_000);
}

export function isInsideDeadlineReviewWindow(now = new Date(), windowDays = 30): {
  active: boolean;
  nearest_deadline: MigrationMilestone | null;
  days_remaining: number | null;
} {
  const upcoming = MIGRATION_TIMELINE
    .filter(item => item.kind === 'confirmed_deadline' || item.kind === 'internal_target')
    .map(item => ({ item, days: daysUntilDate(item.date, now) }))
    .filter(entry => entry.days >= 0)
    .sort((a, b) => a.days - b.days);
  const nearest = upcoming[0] ?? null;
  if (!nearest) return { active: false, nearest_deadline: null, days_remaining: null };
  return {
    active: nearest.days <= windowDays,
    nearest_deadline: nearest.item,
    days_remaining: nearest.days,
  };
}
