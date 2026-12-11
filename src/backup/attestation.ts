// Storage for the workflow-recorded backup attestation.
//
// This module is the only place that writes `bs_backup_attestations`. It treats
// the incoming report as untrusted input:
//
//   * every field is validated and bounded, and an unknown extra field is
//     rejected rather than ignored;
//   * `ok` is recomputed from the per-database capture timestamps and the
//     isolated-restore outcome, so a report cannot claim success for a database
//     it did not capture;
//   * `workflow_run_id` is the idempotency key, so a retried or duplicated
//     delivery records once;
//   * a report whose `checked_at` is older than the newest stored report is
//     refused, so a replayed or delayed delivery cannot move the attestation
//     backwards.

import { BACKUP_DATABASES, BACKUP_EVIDENCE_MAX_AGE_HOURS, type BackupDatabaseStatus } from './evidence';

export const MAX_ATTESTATION_BYTES = 20_000;
/** How far ahead of this Worker's clock a report timestamp may be. */
export const ATTESTATION_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const RUN_ID_PATTERN = /^\d{1,20}$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export interface AttestationDatabase {
  database: string;
  status: BackupDatabaseStatus;
  captured_at: string | null;
  bytes: number | null;
  rows: number | null;
  sha256: string | null;
  verified: boolean | null;
  note: string | null;
}

export interface AttestationInput {
  workflow: { run_id: string; name: string; ref: string; event: string };
  revision: string;
  checked_at: string;
  max_age_hours: number;
  databases: AttestationDatabase[];
  problems: string[];
}

export type AttestationFailure =
  | 'invalid_payload'
  | 'unsupported_field'
  | 'invalid_workflow'
  | 'invalid_revision'
  | 'invalid_checked_at'
  | 'future_checked_at'
  | 'stale_checked_at'
  | 'invalid_max_age_hours'
  | 'incomplete_coverage'
  | 'too_large';

export type AttestationValidation =
  | { ok: true; value: AttestationInput }
  | { ok: false; reason: AttestationFailure; message: string };

class AttestationError extends Error {
  constructor(public reason: AttestationFailure, message: string) {
    super(message);
    this.name = 'AttestationError';
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function bounded(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new AttestationError('invalid_payload', `${field} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

function optionalNumber(value: unknown, max: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return null;
  return Math.floor(value);
}

function databaseEntry(value: unknown): AttestationDatabase {
  const entry = record(value);
  if (!entry) throw new AttestationError('invalid_payload', 'each database entry must be an object');
  for (const key of Object.keys(entry)) {
    if (!['database', 'status', 'captured_at', 'bytes', 'rows', 'sha256', 'verified', 'note'].includes(key)) {
      throw new AttestationError('unsupported_field', `unsupported database field: ${key.slice(0, 40)}`);
    }
  }
  const database = bounded(entry.database, 'database', 64);
  if (!(BACKUP_DATABASES as readonly string[]).includes(database)) {
    throw new AttestationError('incomplete_coverage', `unknown database: ${database}`);
  }
  if (entry.status !== 'fresh' && entry.status !== 'stale' && entry.status !== 'missing') {
    throw new AttestationError('invalid_payload', 'status must be fresh, stale, or missing');
  }
  let capturedAt: string | null = null;
  if (entry.captured_at !== undefined && entry.captured_at !== null) {
    if (typeof entry.captured_at !== 'string' || !ISO_PATTERN.test(entry.captured_at) || !Number.isFinite(Date.parse(entry.captured_at))) {
      throw new AttestationError('invalid_payload', 'captured_at must be an ISO 8601 timestamp with milliseconds');
    }
    capturedAt = entry.captured_at;
  }
  if (entry.status === 'fresh' && capturedAt === null) {
    throw new AttestationError('invalid_payload', 'a fresh database entry must carry captured_at');
  }
  let sha256: string | null = null;
  if (entry.sha256 !== undefined && entry.sha256 !== null) {
    if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      throw new AttestationError('invalid_payload', 'sha256 must be 64 lowercase hex characters');
    }
    sha256 = entry.sha256;
  }
  let verified: boolean | null = null;
  if (entry.verified !== undefined && entry.verified !== null) {
    if (typeof entry.verified !== 'boolean') throw new AttestationError('invalid_payload', 'verified must be a boolean');
    verified = entry.verified;
  }
  return {
    database,
    status: entry.status,
    captured_at: capturedAt,
    bytes: optionalNumber(entry.bytes, 1_000_000_000),
    rows: optionalNumber(entry.rows, 1_000_000_000),
    sha256,
    verified,
    note: entry.note === undefined || entry.note === null ? null : bounded(entry.note, 'note', 300),
  };
}


export function validateAttestation(body: unknown, now = new Date()): AttestationValidation {
  try {
    const payload = record(body);
    if (!payload) throw new AttestationError('invalid_payload', 'the report must be a JSON object');
    for (const key of Object.keys(payload)) {
      if (!['workflow', 'revision', 'checked_at', 'max_age_hours', 'databases', 'problems'].includes(key)) {
        throw new AttestationError('unsupported_field', `unsupported field: ${key.slice(0, 40)}`);
      }
    }
    const workflow = record(payload.workflow);
    if (!workflow) throw new AttestationError('invalid_workflow', 'workflow must be an object');
    for (const key of Object.keys(workflow)) {
      if (!['run_id', 'name', 'ref', 'event', 'repository'].includes(key)) {
        throw new AttestationError('unsupported_field', `unsupported workflow field: ${key.slice(0, 40)}`);
      }
    }
    const runId = typeof workflow.run_id === 'string' ? workflow.run_id : String(workflow.run_id ?? '');
    if (!RUN_ID_PATTERN.test(runId)) throw new AttestationError('invalid_workflow', 'workflow.run_id must be a numeric run id');
    const revision = typeof payload.revision === 'string' ? payload.revision : '';
    if (!REVISION_PATTERN.test(revision)) throw new AttestationError('invalid_revision', 'revision must be a 40-character lowercase commit SHA');
    if (typeof payload.checked_at !== 'string' || !ISO_PATTERN.test(payload.checked_at) || !Number.isFinite(Date.parse(payload.checked_at))) {
      throw new AttestationError('invalid_checked_at', 'checked_at must be an ISO 8601 timestamp with milliseconds');
    }
    const checkedAt = payload.checked_at;
    const ahead = Date.parse(checkedAt) - now.getTime();
    if (ahead > ATTESTATION_FUTURE_TOLERANCE_MS) throw new AttestationError('future_checked_at', 'checked_at is in the future');
    if (-ahead > BACKUP_EVIDENCE_MAX_AGE_HOURS * 3_600_000) {
      throw new AttestationError('stale_checked_at', `checked_at is older than ${BACKUP_EVIDENCE_MAX_AGE_HOURS}h`);
    }
    const maxAge = Number(payload.max_age_hours);
    if (!Number.isFinite(maxAge) || maxAge <= 0 || maxAge > 168) {
      throw new AttestationError('invalid_max_age_hours', 'max_age_hours must be between 0 and 168');
    }
    if (!Array.isArray(payload.databases)) throw new AttestationError('invalid_payload', 'databases must be an array');
    if (payload.databases.length > 12) throw new AttestationError('invalid_payload', 'databases has too many entries');
    const databases = payload.databases.map(databaseEntry);
    const reported = new Set(databases.map(entry => entry.database));
    if (databases.length !== BACKUP_DATABASES.length || reported.size !== databases.length) {
      throw new AttestationError('incomplete_coverage', `the report must contain exactly one entry for each of ${BACKUP_DATABASES.join(', ')}`);
    }
    const problemsRaw = payload.problems ?? [];
    if (!Array.isArray(problemsRaw) || problemsRaw.length > 20) {
      throw new AttestationError('invalid_payload', 'problems must be an array of at most 20 entries');
    }
    const problems = problemsRaw.map(problem => {
      if (typeof problem !== 'string' || problem.length > 200) {
        throw new AttestationError('invalid_payload', 'each problem must be a string of at most 200 characters');
      }
      return problem;
    });
    const value: AttestationInput = {
      workflow: {
        run_id: runId,
        name: bounded(workflow.name, 'workflow name', 100),
        ref: bounded(workflow.ref, 'workflow ref', 200),
        event: bounded(workflow.event, 'workflow event', 40),
      },
      revision, checked_at: checkedAt, max_age_hours: maxAge, databases, problems,
    };
    if (JSON.stringify(value.databases).length > MAX_ATTESTATION_BYTES) {
      throw new AttestationError('too_large', 'the report is too large');
    }
    return { ok: true, value };
  } catch (error) {
    if (error instanceof AttestationError) return { ok: false, reason: error.reason, message: error.message };
    return { ok: false, reason: 'invalid_payload', message: 'the report could not be read' };
  }
}

export interface AttestationRecord {
  id: string;
  recorded: boolean;
  duplicate: boolean;
  ok: boolean;
  partial: boolean;
  checked_at: string;
  workflow_run_id: string;
}

export interface AttestationStoreResult {
  status: 'recorded' | 'duplicate' | 'replayed';
  record: AttestationRecord | null;
  newest_checked_at: string | null;
}

// The verdict is derived here, never taken from the report: a database is only
// fresh when its own capture timestamp is inside the window AND the isolated
// restore of that capture passed.
export function deriveVerdict(value: AttestationInput, now = new Date()): { ok: boolean; partial: boolean; reportJson: string } {
  const window = value.max_age_hours * 3_600_000;
  const ok = value.databases.every(entry => {
    if (entry.status !== 'fresh' || entry.verified === false) return false;
    const captured = Date.parse(entry.captured_at ?? '');
    if (!Number.isFinite(captured)) return false;
    const elapsed = now.getTime() - captured;
    return elapsed >= 0 && elapsed <= window;
  }) && value.problems.length === 0;
  return { ok, partial: !ok, reportJson: JSON.stringify(value.databases) };
}

export async function recordWorkflowAttestation(
  db: D1Database, value: AttestationInput, now = new Date(),
): Promise<AttestationStoreResult> {
  const newest = await db.prepare('SELECT MAX(checked_at) AS newest FROM bs_backup_attestations')
    .first<{ newest: string | null }>();
  const newestCheckedAt = newest?.newest ?? null;
  if (newestCheckedAt && Date.parse(value.checked_at) < Date.parse(newestCheckedAt)) {
    // A delayed or replayed delivery must not move the attestation backwards.
    return { status: 'replayed', record: null, newest_checked_at: newestCheckedAt };
  }
  const { ok, partial, reportJson } = deriveVerdict(value, now);
  const recordedAt = now.toISOString();
  const id = `gh-run-${value.workflow.run_id}`;
  const result = await db.prepare(
    `INSERT INTO bs_backup_attestations
       (id, workflow_run_id, workflow_name, workflow_ref, workflow_event, git_revision,
        checked_at, recorded_at, max_age_hours, ok, is_partial, report_json, problems_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (workflow_run_id) DO NOTHING`)
    .bind(
      id, value.workflow.run_id, value.workflow.name, value.workflow.ref, value.workflow.event, value.revision,
      value.checked_at, recordedAt, value.max_age_hours, ok ? 1 : 0, partial ? 1 : 0, reportJson, JSON.stringify(value.problems),
    ).run();
  const inserted = Number(result.meta.changes ?? 0) > 0;
  return {
    status: inserted ? 'recorded' : 'duplicate',
    record: {
      id, recorded: inserted, duplicate: !inserted, ok, partial,
      checked_at: value.checked_at, workflow_run_id: value.workflow.run_id,
    },
    newest_checked_at: newestCheckedAt,
  };
}
