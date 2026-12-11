// Storage for the workflow-recorded backup attestation.
//
// This module is the only place that writes `bs_backup_attestations`. It treats
// the incoming report as untrusted input:
//
//   * every field is validated and bounded, and an unknown extra field is
//     rejected rather than ignored;
//   * the verdict is derived with the same rule the reader uses
//     (`evaluateEntry` in ./evidence), so a stored verdict and a recomputed
//     verdict cannot disagree;
//   * workflow evidence must prove the whole chain — isolated restore, R2 upload,
//     stored object — with `verified === true` and integrity metadata (digest,
//     size, row count). "not false" is not evidence;
//   * `(workflow_run_id, workflow_run_attempt)` is the idempotency key, so a
//     duplicated delivery of one attempt records once and returns the *stored*
//     verdict, while a legitimate re-run of the same workflow (a higher
//     `run_attempt`) may replace its own earlier, corrected evidence;
//   * ordering and replay protection are one atomic statement: a report that is
//     older than the newest stored evidence, or from an older attempt of the same
//     run, is refused rather than written and re-read.

import { BACKUP_DATABASES, BACKUP_EVIDENCE_MAX_AGE_HOURS, BACKUP_FRESHNESS_HOURS, evaluateEntry, type AttemptOutcome, type AttemptSummary, type BackupDatabaseStatus } from './evidence';

export const MAX_ATTESTATION_BYTES = 20_000;
/** How far ahead of this Worker's clock a report timestamp may be. */
export const ATTESTATION_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const RUN_ID_PATTERN = /^\d{1,20}$/;
const RUN_ATTEMPT_PATTERN = /^\d{1,6}$/;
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
  stored: boolean | null;
  attempt: AttemptOutcome | null;
  note: string | null;
}

export interface AttestationInput {
  workflow: { run_id: string; run_attempt: string; name: string; ref: string; event: string };
  revision: string;
  checked_at: string;
  max_age_hours: number;
  databases: AttestationDatabase[];
  problems: string[];
  freshness_ok: boolean | null;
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
  | 'insufficient_evidence'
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
    if (!['database', 'status', 'captured_at', 'bytes', 'rows', 'sha256', 'verified', 'stored', 'attempt', 'note'].includes(key)) {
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
  let sha256: string | null = null;
  if (entry.sha256 !== undefined && entry.sha256 !== null) {
    if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      throw new AttestationError('invalid_payload', 'sha256 must be 64 lowercase hex characters');
    }
    sha256 = entry.sha256;
  }
  for (const field of ['verified', 'stored'] as const) {
    if (entry[field] !== undefined && entry[field] !== null && typeof entry[field] !== 'boolean') {
      throw new AttestationError('invalid_payload', `${field} must be a boolean`);
    }
  }
  const attempt = entry.attempt === undefined || entry.attempt === null
    ? null
    : entry.attempt === 'verified' || entry.attempt === 'failed' || entry.attempt === 'not_run'
      ? entry.attempt
      : (() => { throw new AttestationError('invalid_payload', 'attempt must be verified, failed, or not_run'); })();
  const bytes = optionalNumber(entry.bytes, 1_000_000_000);
  const rows = optionalNumber(entry.rows, 1_000_000_000);
  // Integrity metadata is mandatory exactly when the entry claims a fresh,
  // machine-verified artifact: without a digest, a size and a row count,
  // "the same artifact" has no meaning and the entry cannot be verified.
  if (entry.status === 'fresh') {
    const missing: string[] = [];
    if (capturedAt === null) missing.push('captured_at');
    if (sha256 === null) missing.push('sha256');
    if (bytes === null || bytes <= 0) missing.push('bytes');
    if (rows === null) missing.push('rows');
    if (missing.length) {
      throw new AttestationError('insufficient_evidence', `a fresh entry for ${database} is missing ${missing.join(', ')}`);
    }
    // `verified` must be stated, but it may be false: a run that failed to
    // re-prove a database whose stored backup is still fresh reports exactly that
    // (fresh + stored + verified: false), and the verdict keeps `ok` false while
    // `durable` stays true. It is never inferred.
    if (typeof entry.verified !== 'boolean') {
      throw new AttestationError('insufficient_evidence', `a fresh entry for ${database} must state verified`);
    }
    if (entry.stored !== true) {
      throw new AttestationError('insufficient_evidence', `a fresh entry for ${database} must be stored: true`);
    }
  }
  return {
    database,
    status: entry.status,
    captured_at: capturedAt,
    bytes,
    rows,
    sha256,
    verified: typeof entry.verified === 'boolean' ? entry.verified : null,
    stored: typeof entry.stored === 'boolean' ? entry.stored : null,
    attempt,
    note: entry.note === undefined || entry.note === null ? null : bounded(entry.note, 'note', 300),
  };
}



export function validateAttestation(body: unknown, now = new Date()): AttestationValidation {
  try {
    const payload = record(body);
    if (!payload) throw new AttestationError('invalid_payload', 'the report must be a JSON object');
    for (const key of Object.keys(payload)) {
      if (!['workflow', 'revision', 'checked_at', 'max_age_hours', 'databases', 'problems', 'freshness_ok'].includes(key)) {
        throw new AttestationError('unsupported_field', `unsupported field: ${key.slice(0, 40)}`);
      }
    }
    const workflow = record(payload.workflow);
    if (!workflow) throw new AttestationError('invalid_workflow', 'workflow must be an object');
    for (const key of Object.keys(workflow)) {
      if (!['run_id', 'run_attempt', 'name', 'ref', 'event', 'repository'].includes(key)) {
        throw new AttestationError('unsupported_field', `unsupported workflow field: ${key.slice(0, 40)}`);
      }
    }
    const runId = typeof workflow.run_id === 'string' ? workflow.run_id : String(workflow.run_id ?? '');
    if (!RUN_ID_PATTERN.test(runId)) throw new AttestationError('invalid_workflow', 'workflow.run_id must be a numeric run id');
    // GitHub keeps one run id across re-runs and increments the attempt, so the
    // pair is the real identity of a delivery.
    const runAttempt = workflow.run_attempt === undefined || workflow.run_attempt === null
      ? '1'
      : typeof workflow.run_attempt === 'string' ? workflow.run_attempt : String(workflow.run_attempt);
    if (!RUN_ATTEMPT_PATTERN.test(runAttempt) || Number(runAttempt) < 1) {
      throw new AttestationError('invalid_workflow', 'workflow.run_attempt must be a positive integer');
    }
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
    // The freshness window is policy, not a report parameter: accepting a wider
    // one would let a report define its own definition of "fresh".
    const maxAge = Number(payload.max_age_hours);
    if (maxAge !== BACKUP_FRESHNESS_HOURS) {
      throw new AttestationError('invalid_max_age_hours', `max_age_hours must be the canonical ${BACKUP_FRESHNESS_HOURS}`);
    }
    if (payload.freshness_ok !== undefined && payload.freshness_ok !== null && typeof payload.freshness_ok !== 'boolean') {
      throw new AttestationError('invalid_payload', 'freshness_ok must be a boolean');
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
        run_attempt: runAttempt,
        name: bounded(workflow.name, 'workflow name', 100),
        ref: bounded(workflow.ref, 'workflow ref', 200),
        event: bounded(workflow.event, 'workflow event', 40),
      },
      revision, checked_at: checkedAt, max_age_hours: maxAge, databases, problems,
      freshness_ok: typeof payload.freshness_ok === 'boolean' ? payload.freshness_ok : null,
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
  durable: boolean;
  attempt_outcome: AttemptSummary;
  checked_at: string;
  workflow_run_id: string;
  workflow_run_attempt: number;
}

export interface AttestationStoreResult {
  status: 'recorded' | 'duplicate' | 'replayed';
  record: AttestationRecord | null;
  newest_checked_at: string | null;
}

export interface Verdict {
  ok: boolean;
  partial: boolean;
  durable: boolean;
  attempt_outcome: AttemptSummary;
  reportJson: string;
}

// The verdict is derived here, never taken from the report. It calls the same
// `evaluateEntry` rule the reader uses, with the same canonical window, so the
// stored `ok` and the value the Console recomputes are the same answer by
// construction rather than by coincidence.
export function deriveVerdict(value: AttestationInput, now = new Date()): Verdict {
  const window = BACKUP_FRESHNESS_HOURS;
  const evaluations = value.databases.map(entry => evaluateEntry({
    status: entry.status, captured_at: entry.captured_at, bytes: entry.bytes, rows: entry.rows,
    sha256: entry.sha256, verified: entry.verified, stored: entry.stored,
  }, now, window, { requireWorkflowProof: true }));
  const durable = evaluations.length > 0 && evaluations.every(evaluation => evaluation.durable);
  const ok = durable && evaluations.every(evaluation => evaluation.verified) && value.problems.length === 0;
  const verifiedCount = evaluations.filter(evaluation => evaluation.verified).length;
  const failed = value.databases.filter(entry => entry.attempt === 'failed').length;
  const attemptOutcome: AttemptSummary = failed === 0 && verifiedCount === value.databases.length
    ? 'complete'
    : verifiedCount > 0 ? 'degraded' : 'failed';
  return { ok, partial: !ok, durable, attempt_outcome: attemptOutcome, reportJson: JSON.stringify(value.databases) };
}

// Ordering and idempotency are one statement, so two concurrent deliveries cannot
// both pass a "is anything newer?" read. ISO 8601 UTC strings at a fixed precision
// compare lexicographically, which is why `checked_at` can be compared in SQL, and
// the UNIQUE (workflow_run_id, workflow_run_attempt) constraint is the final guard
// behind the NOT EXISTS clause.
const INSERT_SQL = `INSERT INTO bs_backup_attestations
   (id, workflow_run_id, workflow_run_attempt, workflow_name, workflow_ref, workflow_event, git_revision,
    checked_at, recorded_at, max_age_hours, ok, is_partial, durable, attempt_outcome, freshness_ok,
    report_json, problems_json)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
  WHERE NOT EXISTS (
    SELECT 1 FROM bs_backup_attestations
     WHERE checked_at > ?
        OR (workflow_run_id = ? AND workflow_run_attempt > ?)
  )
 ON CONFLICT (workflow_run_id, workflow_run_attempt) DO NOTHING`;


export async function recordWorkflowAttestation(
  db: D1Database, value: AttestationInput, now = new Date(),
): Promise<AttestationStoreResult> {
  const verdict = deriveVerdict(value, now);
  const recordedAt = now.toISOString();
  const attempt = Number(value.workflow.run_attempt);
  const id = `gh-run-${value.workflow.run_id}-${attempt}`;
  const result = await db.prepare(INSERT_SQL).bind(
    id, value.workflow.run_id, attempt, value.workflow.name, value.workflow.ref, value.workflow.event, value.revision,
    value.checked_at, recordedAt, value.max_age_hours, verdict.ok ? 1 : 0, verdict.partial ? 1 : 0,
    verdict.durable ? 1 : 0, verdict.attempt_outcome, value.freshness_ok === true ? 1 : 0,
    verdict.reportJson, JSON.stringify(value.problems),
    // ordering guard: nothing newer may already be stored
    value.checked_at, value.workflow.run_id, attempt,
  ).run();
  if (Number(result.meta.changes ?? 0) > 0) {
    return {
      status: 'recorded',
      record: {
        id, recorded: true, duplicate: false, ok: verdict.ok, partial: verdict.partial, durable: verdict.durable,
        attempt_outcome: verdict.attempt_outcome, checked_at: value.checked_at,
        workflow_run_id: value.workflow.run_id, workflow_run_attempt: attempt,
      },
      newest_checked_at: null,
    };
  }
  // Nothing was written: either this exact attempt is already stored (a duplicate
  // delivery, answered with the verdict that is actually stored) or newer evidence
  // exists (a delayed or out-of-order report, refused).
  const stored = await db.prepare(
    `SELECT id, checked_at, ok, is_partial, durable, attempt_outcome, workflow_run_id, workflow_run_attempt
     FROM bs_backup_attestations WHERE workflow_run_id = ? AND workflow_run_attempt = ?`)
    .bind(value.workflow.run_id, attempt)
    .first<{ id: string; checked_at: string; ok: number; is_partial: number; durable: number; attempt_outcome: string; workflow_run_id: string; workflow_run_attempt: number }>();
  if (stored) {
    const storedOutcome: AttemptSummary = stored.attempt_outcome === 'complete' || stored.attempt_outcome === 'degraded'
      ? stored.attempt_outcome : 'failed';
    return {
      status: 'duplicate',
      record: {
        id: stored.id, recorded: false, duplicate: true, ok: Number(stored.ok) === 1,
        partial: Number(stored.is_partial) === 1, durable: Number(stored.durable) === 1,
        attempt_outcome: storedOutcome, checked_at: stored.checked_at,
        workflow_run_id: stored.workflow_run_id, workflow_run_attempt: stored.workflow_run_attempt,
      },
      newest_checked_at: stored.checked_at,
    };
  }
  const newest = await db.prepare('SELECT MAX(checked_at) AS newest FROM bs_backup_attestations')
    .first<{ newest: string | null }>();
  return { status: 'replayed', record: null, newest_checked_at: newest?.newest ?? null };
}

