// Endpoint lifecycle helpers for the TLS & Cryptographic Readiness Observatory.
//
// Retirement and pausing are deliberate, reasoned operator decisions. They never
// delete observations, certificates, chains, alerts, acknowledgments or audit
// records: history stays readable in the endpoint drawer, the JSON/CSV exports,
// and the alert recovery history. While retired or paused an endpoint is excluded
// from scheduled probe targets, alert evaluation, compliance denominators, and
// actionable reporting until an operator explicitly reactivates it.

import { ApiError } from '../http';
import type { AlertResolutionKind, EndpointLifecycleAction, EndpointLifecycleState } from './types';

export const LIFECYCLE_STATES: readonly EndpointLifecycleState[] = ['active', 'paused', 'retired'];

// `eligibility_reason` is the machine-readable companion of the lifecycle state.
// `potentially_retired_asset` (a seed-time observation label) is deliberately not
// in this map: it never excluded anything and never will.
export const LIFECYCLE_ELIGIBILITY_REASON: Record<EndpointLifecycleState, string | null> = {
  active: null,
  paused: 'monitoring_paused',
  retired: 'confirmed_retired',
};

export const LIFECYCLE_ACTION_FOR_STATE: Record<EndpointLifecycleState, EndpointLifecycleAction | null> = {
  active: 'reactivate',
  paused: 'pause',
  retired: 'retire',
};

const MAX_REASON_LENGTH = 500;

export function parseLifecycleState(value: unknown): EndpointLifecycleState | null {
  return typeof value === 'string' && (LIFECYCLE_STATES as readonly string[]).includes(value)
    ? (value as EndpointLifecycleState)
    : null;
}

interface LifecycleSource {
  lifecycle_state?: string | null;
  monitoring_eligible: number;
  eligibility_reason: string | null;
}

/**
 * Resolves the effective lifecycle state of a row, tolerating rows written
 * before the lifecycle columns existed (they default to `active`).
 */
export function lifecycleStateOf(endpoint: LifecycleSource): EndpointLifecycleState {
  const explicit = parseLifecycleState(endpoint.lifecycle_state);
  if (explicit) return explicit;
  if (endpoint.monitoring_eligible === 1) return 'active';
  return endpoint.eligibility_reason === 'confirmed_retired' ? 'retired' : 'paused';
}

export function isActivelyMonitored(endpoint: LifecycleSource & { active: number }): boolean {
  return endpoint.active === 1 && endpoint.monitoring_eligible === 1;
}

/** Operator reason is mandatory for every lifecycle transition. */
export function normalizeLifecycleReason(input: unknown): string {
  const reason = typeof input === 'string' ? input.trim() : '';
  if (reason.length < 4) {
    throw new ApiError(400, 'reason_required', 'A reason of at least 4 characters is required to change endpoint monitoring status');
  }
  return reason.slice(0, MAX_REASON_LENGTH);
}

export function lifecycleTransition(state: EndpointLifecycleState): {
  monitoring_eligible: number;
  eligibility_reason: string | null;
} {
  return {
    monitoring_eligible: state === 'active' ? 1 : 0,
    eligibility_reason: LIFECYCLE_ELIGIBILITY_REASON[state],
  };
}

/** Alert resolution label for an endpoint that stopped being monitored. */
export function administrativeResolutionKind(state: EndpointLifecycleState): AlertResolutionKind {
  return state === 'retired' ? 'administrative_retirement' : 'monitoring_paused';
}

export function lifecycleLabel(state: EndpointLifecycleState): string {
  if (state === 'retired') return 'Retired';
  if (state === 'paused') return 'Paused';
  return 'Monitored';
}

/**
 * Operator guidance for an endpoint that is not currently monitored. Retired and
 * paused endpoints are never presented as an actionable TLS failure.
 */
export function lifecycleGuidance(
  state: EndpointLifecycleState,
  reason: string | null,
  lifecycleReason: string | null,
): string {
  const detail = lifecycleReason ? ` Reason: ${lifecycleReason}` : '';
  if (state === 'retired') {
    return `Retired — confirmed by an operator and excluded from scheduled probes, alerting, and compliance denominators.${detail} Historical observations remain available.`;
  }
  if (state === 'paused') {
    return `Monitoring paused by an operator — excluded from scheduled probes, alerting, and compliance denominators.${detail} Reactivate monitoring to resume coverage.`;
  }
  return reason === 'potentially_retired_asset'
    ? 'Flagged as a potentially retired asset pending operator confirmation.'
    : 'Monitored.';
}

export interface LifecycleAuditInput {
  endpointId: string;
  action: EndpointLifecycleAction;
  previousState: EndpointLifecycleState;
  newState: EndpointLifecycleState;
  previousEligible: number;
  newEligible: number;
  previousEligibilityReason: string | null;
  newEligibilityReason: string | null;
  reason: string;
  alertsResolved: number;
  actorUserId: string;
  actorEmail: string;
  createdAt: string;
}

/** Appends one immutable lifecycle audit row. */
export async function recordLifecycleEvent(db: D1Database, input: LifecycleAuditInput): Promise<string> {
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO tls_endpoint_lifecycle_events (
       id, endpoint_id, action, previous_lifecycle_state, new_lifecycle_state,
       previous_monitoring_eligible, new_monitoring_eligible,
       previous_eligibility_reason, new_eligibility_reason,
       reason, alerts_resolved, actor_user_id, actor_email, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, input.endpointId, input.action, input.previousState, input.newState,
    input.previousEligible, input.newEligible,
    input.previousEligibilityReason, input.newEligibilityReason,
    input.reason, input.alertsResolved, input.actorUserId, input.actorEmail, input.createdAt,
  ).run();
  return id;
}

/**
 * Resolves the endpoint's outstanding alerts as an administrative consequence of
 * the monitoring change. It never sends a recovery notification: the TLS
 * condition was not proven to have recovered.
 */
export async function resolveEndpointAlertsForLifecycle(
  db: D1Database,
  endpointId: string,
  state: EndpointLifecycleState,
  reason: string,
  actorEmail: string,
  nowIso: string,
): Promise<string[]> {
  const kind: AlertResolutionKind = administrativeResolutionKind(state);
  const open = await db.prepare(
    "SELECT id FROM tls_alerts WHERE endpoint_id = ? AND status IN ('open', 'acknowledged')",
  ).bind(endpointId).all<{ id: string }>();
  if (!open.results.length) return [];
  const note = state === 'retired'
    ? `Closed as administrative retirement (${reason}). Not a TLS recovery: the endpoint is no longer monitored.`
    : `Closed because monitoring was paused by an operator (${reason}). Not a TLS recovery: the endpoint is no longer monitored.`;
  const ids: string[] = [];
  for (const row of open.results) {
    await db.prepare(
      `UPDATE tls_alerts
       SET status = 'resolved', resolved_at = ?, resolution_kind = ?, resolution_note = ?, resolved_by = ?
       WHERE id = ? AND status IN ('open', 'acknowledged')`,
    ).bind(nowIso, kind, note, actorEmail, row.id).run();
    ids.push(row.id);
  }
  return ids;
}
