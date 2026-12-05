// Deterministic TLS alert evaluation, provider-wide incident correlation,
// deduplication, partial/complete recovery notifications, weekly operational
// report generation, and daily maintenance hooks.
//
// Notifications default to OFF until an administrator explicitly enables them
// in `tls_settings`. Alerts are never derived from AI-generated summaries.

import type { Bindings } from '../types';
import { ApiError } from '../http';
import { normalizeEmail } from '../auth/human';
import { sendTransactionalEmail } from '../auth/email';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_OPERATIONAL_MILESTONES,
  DEFAULT_SCAN_SCHEDULE,
  DEFAULT_THRESHOLDS,
  MIGRATION_TIMELINE,
  daysUntilDate,
  isInsideDeadlineReviewWindow,
} from './policy';
import { loadActivePolicy, loadThresholds, pruneDetailedObservations } from './storage';
import { administrativeResolutionKind, isActivelyMonitored, lifecycleStateOf } from './lifecycle';
import type { AlertResolutionKind, ComplianceThresholds, EndpointLifecycleState, NotificationSettings, OperationalMilestone, ScanScheduleConfig } from './types';

export type TlsAlertRuleId =
  | 'invalid-certificate'
  | 'policy-noncompliant'
  | 'compliance-regression'
  | 'ca-chain-change'
  | 'certificate-expiring'
  | 'pq-kex-regression'
  | 'probe-failure-streak'
  | 'stale-monitoring';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export async function loadNotificationSettings(db: D1Database): Promise<NotificationSettings> {
  const row = await db.prepare("SELECT value_json FROM tls_settings WHERE key = 'notifications'")
    .first<{ value_json: string }>();
  if (!row) return { ...DEFAULT_NOTIFICATION_SETTINGS };
  try {
    const parsed = JSON.parse(row.value_json);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_NOTIFICATION_SETTINGS };
    const merged = { ...DEFAULT_NOTIFICATION_SETTINGS, ...(parsed as Partial<NotificationSettings>) };
    return { ...merged, enabled: merged.enabled === true && merged.email_to.trim() !== '' };
  } catch {
    return { ...DEFAULT_NOTIFICATION_SETTINGS };
  }
}

export async function loadOperationalMilestones(db: D1Database): Promise<OperationalMilestone[]> {
  const row = await db.prepare("SELECT value_json FROM tls_settings WHERE key = 'milestones'")
    .first<{ value_json: string }>();
  if (!row) return [...DEFAULT_OPERATIONAL_MILESTONES];
  try {
    const parsed = JSON.parse(row.value_json);
    if (!Array.isArray(parsed) || parsed.length === 0) return [...DEFAULT_OPERATIONAL_MILESTONES];
    return parsed as OperationalMilestone[];
  } catch {
    return [...DEFAULT_OPERATIONAL_MILESTONES];
  }
}

export function formatCronScheduleLabel(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length === 5 && /^\d{1,2}$/.test(parts[0]!) && /^\d{1,2}$/.test(parts[1]!) && parts[2] === '*' && parts[3] === '*' && parts[4] === '*') {
    const min = Number(parts[0]);
    const hour = Number(parts[1]);
    if (min >= 0 && min <= 59 && hour >= 0 && hour <= 23) {
      return `Daily ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')} UTC`;
    }
  }
  return `Cron (${cron.trim()}) UTC`;
}

export async function loadScanSchedule(db: D1Database): Promise<ScanScheduleConfig> {
  const row = await db.prepare("SELECT value_json FROM tls_settings WHERE key = 'scan_schedule'")
    .first<{ value_json: string }>();
  if (!row) return { ...DEFAULT_SCAN_SCHEDULE };
  try {
    const parsed = JSON.parse(row.value_json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_SCAN_SCHEDULE };
    const p = parsed as Partial<ScanScheduleConfig>;
    const cron = typeof p.cron === 'string' && p.cron.trim() ? p.cron.trim() : DEFAULT_SCAN_SCHEDULE.cron;
    const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : formatCronScheduleLabel(cron);
    const workflow_file = typeof p.workflow_file === 'string' && p.workflow_file.trim()
      ? p.workflow_file.trim()
      : DEFAULT_SCAN_SCHEDULE.workflow_file;
    const workflow_name = typeof p.workflow_name === 'string' && p.workflow_name.trim()
      ? p.workflow_name.trim()
      : DEFAULT_SCAN_SCHEDULE.workflow_name;
    return { cron, label, workflow_file, workflow_name };
  } catch {
    return { ...DEFAULT_SCAN_SCHEDULE };
  }
}

export function validateOperationalMilestones(input: unknown): OperationalMilestone[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 30) {
    throw new ApiError(400, 'invalid_input', 'milestones must be a non-empty array (max 30 items)');
  }
  const out: OperationalMilestone[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApiError(400, 'invalid_input', 'Each milestone must be an object');
    }
    const m = raw as Record<string, unknown>;
    const id = typeof m.id === 'string' ? m.id.trim().slice(0, 64) : '';
    const date = typeof m.date === 'string' ? m.date.trim() : '';
    const title = typeof m.title === 'string' ? m.title.trim().slice(0, 160) : '';
    const action = typeof m.action === 'string' ? m.action.trim().slice(0, 500) : '';
    const kind = m.kind === 'confirmed_deadline' ? 'confirmed_deadline' : 'internal_target';
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !title) {
      throw new ApiError(400, 'invalid_input', 'Each milestone requires id, YYYY-MM-DD date, and title');
    }
    out.push({ id, date, kind, title, action });
  }
  out.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

export function validateNotificationSettings(input: Record<string, unknown>): NotificationSettings {
  const allowed = new Set(['enabled', 'email_to', 'weekly_digest_day_utc', 'weekly_digest_hour_utc', 'immediate_alerts', 'recovery_alerts']);
  const unknown = Object.keys(input).filter(k => !allowed.has(k));
  if (unknown.length) throw new ApiError(400, 'invalid_input', `Unknown notification setting: ${unknown.join(', ')}`);
  const enabled = input.enabled === true;
  const rawEmail = typeof input.email_to === 'string' ? input.email_to.trim() : '';
  const email = rawEmail === '' ? '' : normalizeEmail(rawEmail);
  if (enabled && !email) throw new ApiError(400, 'invalid_input', 'A recipient email is required before enabling notifications');
  const day = input.weekly_digest_day_utc === undefined ? 1 : Number(input.weekly_digest_day_utc);
  const hour = input.weekly_digest_hour_utc === undefined ? 7 : Number(input.weekly_digest_hour_utc);
  if (!Number.isInteger(day) || day < 0 || day > 6) throw new ApiError(400, 'invalid_input', 'weekly_digest_day_utc must be 0..6');
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new ApiError(400, 'invalid_input', 'weekly_digest_hour_utc must be 0..23');
  return {
    enabled,
    email_to: email,
    weekly_digest_day_utc: day,
    weekly_digest_hour_utc: hour,
    immediate_alerts: input.immediate_alerts === undefined ? true : Boolean(input.immediate_alerts),
    recovery_alerts: input.recovery_alerts === undefined ? true : Boolean(input.recovery_alerts),
  };
}

export function validateThresholds(input: Record<string, unknown>): ComplianceThresholds {
  const merged = { ...DEFAULT_THRESHOLDS, ...input };
  const checkInt = (name: keyof ComplianceThresholds, min: number, max: number) => {
    const val = Number(merged[name]);
    if (!Number.isInteger(val) || val < min || val > max) {
      throw new ApiError(400, 'invalid_input', `${String(name)} must be an integer between ${min} and ${max}`);
    }
    return val;
  };
  const expiryWarn = checkInt('expiry_warning_days', 1, 90);
  const expiryCrit = checkInt('expiry_critical_days', 1, expiryWarn);
  const staleHours = checkInt('stale_after_hours', 2, 168);
  const streak = checkInt('failure_streak_threshold', 1, 20);
  const retention = checkInt('detailed_retention_days', 7, 3650);
  const reviewWin = checkInt('deadline_daily_review_window_days', 1, 180);
  const targetDate = typeof merged.internal_target_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(merged.internal_target_date)
    ? merged.internal_target_date
    : DEFAULT_THRESHOLDS.internal_target_date;
  return {
    expiry_warning_days: expiryWarn,
    expiry_critical_days: expiryCrit,
    stale_after_hours: staleHours,
    failure_streak_threshold: streak,
    detailed_retention_days: retention,
    internal_target_date: targetDate,
    deadline_daily_review_window_days: reviewWin,
  };
}

export async function saveTlsSetting(db: D1Database, key: string, value: unknown, userId: string, now = new Date()): Promise<void> {
  await db.prepare(
    `INSERT INTO tls_settings (key, value_json, updated_at, updated_by_user_id) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by_user_id = excluded.updated_by_user_id`,
  ).bind(key, JSON.stringify(value), now.toISOString(), userId).run();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function dashboardLink(env: Bindings): string {
  const base = (env.AUTH_PUBLIC_BASE_URL ?? '').replace(/\/$/, '');
  return base ? `${base}/tls-readiness` : '/tls-readiness';
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

async function sendDeduplicatedEmail(
  env: Bindings,
  {
    kind,
    alertId,
    dedupeKey,
    recipient,
    subject,
    text,
    html,
    nowIso,
  }: {
    kind: 'alert' | 'recovery' | 'weekly_digest' | 'policy_review';
    alertId: string | null;
    dedupeKey: string;
    recipient: string;
    subject: string;
    text: string;
    html: string;
    nowIso: string;
  },
): Promise<'sent' | 'failed' | 'duplicate'> {
  const existing = await env.DB.prepare(
    'SELECT id FROM tls_notifications WHERE kind = ? AND dedupe_key = ?',
  ).bind(kind, dedupeKey).first();
  if (existing) return 'duplicate';

  let status: 'sent' | 'failed' = 'sent';
  let errorCode: string | null = null;
  try {
    await sendTransactionalEmail(env, { to: recipient, subject, text, html });
  } catch (err) {
    status = 'failed';
    errorCode = err instanceof ApiError ? err.code : 'delivery_failed';
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO tls_notifications (id, kind, alert_id, dedupe_key, recipient, subject, status, error_code, attempted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), kind, alertId, dedupeKey, recipient, subject.slice(0, 200), status, errorCode, nowIso).run();
  return status;
}

interface ObsSnapshot {
  id: string;
  endpoint_id: string;
  observed_at: string;
  dns_ok: number;
  tls_ok: number;
  issuing_ca: string | null;
  validated_chain_fp: string | null;
  leaf_not_after: string | null;
  days_until_expiry: number | null;
  validity_status: string;
  policy_status: string;
  pq_kex_status: string;
  pq_auth_status: string;
  mtc_status: string;
  authorization_error: string | null;
  dns_error: string | null;
  tls_error: string | null;
}

interface DesiredAlert {
  ruleId: TlsAlertRuleId;
  endpointId: string | null;
  dedupeKey: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  affectedEndpoints: string[];
}

export interface AlertEvaluationSummary {
  alerts_opened: number;
  alerts_updated: number;
  alerts_resolved: number;
  emails_sent: number;
}

function severityRank(s: AlertSeverity): number {
  return s === 'critical' ? 2 : s === 'warning' ? 1 : 0;
}

export async function evaluateTlsAlerts(
  env: Bindings,
  options: { now?: Date } = {},
): Promise<AlertEvaluationSummary> {
  const db = env.DB;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const thresholds = await loadThresholds(db);
  const notifications = await loadNotificationSettings(db);

  const endpoints = await db.prepare(
    'SELECT id, hostname, port, eligibility_reason, monitoring_eligible, active, lifecycle_state FROM tls_endpoints ORDER BY hostname',
  ).all<{
    id: string; hostname: string; port: number; eligibility_reason: string | null;
    monitoring_eligible: number; active: number; lifecycle_state: string | null;
  }>();

  // Retired and paused endpoints are excluded from alert evaluation entirely.
  // They also cannot be reported as "recovered": leaving the monitored set is a
  // lifecycle decision, not evidence that TLS became healthy.
  const monitoredEndpoints = endpoints.results.filter(ep => isActivelyMonitored(ep));
  const monitoredIds = new Set(monitoredEndpoints.map(ep => ep.id));
  const excludedHostnames = new Set(
    endpoints.results.filter(ep => !isActivelyMonitored(ep)).map(ep => ep.hostname),
  );
  const lifecycleById = new Map<string, EndpointLifecycleState>(
    endpoints.results.map(ep => [ep.id, lifecycleStateOf(ep)]),
  );

  const ackRows = await db.prepare(
    'SELECT endpoint_id, rule_id FROM tls_acknowledgments WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(nowIso).all<{ endpoint_id: string; rule_id: string }>();
  const ackSet = new Set(ackRows.results.map(r => `${r.endpoint_id}:${r.rule_id}`));

  const activeConditions = new Map<string, DesiredAlert>();
  const latestByEndpoint = new Map<string, ObsSnapshot>();

  // Correlate provider-wide future-policy / CA exposures by issuing CA dependency.
  const policyGroups = new Map<string, { ca: string; hostnames: string[]; endpointIds: string[] }>();

  for (const ep of monitoredEndpoints) {
    const recent = await db.prepare(
      `SELECT id, endpoint_id, observed_at, dns_ok, tls_ok, issuing_ca, validated_chain_fp,
              leaf_not_after, days_until_expiry, validity_status, policy_status,
              pq_kex_status, pq_auth_status, mtc_status, authorization_error, dns_error, tls_error
       FROM tls_observations
       WHERE endpoint_id = ?
       ORDER BY observed_at DESC
       LIMIT 10`,
    ).bind(ep.id).all<ObsSnapshot>();
    const rows = recent.results;
    if (rows.length === 0) continue;

    const latest = rows[0]!;
    const prev = rows[1] ?? null;
    latestByEndpoint.set(ep.id, latest);

    // 1. Invalid certificate (immediate per-endpoint critical incident)
    if (latest.validity_status === 'invalid') {
      const key = `${ep.id}:invalid`;
      activeConditions.set(`invalid-certificate|${key}`, {
        ruleId: 'invalid-certificate',
        endpointId: ep.id,
        dedupeKey: key,
        severity: 'critical',
        title: `Invalid TLS certificate on ${ep.hostname}`,
        detail: `${ep.hostname} presented an invalid TLS certificate (${latest.authorization_error || 'validation failed'}) at ${latest.observed_at}.`,
        affectedEndpoints: [ep.hostname],
      });
    }

    // 2. Policy noncompliance — correlated by shared CA dependency so e.g. 27
    //    GTS WE1 endpoints form ONE provider-level incident instead of 27 emails.
    if (latest.policy_status === 'noncompliant') {
      const caKey = (latest.issuing_ca || 'unknown-ca').trim();
      const group = policyGroups.get(caKey) ?? { ca: caKey, hostnames: [], endpointIds: [] };
      group.hostnames.push(ep.hostname);
      group.endpointIds.push(ep.id);
      policyGroups.set(caKey, group);
    }

    // 3. Regression from previously compliant state
    if (prev && prev.policy_status === 'compliant' && (latest.policy_status === 'noncompliant' || latest.policy_status === 'at_risk')) {
      const key = `${ep.id}:regression:${latest.observed_at.slice(0, 10)}`;
      activeConditions.set(`compliance-regression|${key}`, {
        ruleId: 'compliance-regression',
        endpointId: ep.id,
        dedupeKey: key,
        severity: 'critical',
        title: `Compliance regression on ${ep.hostname}`,
        detail: `${ep.hostname} regressed from compliant to ${latest.policy_status} (CA: ${prev.issuing_ca || 'unknown'} -> ${latest.issuing_ca || 'unknown'}).`,
        affectedEndpoints: [ep.hostname],
      });
    }

    // 4. Significant CA / chain change (routine same-CA renewals remain silent)
    if (prev && latest.tls_ok === 1 && prev.tls_ok === 1 && latest.issuing_ca && prev.issuing_ca && latest.issuing_ca !== prev.issuing_ca) {
      const key = `${ep.id}:ca:${prev.issuing_ca}->${latest.issuing_ca}`;
      activeConditions.set(`ca-chain-change|${key}`, {
        ruleId: 'ca-chain-change',
        endpointId: ep.id,
        dedupeKey: key,
        severity: latest.policy_status === 'noncompliant' ? 'warning' : 'info',
        title: `Issuing CA changed on ${ep.hostname}`,
        detail: `${ep.hostname} changed issuing CA from "${prev.issuing_ca}" to "${latest.issuing_ca}" (policy status: ${latest.policy_status}).`,
        affectedEndpoints: [ep.hostname],
      });
    }

    // 5. Certificate expiration threshold
    if (latest.days_until_expiry !== null && latest.days_until_expiry > 0 && latest.days_until_expiry <= thresholds.expiry_warning_days) {
      const isCrit = latest.days_until_expiry <= thresholds.expiry_critical_days;
      const key = `${ep.id}:expiring:${latest.leaf_not_after?.slice(0, 10) ?? 'unknown'}`;
      activeConditions.set(`certificate-expiring|${key}`, {
        ruleId: 'certificate-expiring',
        endpointId: ep.id,
        dedupeKey: key,
        severity: isCrit ? 'critical' : 'warning',
        title: `Certificate expiring in ${Math.round(latest.days_until_expiry)}d on ${ep.hostname}`,
        detail: `${ep.hostname} TLS certificate expires on ${latest.leaf_not_after} (${latest.days_until_expiry.toFixed(1)} days remaining).`,
        affectedEndpoints: [ep.hostname],
      });
    }

    // 6. Unexpected loss of previously verified PQ key exchange
    if (prev && prev.pq_kex_status === 'verified_hybrid_pq' && latest.tls_ok === 1 && latest.pq_kex_status === 'classical_only') {
      const key = `${ep.id}:pq-kex-lost`;
      activeConditions.set(`pq-kex-regression|${key}`, {
        ruleId: 'pq-kex-regression',
        endpointId: ep.id,
        dedupeKey: key,
        severity: 'warning',
        title: `Loss of hybrid PQ key exchange on ${ep.hostname}`,
        detail: `${ep.hostname} previously negotiated hybrid PQ key exchange but dropped to classical-only key exchange at ${latest.observed_at}.`,
        affectedEndpoints: [ep.hostname],
      });
    }

    // 7. Repeated probe failures (respect retry threshold)
    let failStreak = 0;
    for (const row of rows) {
      if (row.dns_ok === 0 || row.tls_ok === 0) failStreak += 1;
      else break;
    }
    if (failStreak >= thresholds.failure_streak_threshold) {
      const key = `${ep.id}:unreachable`;
      const isRetiredCandidate = ep.eligibility_reason === 'potentially_retired_asset';
      activeConditions.set(`probe-failure-streak|${key}`, {
        ruleId: 'probe-failure-streak',
        endpointId: ep.id,
        dedupeKey: key,
        severity: isRetiredCandidate ? 'info' : 'warning',
        title: isRetiredCandidate
          ? `Potentially retired asset unreachable: ${ep.hostname}`
          : `Repeated probe failures on ${ep.hostname}`,
        detail: isRetiredCandidate
          ? `${ep.hostname} (classified as potentially retired asset) failed ${failStreak} consecutive probes (${latest.dns_error || latest.tls_error || 'unreachable'}). Review with operator before altering DNS or GitHub Pages.`
          : `${ep.hostname} failed ${failStreak} consecutive TLS probes (last error: ${latest.dns_error || latest.tls_error || 'unreachable'}).`,
        affectedEndpoints: [ep.hostname],
      });
    }
  }

  // Materialize correlated provider-wide policy incidents (1 incident per CA dependency)
  const daysToCutoff = daysUntilDate('2027-03-15', now);
  const cutoffPassed = daysToCutoff <= 0;
  const escalationCritical = daysToCutoff <= 14; // Mar 1 critical escalation window
  for (const [, group] of policyGroups.entries()) {
    const sortedHosts = [...group.hostnames].sort();
    const key = `provider:ca:${group.ca}`;
    const sev: AlertSeverity = (cutoffPassed || escalationCritical) ? 'critical' : 'warning';
    const preview = sortedHosts.slice(0, 10).join(', ') + (sortedHosts.length > 10 ? ` (+${sortedHosts.length - 10} more)` : '');
    const prefix = cutoffPassed ? 'Active Chrome policy noncompliance' : 'Future-policy exposure (Chrome Mar 15, 2027)';
    activeConditions.set(`policy-noncompliant|${key}`, {
      ruleId: 'policy-noncompliant',
      endpointId: null,
      dedupeKey: key,
      severity: sev,
      title: `${prefix} via ${group.ca} (${sortedHosts.length} endpoint${sortedHosts.length === 1 ? '' : 's'})`,
      detail: `${sortedHosts.length} monitored endpoint(s) share issuing CA "${group.ca}" which fails Chrome's March 15, 2027 ECDSA P-256 CA policy (${daysToCutoff > 0 ? `${daysToCutoff}d remaining` : 'enforced'}). Affected: ${preview}. Individual endpoint evidence is preserved in Endpoint Inventory.`,
      affectedEndpoints: sortedHosts,
    });
  }

  // 8. Portfolio-wide stale monitoring data check
  const lastRun = await db.prepare(
    "SELECT started_at, status FROM tls_probe_runs WHERE status IN ('ok', 'partial') ORDER BY started_at DESC LIMIT 1",
  ).first<{ started_at: string; status: string }>();
  if (lastRun) {
    const ageHours = (now.getTime() - Date.parse(lastRun.started_at)) / 3_600_000;
    if (Number.isFinite(ageHours) && ageHours > thresholds.stale_after_hours) {
      const key = 'portfolio:stale';
      activeConditions.set(`stale-monitoring|${key}`, {
        ruleId: 'stale-monitoring',
        endpointId: null,
        dedupeKey: key,
        severity: 'warning',
        title: 'TLS monitoring data is stale',
        detail: `No successful TLS portfolio scan in ${Math.round(ageHours)}h (threshold ${thresholds.stale_after_hours}h). Last run: ${lastRun.started_at}.`,
        affectedEndpoints: [],
      });
    }
  }

  // Load currently open/acknowledged alerts
  const openAlerts = await db.prepare(
    "SELECT id, rule_id, endpoint_id, dedupe_key, severity, status, title, detail, affected_count, affected_endpoints_json FROM tls_alerts WHERE status IN ('open', 'acknowledged')",
  ).all<{
    id: string; rule_id: string; endpoint_id: string | null; dedupe_key: string;
    severity: AlertSeverity; status: string; title: string; detail: string;
    affected_count: number; affected_endpoints_json: string;
  }>();
  const openByComposite = new Map(openAlerts.results.map(a => [`${a.rule_id}|${a.dedupe_key}`, a]));

  let opened = 0;
  let updated = 0;
  let resolved = 0;
  let emailsSent = 0;
  const link = dashboardLink(env);

  for (const [composite, alert] of activeConditions.entries()) {
    const existing = openByComposite.get(composite);
    const affectedJson = JSON.stringify(alert.affectedEndpoints);
    const affectedCount = alert.affectedEndpoints.length || 1;

    if (existing) {
      const prevHosts = parseJsonArray(existing.affected_endpoints_json);
      const prevSet = new Set(prevHosts);
      const nextSet = new Set(alert.affectedEndpoints);
      const added = alert.affectedEndpoints.filter(h => !prevSet.has(h));
      const removed = prevHosts.filter(h => !nextSet.has(h));
      const escalated = severityRank(alert.severity) > severityRank(existing.severity);
      // Endpoints that left the monitored set are an administrative consequence of
      // retirement/pause, never a partial TLS recovery.
      const removedReal = removed.filter(h => !excludedHostnames.has(h));
      const addedReal = added.filter(h => !excludedHostnames.has(h));
      const administrativeOnly = removedReal.length === 0 && addedReal.length === 0;

      await db.prepare(
        'UPDATE tls_alerts SET last_seen_at = ?, severity = ?, title = ?, detail = ?, affected_count = ?, affected_endpoints_json = ? WHERE id = ?',
      ).bind(nowIso, alert.severity, alert.title.slice(0, 200), alert.detail.slice(0, 2000), affectedCount, affectedJson, existing.id).run();

      // Correlated incident material change notifications: partial recovery, new exposure, or deadline escalation
      if (added.length > 0 || removed.length > 0 || escalated) {
        updated += 1;
        if (!administrativeOnly && notifications.enabled && notifications.immediate_alerts) {
          const changeNotes: string[] = [];
          if (removedReal.length > 0) changeNotes.push(`Partial recovery (${removedReal.length} endpoint(s) cleared: ${removedReal.slice(0, 8).join(', ')}).`);
          if (addedReal.length > 0) changeNotes.push(`New exposure (${addedReal.length} endpoint(s) added: ${addedReal.slice(0, 8).join(', ')}).`);
          if (escalated) changeNotes.push(`Severity escalated from ${existing.severity} to ${alert.severity} due to approaching enforcement milestone.`);
          const isPartialRecovery = removedReal.length > 0 && addedReal.length === 0 && !escalated;
          const subjectTag = isPartialRecovery ? 'PARTIAL RECOVERY' : escalated ? 'ESCALATED' : 'UPDATED';
          const emailStatus = await sendDeduplicatedEmail(env, {
            kind: isPartialRecovery ? 'recovery' : 'alert',
            alertId: existing.id,
            dedupeKey: `update:${existing.id}:${affectedCount}:${addedReal.length}:${removedReal.length}:${alert.severity}:${nowIso.slice(0, 10)}`,
            recipient: notifications.email_to,
            subject: `[CF Lab TLS] ${subjectTag}: ${alert.title}`,
            text: `${changeNotes.join(' ')}\n\nCurrent state: ${alert.detail}\n\nDashboard: ${link}`,
            html: `<p><strong>${escapeHtml(alert.title)}</strong></p><p>${escapeHtml(changeNotes.join(' '))}</p><p>${escapeHtml(alert.detail)}</p><p><a href="${escapeHtml(link)}">Open TLS &amp; Cryptographic Readiness Dashboard</a></p>`,
            nowIso,
          });
          if (emailStatus === 'sent') emailsSent += 1;
        }
      }
      continue;
    }

    const id = crypto.randomUUID();
    const res = await db.prepare(
      `INSERT INTO tls_alerts (id, rule_id, endpoint_id, dedupe_key, severity, status, title, detail, affected_count, affected_endpoints_json, first_detected_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(rule_id, dedupe_key) DO UPDATE SET
         status = 'open',
         severity = excluded.severity,
         title = excluded.title,
         detail = excluded.detail,
         affected_count = excluded.affected_count,
         affected_endpoints_json = excluded.affected_endpoints_json,
         last_seen_at = excluded.last_seen_at,
         resolved_at = NULL`,
    ).bind(id, alert.ruleId, alert.endpointId, alert.dedupeKey, alert.severity, alert.title.slice(0, 200), alert.detail.slice(0, 2000), affectedCount, affectedJson, nowIso, nowIso).run();

    if (Number(res.meta.changes ?? 0) > 0) {
      opened += 1;
      const isAcknowledged = alert.endpointId ? ackSet.has(`${alert.endpointId}:${alert.ruleId}`) : false;
      if (notifications.enabled && notifications.immediate_alerts && !isAcknowledged) {
        const storedRow = await db.prepare('SELECT id FROM tls_alerts WHERE rule_id = ? AND dedupe_key = ?')
          .bind(alert.ruleId, alert.dedupeKey).first<{ id: string }>();
        const emailStatus = await sendDeduplicatedEmail(env, {
          kind: 'alert',
          alertId: storedRow?.id ?? id,
          dedupeKey: `${alert.ruleId}:${alert.dedupeKey}:${nowIso.slice(0, 10)}`,
          recipient: notifications.email_to,
          subject: `[CF Lab TLS] ${alert.severity.toUpperCase()}: ${alert.title}`,
          text: `${alert.detail}\n\nDashboard: ${link}\n\nAutomated deterministic alert from CF Lab TLS & Cryptographic Readiness Observatory.`,
          html: `<p><strong>${escapeHtml(alert.title)}</strong></p><p>${escapeHtml(alert.detail)}</p><p><a href="${escapeHtml(link)}">Open TLS &amp; Cryptographic Readiness Dashboard</a></p>`,
          nowIso,
        });
        if (emailStatus === 'sent') emailsSent += 1;
      }
    }
  }

  // Resolve alerts whose conditions have completely cleared
  for (const [composite, existing] of openByComposite.entries()) {
    if (activeConditions.has(composite)) continue;
    if (existing.rule_id === 'ca-chain-change') continue;
    const epLatest = existing.endpoint_id ? latestByEndpoint.get(existing.endpoint_id) : undefined;
    if (existing.rule_id === 'compliance-regression' && epLatest && epLatest.policy_status !== 'compliant') {
      continue;
    }
    if (existing.rule_id === 'pq-kex-regression' && epLatest && epLatest.pq_kex_status !== 'verified_hybrid_pq') {
      continue;
    }

    // A condition can vanish because TLS genuinely recovered — or because the
    // endpoint left the monitored set (retired/paused. Only the former may be
    // reported as a recovery; the latter is closed administratively and silently.
    const affectedHosts = parseJsonArray(existing.affected_endpoints_json);
    const endpointExcluded = existing.endpoint_id !== null && !monitoredIds.has(existing.endpoint_id);
    const correlatedFullyExcluded = existing.endpoint_id === null
      && affectedHosts.length > 0
      && affectedHosts.every(h => excludedHostnames.has(h));
    const administrative = endpointExcluded || correlatedFullyExcluded;
    let resolutionKind: AlertResolutionKind = 'recovered';
    let resolutionNote = 'Condition cleared while the endpoint remained monitored.';
    if (administrative) {
      const state: EndpointLifecycleState = existing.endpoint_id
        ? (lifecycleById.get(existing.endpoint_id) ?? 'paused')
        : 'paused';
      resolutionKind = existing.endpoint_id ? administrativeResolutionKind(state) : 'monitoring_disabled';
      resolutionNote = existing.endpoint_id
        ? `Monitoring stopped by operator action (${state}); resolved administratively, not a TLS recovery.`
        : 'All affected endpoints were excluded from monitoring by operator action; resolved administratively, not a TLS recovery.';
    }

    await db.prepare(
      "UPDATE tls_alerts SET status = 'resolved', resolved_at = ?, resolution_kind = ?, resolution_note = ? WHERE id = ?",
    ).bind(nowIso, resolutionKind, resolutionNote, existing.id).run();
    resolved += 1;
    if (!administrative && notifications.enabled && notifications.recovery_alerts) {
      const emailStatus = await sendDeduplicatedEmail(env, {
        kind: 'recovery',
        alertId: existing.id,
        dedupeKey: `resolved:${existing.id}:${nowIso.slice(0, 10)}`,
        recipient: notifications.email_to,
        subject: `[CF Lab TLS] RESOLVED: ${existing.title}`,
        text: `Previously reported condition is now completely resolved:\n${existing.title}\n\nOriginal detail: ${existing.detail}\nResolved at: ${nowIso}\nDashboard: ${link}`,
        html: `<p><strong>Resolved: ${escapeHtml(existing.title)}</strong></p><p>${escapeHtml(existing.detail)}</p><p>Resolved at ${escapeHtml(nowIso)}.</p><p><a href="${escapeHtml(link)}">Open TLS &amp; Cryptographic Readiness Dashboard</a></p>`,
        nowIso,
      });
      if (emailStatus === 'sent') emailsSent += 1;
    }
  }

  return { alerts_opened: opened, alerts_updated: updated, alerts_resolved: resolved, emails_sent: emailsSent };
}

export interface WeeklyReportData {
  subject: string;
  generated_at: string;
  policy_version: string;
  portfolio: {
    total_eligible: number;
    valid: number;
    expiring_soon: number;
    invalid: number;
    unreachable: number;
    unverified: number;
    compliant: number;
    at_risk: number;
    noncompliant: number;
    insufficient_evidence: number;
    pq_kex_verified: number;
    pq_kex_unknown: number;
    pq_auth_verified: number;
    pq_auth_unknown: number;
    mtc_verified: number;
    mtc_probe_insufficient: number;
  };
  excluded: { retired: number; paused: number };
  changes_last_7d: string[];
  new_compliance_issues: string[];
  expiring_warnings: string[];
  upcoming_deadlines: { date: string; kind: string; title: string; days_remaining: number }[];
  provider_announcements: { provider: string; title: string; published_at: string; capability_state: string; review_status: string; source_url: string }[];
  pending_intel_count: number;
  probe_health: { last_run_at: string | null; status: string; runs_7d: number; failures_7d: number };
  operator_actions: string[];
  requires_action: boolean;
  text: string;
  html: string;
}

export async function buildWeeklyReport(env: Bindings, now = new Date()): Promise<WeeklyReportData> {
  const db = env.DB;
  const nowIso = now.toISOString();
  const weekAgoIso = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const [policy, thresholds, milestones] = await Promise.all([
    loadActivePolicy(db),
    loadThresholds(db),
    loadOperationalMilestones(db),
  ]);

  const endpoints = await db.prepare(
    'SELECT id, hostname, provider, eligibility_reason FROM tls_endpoints WHERE active = 1 AND monitoring_eligible = 1 ORDER BY hostname',
  ).all<{ id: string; hostname: string; provider: string; eligibility_reason: string | null }>();

  // Retired/paused endpoints are excluded from the monitored denominator and
  // reported separately so the operational report never miscounts coverage.
  const lifecycleRows = await db.prepare(
    'SELECT lifecycle_state, COUNT(*) AS n FROM tls_endpoints WHERE active = 1 GROUP BY lifecycle_state',
  ).all<{ lifecycle_state: string | null; n: number }>();
  const excludedCounts = { retired: 0, paused: 0 };
  for (const row of lifecycleRows.results) {
    const count = Number(row.n ?? 0);
    if (row.lifecycle_state === 'retired') excludedCounts.retired += count;
    else if (row.lifecycle_state === 'paused') excludedCounts.paused += count;
  }

  const latestRows = await db.prepare(
    `SELECT o.endpoint_id, o.observed_at, o.issuing_ca, o.leaf_not_after, o.days_until_expiry,
            o.validity_status, o.policy_status, o.pq_kex_status, o.pq_auth_status, o.mtc_status, o.assessment_json
     FROM tls_observations o
     JOIN (
       SELECT endpoint_id, MAX(observed_at) AS max_at FROM tls_observations GROUP BY endpoint_id
     ) latest ON latest.endpoint_id = o.endpoint_id AND latest.max_at = o.observed_at`,
  ).all<{
    endpoint_id: string; observed_at: string; issuing_ca: string | null; leaf_not_after: string | null;
    days_until_expiry: number | null; validity_status: string; policy_status: string;
    pq_kex_status: string; pq_auth_status: string; mtc_status: string; assessment_json: string;
  }>();
  const latestMap = new Map(latestRows.results.map(r => [r.endpoint_id, r]));

  const p = {
    total_eligible: endpoints.results.length,
    valid: 0, expiring_soon: 0, invalid: 0, unreachable: 0, unverified: 0,
    compliant: 0, at_risk: 0, noncompliant: 0, insufficient_evidence: 0,
    pq_kex_verified: 0, pq_kex_unknown: 0,
    pq_auth_verified: 0, pq_auth_unknown: 0,
    mtc_verified: 0, mtc_probe_insufficient: 0,
  };
  const expiringWarnings: string[] = [];
  const operatorActions: string[] = [];

  for (const ep of endpoints.results) {
    const obs = latestMap.get(ep.id);
    if (!obs) {
      p.unverified += 1;
      p.insufficient_evidence += 1;
      p.pq_kex_unknown += 1;
      p.pq_auth_unknown += 1;
      continue;
    }
    if (obs.validity_status === 'valid') p.valid += 1;
    else if (obs.validity_status === 'expiring_soon') p.expiring_soon += 1;
    else if (obs.validity_status === 'invalid') p.invalid += 1;
    else if (obs.validity_status === 'unreachable') p.unreachable += 1;
    else p.unverified += 1;

    if (obs.policy_status === 'compliant') p.compliant += 1;
    else if (obs.policy_status === 'at_risk') p.at_risk += 1;
    else if (obs.policy_status === 'noncompliant') p.noncompliant += 1;
    else p.insufficient_evidence += 1;

    if (obs.pq_kex_status === 'verified_hybrid_pq') p.pq_kex_verified += 1;
    else if (obs.pq_kex_status !== 'classical_only') p.pq_kex_unknown += 1;

    if (obs.pq_auth_status === 'verified') p.pq_auth_verified += 1;
    else if (obs.pq_auth_status !== 'classical_only') p.pq_auth_unknown += 1;

    if (obs.mtc_status === 'verified') p.mtc_verified += 1;
    else if (obs.mtc_status === 'probe_insufficient') p.mtc_probe_insufficient += 1;

    if (obs.days_until_expiry !== null && obs.days_until_expiry <= thresholds.expiry_warning_days) {
      expiringWarnings.push(`${ep.hostname}: expires ${obs.leaf_not_after?.slice(0, 10) ?? 'soon'} (${obs.days_until_expiry.toFixed(1)} days)`);
    }
    if (obs.validity_status === 'invalid') {
      operatorActions.push(`${ep.hostname}: CURRENT TLS INVALID — immediate investigation required.`);
    } else if (obs.validity_status === 'unreachable') {
      operatorActions.push(ep.eligibility_reason === 'potentially_retired_asset'
        ? `${ep.hostname}: Potentially retired asset (NXDOMAIN) — operator review pending.`
        : `${ep.hostname}: Unreachable — investigate DNS/TLS reachability.`);
    }
  }

  if (p.noncompliant > 0) {
    operatorActions.push(`${p.noncompliant} endpoint(s) have future-policy exposure under ${policy.version} (valid today; Chrome cutoff 2027-03-15). Follow escalation milestones: Jan 15 review -> Feb 1 escalation -> Feb 15 target -> Mar 1 critical.`);
  }

  const recentAlerts = await db.prepare(
    'SELECT rule_id, severity, status, title, affected_count, first_detected_at, resolved_at, resolution_kind FROM tls_alerts WHERE first_detected_at >= ? OR resolved_at >= ? ORDER BY last_seen_at DESC LIMIT 20',
  ).bind(weekAgoIso, weekAgoIso).all<{
    rule_id: string; severity: string; status: string; title: string; affected_count: number;
    first_detected_at: string; resolved_at: string | null; resolution_kind: string | null;
  }>();
  const changes7d = recentAlerts.results.map(a => {
    if (a.status !== 'resolved') return `[${a.severity.toUpperCase()}] ${a.title} (${a.first_detected_at.slice(0, 10)})`;
    const label = a.resolution_kind === 'administrative_retirement'
      ? 'administrative retirement'
      : a.resolution_kind === 'monitoring_paused' || a.resolution_kind === 'monitoring_disabled'
        ? 'monitoring excluded'
        : 'recovered';
    return `[RESOLVED · ${label}] ${a.title} (${a.resolved_at?.slice(0, 10)})`;
  });
  const newComplianceIssues = recentAlerts.results
    .filter(a => a.status !== 'resolved' && (a.rule_id === 'policy-noncompliant' || a.rule_id === 'compliance-regression' || a.rule_id === 'invalid-certificate'))
    .map(a => a.title);

  const upcomingDeadlines = [
    ...milestones.map(m => ({ date: m.date, kind: m.kind, title: m.title, days_remaining: daysUntilDate(m.date, now) })),
    ...MIGRATION_TIMELINE.filter(m => m.kind === 'provider_milestone').map(m => ({ date: m.date, kind: m.kind, title: m.title, days_remaining: daysUntilDate(m.date, now) })),
  ]
    .filter(m => m.days_remaining >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 8);

  const intelRows = await db.prepare(
    "SELECT provider, title, published_at, capability_state, review_status, source_url FROM tls_provider_intel WHERE active = 1 AND review_status != 'dismissed' ORDER BY CASE review_status WHEN 'pending_review' THEN 0 ELSE 1 END, published_at DESC LIMIT 8",
  ).all<{ provider: string; title: string; published_at: string; capability_state: string; review_status: string; source_url: string }>();
  const pendingIntelCount = intelRows.results.filter(i => i.review_status === 'pending_review').length;
  if (pendingIntelCount > 0) {
    operatorActions.push(`${pendingIntelCount} new provider intelligence update(s) await human review in Provider Intelligence & Policies.`);
  }

  const runs7d = await db.prepare(
    'SELECT started_at, status FROM tls_probe_runs WHERE started_at >= ? ORDER BY started_at DESC',
  ).bind(weekAgoIso).all<{ started_at: string; status: string }>();
  const lastRun = runs7d.results[0] ?? await db.prepare(
    'SELECT started_at, status FROM tls_probe_runs ORDER BY started_at DESC LIMIT 1',
  ).first<{ started_at: string; status: string }>();
  const probeHealth = {
    last_run_at: lastRun?.started_at ?? null,
    status: lastRun?.status ?? 'no_runs',
    runs_7d: runs7d.results.length,
    failures_7d: runs7d.results.filter(r => r.status === 'failed').length,
  };

  const requiresAction = operatorActions.length > 0;
  const link = dashboardLink(env);
  const subject = 'CF Lab — TLS & Cryptographic Readiness Report';

  const textLines = [
    subject,
    `Generated: ${nowIso} | Policy: ${policy.version}`,
    '',
    '1. Overall Portfolio Health',
    `   Monitored endpoints: ${p.total_eligible}`,
    `   Excluded from monitoring: ${excludedCounts.retired} retired, ${excludedCounts.paused} paused (history retained, never counted as healthy or recovered)`,
    `   Current TLS validity: ${p.valid} valid, ${p.expiring_soon} expiring soon, ${p.invalid} invalid, ${p.unreachable} unreachable, ${p.unverified} unverified`,
    `   Future browser policy compliance: ${p.compliant}/${p.total_eligible} compliant, ${p.at_risk} at risk, ${p.noncompliant} future-policy exposure/noncompliant, ${p.insufficient_evidence} insufficient evidence`,
    '',
    '2. Changes Since Previous Report (7d)',
    ...(changes7d.length ? changes7d.map(c => `   - ${c}`) : ['   - No material alert or compliance changes in the last 7 days.']),
    '',
    '3. Active Correlated & Endpoint Compliance Issues',
    ...(newComplianceIssues.length ? newComplianceIssues.map(c => `   - ${c}`) : ['   - None.']),
    '',
    '4. Certificate Expiration Warnings',
    ...(expiringWarnings.length ? expiringWarnings.map(w => `   - ${w}`) : [`   - None within ${thresholds.expiry_warning_days} days.`]),
    '',
    '5. Upcoming Operational Milestones & Policy Deadlines',
    ...upcomingDeadlines.map(d => `   - ${d.date} (${d.days_remaining}d) [${d.kind}]: ${d.title}`),
    '',
    '6. Post-Quantum Adoption Progress',
    `   Hybrid PQ key exchange: ${p.pq_kex_verified}/${p.total_eligible} verified (${p.pq_kex_unknown} unknown/unsupported)`,
    `   PQ authentication: ${p.pq_auth_verified}/${p.total_eligible} verified (${p.pq_auth_unknown} unknown)`,
    `   Merkle Tree Certificates: ${p.mtc_verified}/${p.total_eligible} verified (${p.mtc_probe_insufficient} probe-capability-insufficient)`,
    '',
    `7. Relevant Provider Announcements (${pendingIntelCount} pending review)`,
    ...intelRows.results.map(i => `   - [${i.provider} / ${i.capability_state}${i.review_status === 'pending_review' ? ' / NEW' : ''}] ${i.title} (${i.published_at}) — ${i.source_url}`),
    '',
    '8. Probe Health',
    `   Last scan: ${probeHealth.last_run_at ?? 'none'} (${probeHealth.status}); 7d runs: ${probeHealth.runs_7d} (${probeHealth.failures_7d} failed)`,
    '',
    '9. Operator Actions',
    ...(requiresAction ? operatorActions.map(a => `   - ${a}`) : ['   No operator action is currently required.']),
    '',
    `Dashboard: ${link}`,
  ];

  const html = `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;color:#1f2933;line-height:1.5">
<h2>${escapeHtml(subject)}</h2>
<p style="color:#5f6b7a">Generated ${escapeHtml(nowIso)} &middot; Policy ${escapeHtml(policy.version)}</p>
<h3>Overall portfolio health</h3>
<ul>
<li>Monitored endpoints: <strong>${p.total_eligible}</strong></li>
<li>Excluded from monitoring: ${excludedCounts.retired} retired, ${excludedCounts.paused} paused</li>
<li>Current TLS validity: ${p.valid} valid, ${p.expiring_soon} expiring soon, ${p.invalid} invalid, ${p.unreachable} unreachable, ${p.unverified} unverified</li>
<li>Future browser policy compliance: ${p.compliant}/${p.total_eligible} compliant, ${p.at_risk} at risk, ${p.noncompliant} exposed/noncompliant, ${p.insufficient_evidence} insufficient evidence</li>
<li>Post-quantum KEX: ${p.pq_kex_verified}/${p.total_eligible} verified (${p.pq_kex_unknown} unknown)</li>
<li>Post-quantum auth: ${p.pq_auth_verified}/${p.total_eligible} verified &middot; MTC: ${p.mtc_verified}/${p.total_eligible} verified (${p.mtc_probe_insufficient} probe-limited)</li>
</ul>
<h3>Operator actions</h3>
${requiresAction
    ? `<ul>${operatorActions.map(a => `<li>${escapeHtml(a)}</li>`).join('')}</ul>`
    : '<p><strong>No operator action is currently required.</strong></p>'}
<h3>Upcoming milestones &amp; deadlines</h3>
<ul>${upcomingDeadlines.map(d => `<li><strong>${escapeHtml(d.date)}</strong> (${d.days_remaining}d, ${escapeHtml(d.kind)}): ${escapeHtml(d.title)}</li>`).join('')}</ul>
<h3>Provider intelligence (${pendingIntelCount} pending review)</h3>
<ul>${intelRows.results.slice(0, 6).map(i => `<li>[${escapeHtml(i.provider)}] <a href="${escapeHtml(i.source_url)}">${escapeHtml(i.title)}</a> (${escapeHtml(i.published_at)})</li>`).join('')}</ul>
<h3>Probe health</h3>
<p>Last scan: ${escapeHtml(probeHealth.last_run_at ?? 'none')} (${escapeHtml(probeHealth.status)}) &middot; 7d runs: ${probeHealth.runs_7d} (${probeHealth.failures_7d} failed)</p>
<p><a href="${escapeHtml(link)}">Open TLS &amp; Cryptographic Readiness Dashboard</a></p>
</body></html>`;

  return {
    subject,
    generated_at: nowIso,
    policy_version: policy.version,
    portfolio: p,
    excluded: excludedCounts,
    changes_last_7d: changes7d,
    new_compliance_issues: newComplianceIssues,
    expiring_warnings: expiringWarnings,
    upcoming_deadlines: upcomingDeadlines,
    provider_announcements: intelRows.results,
    pending_intel_count: pendingIntelCount,
    probe_health: probeHealth,
    operator_actions: requiresAction ? operatorActions : ['No operator action is currently required.'],
    requires_action: requiresAction,
    text: textLines.join('\n'),
    html,
  };
}

function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export async function runTlsDailyMaintenance(env: Bindings, now = new Date()): Promise<{
  pruned_observations: number;
  alerts: AlertEvaluationSummary;
  weekly_digest_sent: boolean;
  deadline_review_window: boolean;
}> {
  const pruned = await pruneDetailedObservations(env.DB, now);
  const alerts = await evaluateTlsAlerts(env, { now });
  const notifications = await loadNotificationSettings(env.DB);
  const thresholds = await loadThresholds(env.DB);
  const reviewWindow = isInsideDeadlineReviewWindow(now, thresholds.deadline_daily_review_window_days);

  let weeklySent = false;
  if (notifications.enabled) {
    const isWeeklyDay = now.getUTCDay() === notifications.weekly_digest_day_utc;
    if (isWeeklyDay) {
      const report = await buildWeeklyReport(env, now);
      const res = await sendDeduplicatedEmail(env, {
        kind: 'weekly_digest',
        alertId: null,
        dedupeKey: `weekly:${isoWeekKey(now)}`,
        recipient: notifications.email_to,
        subject: report.subject,
        text: report.text,
        html: report.html,
        nowIso: now.toISOString(),
      });
      weeklySent = res === 'sent';
    } else if (reviewWindow.active && reviewWindow.nearest_deadline) {
      const report = await buildWeeklyReport(env, now);
      if (report.portfolio.noncompliant > 0 || report.portfolio.at_risk > 0) {
        await sendDeduplicatedEmail(env, {
          kind: 'policy_review',
          alertId: null,
          dedupeKey: `deadline-review:${now.toISOString().slice(0, 10)}`,
          recipient: notifications.email_to,
          subject: `[CF Lab TLS] ${reviewWindow.days_remaining}d to ${reviewWindow.nearest_deadline.date}: ${report.portfolio.noncompliant} exposed`,
          text: report.text,
          html: report.html,
          nowIso: now.toISOString(),
        });
      }
    }
  }

  return {
    pruned_observations: pruned,
    alerts,
    weekly_digest_sent: weeklySent,
    deadline_review_window: reviewWindow.active,
  };
}
