// Publishing Operations — canonical types for static registry snapshots and
// dynamic operational observations (strictly separated).

export type PublicationCategory =
  | 'editorial_publication'
  | 'research_publication'
  | 'artifact_library'
  | 'application'
  | 'social_channel'
  | 'media_channel'
  | 'internal_infrastructure'
  | 'preview_environment';

export type LifecycleStatus =
  | 'active'
  | 'preview'
  | 'dormant'
  | 'retired'
  | 'unverified_candidate';

export type Classification =
  | 'Active editorial publication'
  | 'Active research publication'
  | 'Active artifact library'
  | 'Active application'
  | 'Social distribution channel'
  | 'Internal infrastructure'
  | 'Development or preview environment'
  | 'Dormant project'
  | 'Retired property'
  | 'Unverified candidate';

export type Visibility = 'public' | 'authenticated' | 'private' | 'unverified';

export type DeploymentPlatform =
  | 'cloudflare_workers'
  | 'cloudflare_pages'
  | 'cloudflare_workers_and_pages'
  | 'github_pages'
  | 'third_party_hosted'
  | 'manual_external'
  | 'legacy_self_hosted'
  | 'none'
  | 'unverified';

export type PublishingCadenceMode = 'on_demand' | 'scheduled' | 'continuous' | 'none' | 'unverified';
export type PrepCadenceMode = 'on_demand' | 'scheduled' | 'none' | 'unverified';
export type AnalyticsProvider = 'cflab' | 'none' | 'unverified';
export type AnalyticsStatus = 'registered' | 'unregistered' | 'not_applicable' | 'unverified';
export type EvidenceStatus = 'verified' | 'documented' | 'partial' | 'history_only' | 'unverified';

export type ObservationStatus = 'healthy' | 'stale' | 'failed' | 'unknown' | 'not_applicable';

export type ObservationSourceType =
  | 'rss_feed'
  | 'atom_feed'
  | 'sitemap'
  | 'version_endpoint'
  | 'health_endpoint'
  | 'manifest'
  | 'analytics_registry'
  | 'github_workflow'
  | 'none';

export interface RegistryRepository {
  full_name: string;
  default_branch: string;
  visibility: 'public' | 'private' | 'unknown';
}

export interface RegistryDeploymentWorkflow {
  platform: DeploymentPlatform;
  workflow_path: string | null;
  gate: string;
  target: string | null;
}

export interface RegistryPublishingCadence {
  mode: PublishingCadenceMode;
  schedule: string | null;
  expected_interval_hours: number | null;
  stale_after_hours: number | null;
  notes: string | null;
}

export interface RegistryPrepCadence {
  mode: PrepCadenceMode;
  schedule: string | null;
  timezone: string | null;
  notes: string | null;
}

export interface RegistryEndpoints {
  feeds: string[];
  sitemaps: string[];
  version: string | null;
  health: string | null;
  manifests: string[];
}

export interface RegistryAnalytics {
  provider: AnalyticsProvider;
  site_id: string | null;
  site_slug: string | null;
  status: AnalyticsStatus;
}

export interface RegistryDocRef {
  title: string;
  url: string;
  repo_path: string | null;
}

export interface RegistryEvidence {
  status: EvidenceStatus;
  sources: string[];
  notes: string | null;
}

export interface RegistryDestination {
  id: string;
  name: string;
  parent_brand: string;
  category: PublicationCategory;
  lifecycle_status: LifecycleStatus;
  classification: Classification;
  visibility: Visibility;
  canonical_url: string | null;
  alternate_urls: string[];
  repository: RegistryRepository | null;
  content_source_paths: string[];
  purpose: string;
  routing_guidance: string;
  authoring_workflow: string;
  validation_commands: string[];
  publishing_mechanism: string;
  deployment_workflow: RegistryDeploymentWorkflow;
  approval_requirements: string;
  publishing_cadence: RegistryPublishingCadence;
  editorial_preparation_cadence: RegistryPrepCadence;
  endpoints: RegistryEndpoints;
  social_distribution_targets: string[];
  analytics: RegistryAnalytics;
  documentation_refs: RegistryDocRef[];
  evidence: RegistryEvidence;
  tags: string[];
}

export interface RegistryDocument {
  schema_version: 2;
  schema_ref: 'schemas/publishing-registry.schema.json';
  registry_revision: string;
  owner: string;
  scope: string;
  policy: {
    coordination_not_replacement: true;
    automatic_social_posting: false;
    registry_grants_publish_authority: false;
  };
  destinations: RegistryDestination[];
}

export interface SnapshotSummary {
  id: string;
  schema_version: number;
  registry_revision: string;
  content_sha256: string;
  source_repo: string;
  source_branch: string;
  source_commit: string;
  destination_count: number;
  ingested_by: string;
  ingested_at: string;
  is_active: boolean;
}

export interface ObservationRecord {
  id: string;
  run_id: string | null;
  destination_id: string;
  observed_at: string;
  source_type: ObservationSourceType;
  probe_url: string | null;
  status: ObservationStatus;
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
  outstanding_reviews_count: number | null;
  evidence_summary: string;
  error_code: string | null;
  raw_evidence: Record<string, unknown>;
}

export interface MonitorRunSummary {
  id: string;
  trigger: 'manual' | 'cron' | 'ingest';
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'ok' | 'partial' | 'failed';
  targets_total: number;
  targets_probed: number;
  targets_healthy: number;
  targets_stale: number;
  targets_failed: number;
  targets_unknown: number;
  targets_not_applicable: number;
  triggered_by: string | null;
  notes: string | null;
}

export interface PublishingSettings {
  monitoring_enabled: boolean;
  notifications_enabled: boolean;
  notification_email: string | null;
  max_concurrency: number;
  probe_timeout_ms: number;
  max_response_bytes: number;
  updated_at: string;
  updated_by: string | null;
}
