// Shared types for the CF Lab TLS & Cryptographic Readiness Observatory.

export type EndpointProvider =
  | 'cloudflare'
  | 'cloudflare-workers'
  | 'cloudflare-pages'
  | 'cloudflare-r2'
  | 'github-pages'
  | 'external'
  | 'unknown';

export type ProxyStatus = 'proxied' | 'dns_only' | 'direct' | 'unknown';

// Operator-controlled endpoint lifecycle. Never derived from a probe result:
// an unreachable host stays `active` until an operator confirms retirement.
export type EndpointLifecycleState = 'active' | 'paused' | 'retired';

export type EndpointLifecycleAction = 'retire' | 'pause' | 'reactivate' | 'rediscovery_preserved';

// Why an alert stopped being open. Only `recovered` may produce a recovery
// notification; the administrative kinds mean monitoring stopped, not that TLS
// recovered.
export type AlertResolutionKind = 'recovered' | 'administrative_retirement' | 'monitoring_paused' | 'monitoring_disabled';

// Dimension A: Current TLS validity
export type ValidityStatus = 'valid' | 'expiring_soon' | 'invalid' | 'unreachable' | 'unverified';

// Dimension B: Announced browser policy compliance
export type PolicyStatus = 'compliant' | 'at_risk' | 'noncompliant' | 'insufficient_evidence' | 'not_applicable';

// Dimension C: Post-quantum confidentiality (key exchange)
export type PqKexStatus = 'verified_hybrid_pq' | 'classical_only' | 'unsupported_by_probe' | 'unknown';

// Dimension D: Post-quantum authentication
export type PqAuthStatus = 'verified' | 'classical_only' | 'unsupported_by_probe' | 'unknown';

// Dimension E: Merkle Tree Certificate adoption
export type MtcStatus = 'verified' | 'not_observed' | 'probe_insufficient' | 'unknown';

export type PolicyRuleKind = 'mandatory' | 'recommendation' | 'experimental';
export type EnforcementStatus = 'enforced' | 'announced_mandatory' | 'recommendation' | 'experimental';

export interface PolicyRuleDefinition {
  id: string;
  title: string;
  kind: PolicyRuleKind;
  enforcement_status: EnforcementStatus;
  effective_date: string | null;
  internal_target_date: string | null;
  applies_to: string;
  source_name: string;
  source_url: string;
  published_at: string;
  verified_at: string;
  summary: string;
}

export interface PolicyDefinition {
  version: string;
  name: string;
  verified_at: string;
  internal_target_date: string | null;
  rules: PolicyRuleDefinition[];
  notes: string | null;
  active: boolean;
}

export interface ProbeCapabilities {
  probe_version: string;
  node_version?: string | null;
  openssl_version?: string | null;
  supports_pq_kex_probe: boolean;
  supported_pq_kex_groups?: string[];
  supports_pq_auth_x509_inspection: boolean;
  supports_mtc_handshake: boolean;
  supports_ipv6_probe?: boolean;
  notes?: string[];
}

export interface SctEntry {
  version: number;
  log_id_hex: string;
  timestamp_ms: number;
  timestamp_iso: string;
}

export interface NormalizedCertificate {
  fingerprint_sha256: string;
  subject_cn: string | null;
  subject_o: string | null;
  subject_dn: string;
  issuer_cn: string | null;
  issuer_o: string | null;
  issuer_dn: string;
  serial_number: string | null;
  not_before: string;
  not_after: string;
  validity_days: number;
  is_ca: boolean;
  is_self_signed: boolean;
  public_key_algorithm: string;
  public_key_curve: string | null;
  public_key_bits: number | null;
  signature_algorithm: string;
  san: string[];
  eku: string[];
  sct_count: number;
  scts: SctEntry[];
}

export interface AlternateChainObservation {
  probe_label: string;
  sigalgs_offered: string;
  chain_valid: boolean;
  authorization_error: string | null;
  chain: NormalizedCertificate[];
}

export interface ProbeObservationInput {
  endpoint_id?: string;
  hostname: string;
  port?: number;
  observed_at: string;
  probe_location?: string;
  probe_version?: string;
  dns_ok: boolean;
  ipv4_available: boolean;
  ipv6_available: boolean;
  dns_error?: string | null;
  tls_ok: boolean;
  tls_error?: string | null;
  tls_version?: string | null;
  supported_tls_versions?: string[];
  cipher_suite?: string | null;
  key_exchange_group?: string | null;
  hostname_valid?: boolean | null;
  chain_valid?: boolean | null;
  authorization_error?: string | null;
  presented_chain?: NormalizedCertificate[];
  validated_chain?: NormalizedCertificate[];
  alternate_chains?: AlternateChainObservation[];
  mtc_observed?: boolean;
  mtc_validated?: boolean;
  mtc_detail?: string | null;
  capabilities?: ProbeCapabilities;
}

export interface ProbeRunSubmission {
  run_id: string;
  probe_location: string;
  probe_version: string;
  node_version?: string | null;
  openssl_version?: string | null;
  capabilities: ProbeCapabilities;
  trigger: 'scheduled' | 'manual' | 'ci' | 'local';
  started_at: string;
  finished_at?: string | null;
  detail?: string | null;
  observations: ProbeObservationInput[];
}

export type RuleVerdictStatus =
  | 'pass'
  | 'fail'
  | 'at_risk'
  | 'advisory'
  | 'insufficient_evidence'
  | 'not_applicable';

export interface RuleVerdict {
  rule_id: string;
  title: string;
  kind: PolicyRuleKind;
  enforcement_status: EnforcementStatus;
  effective_date: string | null;
  internal_target_date: string | null;
  status: RuleVerdictStatus;
  reason: string;
  evidence: string[];
  source_name: string;
  source_url: string;
}

export interface ComplianceThresholds {
  expiry_warning_days: number;
  expiry_critical_days: number;
  stale_after_hours: number;
  failure_streak_threshold: number;
  detailed_retention_days: number;
  internal_target_date: string;
  deadline_daily_review_window_days: number;
}

export interface NotificationSettings {
  enabled: boolean;
  email_to: string;
  weekly_digest_day_utc: number;
  weekly_digest_hour_utc: number;
  immediate_alerts: boolean;
  recovery_alerts: boolean;
}

export interface OperationalMilestone {
  id: string;
  date: string;
  kind: 'internal_target' | 'confirmed_deadline';
  title: string;
  action: string;
}

export interface ScanScheduleConfig {
  cron: string;
  label: string;
  workflow_file: string;
  workflow_name: string;
}

export interface AssessmentResult {
  policy_version: string;
  evaluated_at: string;
  validity_status: ValidityStatus;
  policy_status: PolicyStatus;
  future_policy_exposure: boolean;
  pq_kex_status: PqKexStatus;
  pq_auth_status: PqAuthStatus;
  mtc_status: MtcStatus;
  issuing_ca: string | null;
  leaf_not_after: string | null;
  days_until_expiry: number | null;
  sct_count: number | null;
  requires_operator_action: boolean;
  recommended_action: string;
  summary: string;
  limitations: string[];
  rules: RuleVerdict[];
}

export interface EndpointRow {
  id: string;
  hostname: string;
  port: number;
  provider: EndpointProvider;
  ownership: string;
  discovery_source: string;
  applications_json: string;
  proxy_status: ProxyStatus;
  monitoring_eligible: number;
  eligibility_reason: string | null;
  lifecycle_state: EndpointLifecycleState;
  lifecycle_reason: string | null;
  lifecycle_changed_at: string | null;
  lifecycle_changed_by: string | null;
  active: number;
  last_verified_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface EndpointLifecycleEventRow {
  id: string;
  endpoint_id: string;
  action: EndpointLifecycleAction;
  previous_lifecycle_state: EndpointLifecycleState;
  new_lifecycle_state: EndpointLifecycleState;
  previous_monitoring_eligible: number;
  new_monitoring_eligible: number;
  previous_eligibility_reason: string | null;
  new_eligibility_reason: string | null;
  reason: string;
  alerts_resolved: number;
  actor_user_id: string;
  actor_email: string;
  created_at: string;
}

export interface ProviderIntelRow {
  id: string;
  provider: string;
  category: 'browser_policy' | 'ca_plan' | 'hosting_provider' | 'standard' | 'milestone';
  title: string;
  published_at: string;
  effective_date: string | null;
  source_url: string;
  summary: string;
  affected_technologies_json: string;
  portfolio_applicability: string;
  capability_state: 'announced' | 'experimental' | 'scheduled' | 'deployed' | 'verified' | 'mandatory_deadline';
  confidence: 'verified_primary' | 'draft_standard' | 'provider_commitment' | 'unverified';
  verified_at: string;
  recommended_action: string;
  review_status?: 'pending_review' | 'reviewed' | 'dismissed';
  source_hash?: string | null;
  active: number;
  updated_at: string;
}
