// Backup evidence: one read model over the two ways a verified backup result can
// reach this Worker.
//
// The Worker never receives backup-bucket credentials (see AGENTS.md and
// docs/BACKUP-RESTORE.md): the bucket stays unreachable from the Worker on
// purpose. Evidence therefore arrives as a *record*:
//
//   * `bs_backup_attestations` — written by the `production backups` GitHub
//     Actions workflow through an authenticated, narrowly scoped route
//     (`POST /api/backup/attestation`, src/backup/api.ts). This is the automatic
//     path and the one the Console normally reads.
//   * `bs_backup_checks` — written by an administrator pasting the output of
//     `node scripts/backup/backup-status.mjs --json`. This stays as the
//     documented recovery path when the workflow cannot report (for example a
//     missing token or a GitHub outage). Its semantics are deliberately weaker
//     and are labelled as such: an administrator recorded timestamps, not a
//     machine-verified restore/upload chain.
//
// Both are read here so the Console reports one answer, and the newest record
// wins. Three properties are enforced rather than trusted:
//
//   * "fresh" is recomputed from each database's own capture timestamp, so a
//     stored record expires on its own;
//   * workflow evidence is only "verified" when the report proved the whole
//     chain for that exact artifact — isolated restore, R2 upload, and stored
//     object — with `verified === true` plus integrity metadata. A missing or
//     merely plausible flag is not enough;
//   * a *durable* fresh artifact is reported separately from a *verified latest
//     attempt*, so "last night's run failed" and "the backups are stale" are
//     never the same statement.
//
// The single-entry rule lives in `evaluateEntry` below, which the write path
// (src/backup/attestation.ts) also uses. That is what keeps the stored verdict
// and the recomputed verdict identical.

export const BACKUP_DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'] as const;
/** The one canonical freshness window. A report may not widen it. */
export const BACKUP_FRESHNESS_HOURS = 30;
/** A report older than this is not accepted as evidence, even if it claims `ok`. */
export const BACKUP_EVIDENCE_MAX_AGE_HOURS = 168;
export type BackupDatabaseName = typeof BACKUP_DATABASES[number];
export type BackupDatabaseStatus = 'fresh' | 'stale' | 'missing';
/** What the latest workflow attempt managed to prove for one database. */
export type AttemptOutcome = 'verified' | 'failed' | 'not_run';
export type AttemptSummary = 'complete' | 'degraded' | 'failed';

export interface BackupDatabaseEvidence {
  database: string;
  /** State of the durable artifact in the backup bucket, recomputed from captured_at. */
  status: BackupDatabaseStatus;
  captured_at: string | null;
  age_hours: number | null;
  bytes: number | null;
  rows: number | null;
  sha256: string | null;
  /**
   * True only when the reporting run proved restore + upload + stored object for
   * this exact artifact. False when it tried and failed, null when unknown or
   * when the evidence is an administrator record.
   */
  verified: boolean | null;
  /** Whether a stored object exists for this database according to the bucketed read. */
  stored: boolean | null;
  /** The latest attempt's own outcome for this database. */
  attempt: AttemptOutcome | null;
  note: string | null;
}

export interface BackupEvidence {
  /** True when any evidence record exists at all. */
  recorded: boolean;
  /** How the evidence arrived. */
  evidence: 'workflow' | 'manual' | null;
  /** True for the legacy administrator-recorded path, whose semantics are weaker. */
  legacy: boolean;
  /** The workflow or tool that produced it. */
  source: string | null;
  checked_at: string | null;
  recorded_at: string | null;
  age_hours: number | null;
  /** The window this record was judged against; always the canonical one. */
  max_age_hours: number;
  /**
   * Every production database is fresh AND machine-verified (workflow), or fresh
   * as documented by an administrator (legacy). null when nothing is recorded.
   */
  ok: boolean | null;
  /**
   * Every production database has a fresh stored artifact, whether or not the
   * latest attempt could re-prove it. This is "are the backups current".
   */
  durable: boolean;
  /** True when the record covers the databases but at least one is not good. */
  partial: boolean;
  /** True when the evidence record itself is older than its freshness window. */
  stale: boolean;
  /** Databases whose latest attempt did not produce verified proof. */
  attempt_failed: string[];
  attempt_outcome: AttemptSummary | null;
  /** The workflow's own read-only bucket freshness check, when it reported one. */
  freshness_ok: boolean | null;
  databases: BackupDatabaseEvidence[];
  missing: string[];
  stale_databases: string[];
  problems: string[];
  workflow: { run_id: string; run_attempt: string; name: string; ref: string; event: string; revision: string } | null;
  /** The R2 file mirror is a separate workflow stage and is never implied here. */
  mirror: { reported: false; note: string };
  note: string;
}


function ageHours(from: string | null, now: Date): number | null {
  if (!from) return null;
  const parsed = Date.parse(from);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(((now.getTime() - parsed) / 3_600_000) * 100) / 100;
}

interface StoredEntry {
  database?: unknown;
  status?: unknown;
  captured_at?: unknown;
  bytes?: unknown;
  rows?: unknown;
  sha256?: unknown;
  verified?: unknown;
  stored?: unknown;
  attempt?: unknown;
  note?: unknown;
}

/** The facts one database entry asserts, normalized for evaluation. */
export interface EntryFacts {
  status: BackupDatabaseStatus;
  captured_at: string | null;
  bytes: number | null;
  rows: number | null;
  sha256: string | null;
  verified: boolean | null;
  stored: boolean | null;
}

export interface EntryEvaluation {
  /** The durable artifact exists and is inside the freshness window. */
  durable: boolean;
  /** The reporting run proved restore + upload + stored object for this artifact. */
  machineVerified: boolean;
  /** ok for this entry: machine-verified (workflow) or documented (legacy). */
  verified: boolean;
  reasons: string[];
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

// The single rule for one database entry. The write path (attestation.ts
// deriveVerdict) calls this too, so a stored verdict and the recomputed verdict
// cannot disagree.
//
// Workflow evidence is held to the full chain: a fresh timestamp is not enough,
// the report must also prove the artifact was restored in isolation, uploaded,
// and found in the bucket, and it must carry the integrity metadata (digest,
// size, row count) that makes "the same artifact" meaningful. `verified === true`
// is required — "not false" is not evidence.
//
// Legacy administrator evidence has no such chain, so its rule is the documented
// one: a capture timestamp inside the window. It is labelled `legacy` everywhere
// it is shown, and it can never make a workflow record look machine-verified.
export function evaluateEntry(
  facts: EntryFacts, now: Date, maxAgeHours: number, { requireWorkflowProof }: { requireWorkflowProof: boolean },
): EntryEvaluation {
  const reasons: string[] = [];
  const captured = Date.parse(facts.captured_at ?? '');
  const ageMs = Number.isFinite(captured) ? now.getTime() - captured : Number.NaN;
  const durable = facts.status === 'fresh' && facts.captured_at !== null
    && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeHours * 3_600_000;
  if (!durable) {
    reasons.push(facts.status === 'missing'
      ? 'no stored capture'
      : facts.captured_at === null ? 'no capture timestamp' : 'capture is outside the freshness window');
  }
  if (!requireWorkflowProof) {
    return { durable, machineVerified: false, verified: durable, reasons };
  }
  const missingEvidence: string[] = [];
  if (!SHA256_PATTERN.test(facts.sha256 ?? '')) missingEvidence.push('no artifact digest');
  if (facts.bytes === null || facts.bytes <= 0) missingEvidence.push('no artifact size');
  if (facts.rows === null || facts.rows < 0) missingEvidence.push('no row count');
  if (facts.stored !== true) missingEvidence.push('no stored object was confirmed');
  if (facts.verified !== true) missingEvidence.push('restore and upload were not proven for this artifact');
  reasons.push(...missingEvidence);
  const machineVerified = durable && missingEvidence.length === 0;
  return { durable, machineVerified, verified: machineVerified, reasons };
}

function parseEntries(json: string): StoredEntry[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(entry => entry && typeof entry === 'object') as StoredEntry[] : [];
  } catch {
    return [];
  }
}

function parseProblems(json: unknown): string[] {
  if (typeof json !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

function finite(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;
}

function attemptOf(value: unknown): AttemptOutcome | null {
  return value === 'verified' || value === 'failed' || value === 'not_run' ? value : null;
}

function normalizeEntry(
  entry: StoredEntry, now: Date, maxAgeHours: number, { requireWorkflowProof }: { requireWorkflowProof: boolean },
): BackupDatabaseEvidence {
  const database = text(entry.database, 64) ?? 'unknown';
  const capturedAt = text(entry.captured_at, 40);
  const declared: BackupDatabaseStatus = entry.status === 'fresh' || entry.status === 'stale' || entry.status === 'missing' ? entry.status : 'missing';
  const facts: EntryFacts = {
    status: declared,
    captured_at: capturedAt,
    bytes: finite(entry.bytes),
    rows: finite(entry.rows),
    sha256: text(entry.sha256, 64),
    verified: typeof entry.verified === 'boolean' ? entry.verified : null,
    stored: typeof entry.stored === 'boolean' ? entry.stored : null,
  };
  const evaluation = evaluateEntry(facts, now, maxAgeHours, { requireWorkflowProof });
  // The status describes the durable artifact only. An explicit `stale` or
  // `missing` from the report is honoured, and a `fresh` claim is recomputed so
  // it expires on its own.
  const status: BackupDatabaseStatus = declared === 'fresh' && evaluation.durable
    ? 'fresh'
    : declared === 'missing' ? 'missing' : 'stale';
  return {
    database, status, captured_at: capturedAt, age_hours: ageHours(capturedAt, now),
    bytes: facts.bytes, rows: facts.rows, sha256: facts.sha256,
    verified: facts.verified, stored: facts.stored, attempt: attemptOf(entry.attempt),
    note: text(entry.note, 300),
  };
}


const EMPTY_NOTE = 'No backup verification has been recorded. The production backups workflow records it automatically; an administrator can also record node scripts/backup/backup-status.mjs --json in Settings.';
const MIRROR_NOTE = 'R2 file mirroring is a separate workflow job with its own run status; this D1 attestation never implies file-bucket health.';

/** The honest answer when no evidence can be read at all. */
export function emptyBackupEvidence(): BackupEvidence {
  return {
    recorded: false, evidence: null, legacy: false, source: null, checked_at: null, recorded_at: null,
    age_hours: null, max_age_hours: BACKUP_FRESHNESS_HOURS, ok: null, durable: false, partial: false, stale: true,
    attempt_failed: [], attempt_outcome: null, freshness_ok: null,
    databases: BACKUP_DATABASES.map(database => ({
      database, status: 'missing' as const, captured_at: null, age_hours: null,
      bytes: null, rows: null, sha256: null, verified: null, stored: null, attempt: null, note: 'no evidence recorded',
    })),
    missing: [...BACKUP_DATABASES], stale_databases: [], problems: [], workflow: null,
    mirror: { reported: false, note: MIRROR_NOTE }, note: EMPTY_NOTE,
  };
}

interface ManualRow { id: string; checked_at: string; recorded_at: string | null; source: string; max_age_hours: number; report_json: string }
interface WorkflowRow {
  id: string; checked_at: string; recorded_at: string; max_age_hours: number; is_partial: number;
  durable: number; attempt_outcome: string; freshness_ok: number;
  report_json: string; problems_json: string;
  workflow_run_id: string; workflow_run_attempt: number; workflow_name: string; workflow_ref: string;
  workflow_event: string; git_revision: string;
}


function assemble(input: {
  evidence: 'workflow' | 'manual';
  source: string;
  checked_at: string;
  recorded_at: string | null;
  max_age_hours: number;
  entries: StoredEntry[];
  problems: string[];
  freshness_ok: boolean | null;
  stored_attempt_outcome: AttemptSummary | null;
  workflow: BackupEvidence['workflow'];
}, now: Date): BackupEvidence {
  const legacy = input.evidence === 'manual';
  const requireWorkflowProof = !legacy;
  // The canonical window is the policy, not a number the report chooses. A stored
  // record that carries a wider window is still judged against the canonical one.
  const maxAgeHours = BACKUP_FRESHNESS_HOURS;
  const declaredWindow = Number(input.max_age_hours);
  const databases = input.entries.slice(0, 12).map(entry => normalizeEntry(entry, now, maxAgeHours, { requireWorkflowProof }));
  const reported = new Set(databases.map(entry => entry.database));
  // A database the report does not mention is 'missing', not 'fine'.
  for (const database of BACKUP_DATABASES) {
    if (reported.has(database)) continue;
    databases.push({
      database, status: 'missing', captured_at: null, age_hours: null,
      bytes: null, rows: null, sha256: null, verified: null, stored: null, attempt: null,
      note: 'not covered by this report',
    });
  }
  const covered = BACKUP_DATABASES.every(database => databases.some(entry => entry.database === database));
  const missing = databases.filter(entry => entry.status === 'missing').map(entry => entry.database);
  const staleDatabases = databases.filter(entry => entry.status === 'stale').map(entry => entry.database);
  const durable = covered && databases.length > 0 && databases.every(entry => entry.status === 'fresh');
  // `ok` must agree with the write path (src/backup/attestation.ts deriveVerdict).
  // Both call evaluateEntry with the same facts and the same canonical window, so
  // the stored verdict and this recomputed one cannot diverge.
  const ok = durable
    && databases.every(entry => evaluateEntry({
      status: entry.status, captured_at: entry.captured_at, bytes: entry.bytes, rows: entry.rows,
      sha256: entry.sha256, verified: entry.verified, stored: entry.stored,
    }, now, maxAgeHours, { requireWorkflowProof }).verified)
    && input.problems.length === 0;
  const age = ageHours(input.checked_at, now);
  const stale = !Number.isFinite(Date.parse(input.checked_at)) || (age !== null && age > maxAgeHours);
  const attemptFailed = databases.filter(entry => entry.attempt === 'failed').map(entry => entry.database);
  const attemptOutcome: AttemptSummary | null = attemptFailed.length === 0 && databases.length > 0
    && databases.every(entry => entry.attempt === 'verified')
    ? 'complete'
    : databases.some(entry => entry.attempt === 'verified') ? 'degraded'
      : attemptFailed.length ? 'failed' : input.stored_attempt_outcome;
  const reasons = [
    missing.length ? `no capture for ${missing.join(', ')}` : '',
    staleDatabases.length ? `stale capture for ${staleDatabases.join(', ')}` : '',
    input.problems.length ? `${input.problems.length} reported problem(s)` : '',
    declaredWindow !== maxAgeHours ? `the report claimed a ${declaredWindow}h window` : '',
  ].filter(Boolean);
  const detail = input.problems.length ? `: ${input.problems.slice(0, 3).join('; ')}` : '.';
  const verifiedCount = databases.filter(entry => entry.verified === true).length;
  return {
    recorded: true, evidence: input.evidence, legacy, source: input.source, checked_at: input.checked_at,
    recorded_at: input.recorded_at, age_hours: age, max_age_hours: maxAgeHours,
    ok, durable, partial: !ok, stale, attempt_failed: attemptFailed, attempt_outcome: attemptOutcome,
    freshness_ok: input.freshness_ok, databases, missing, stale_databases: staleDatabases,
    problems: input.problems, workflow: input.workflow,
    mirror: { reported: false, note: MIRROR_NOTE },
    note: ok
      ? legacy
        // The legacy path records freshness an administrator read from the bucket.
        // It must never borrow the workflow's restore/upload language.
        ? `All ${databases.length} databases have a recorded capture inside ${maxAgeHours}h. This is an administrator-recorded freshness statement, not a machine-verified restore and upload chain.`
        : `All ${databases.length} databases have a stored capture inside ${maxAgeHours}h, restored in isolation, uploaded, and confirmed in the backup bucket.`
      // A failed latest attempt is not a stale backup: if the stored copies are
      // current, say that first and keep the failed verification separate.
      : durable
        ? `The stored backups are current, but this verification did not pass: ${
          attemptFailed.length ? `${attemptFailed.join(', ')} was not proven by the latest attempt` : `${verifiedCount} of ${databases.length} databases proved`
        }${detail}`
        : `Not verified: ${reasons.join('; ') || 'at least one database is not fresh and verified'}.`,
  };
}


// Reads the newest evidence record from the workflow table, falling back to the
// administrator-recorded table. Both reads fail soft: a database whose migration
// has not been applied yet must report "no evidence", never an error page.
export async function readBackupEvidence(db: D1Database, now = new Date()): Promise<BackupEvidence> {
  let workflowRow: WorkflowRow | null = null;
  let manualRow: ManualRow | null = null;
  try {
    workflowRow = await db.prepare(
      `SELECT id, checked_at, recorded_at, max_age_hours, is_partial, durable, attempt_outcome, freshness_ok,
              report_json, problems_json,
              workflow_run_id, workflow_run_attempt, workflow_name, workflow_ref, workflow_event, git_revision
       FROM bs_backup_attestations ORDER BY checked_at DESC, workflow_run_attempt DESC LIMIT 1`).first<WorkflowRow>();
  } catch {
    workflowRow = null;
  }
  try {
    manualRow = await db.prepare(
      'SELECT id, checked_at, recorded_at, source, max_age_hours, report_json FROM bs_backup_checks ORDER BY checked_at DESC LIMIT 1')
      .first<ManualRow>();
  } catch {
    manualRow = null;
  }
  if (!workflowRow && !manualRow) return emptyBackupEvidence();
  const workflowAt = workflowRow ? Date.parse(workflowRow.checked_at) : Number.NEGATIVE_INFINITY;
  const manualAt = manualRow ? Date.parse(manualRow.checked_at) : Number.NEGATIVE_INFINITY;
  const useWorkflow = !!workflowRow && (!manualRow || (Number.isFinite(workflowAt) && workflowAt >= manualAt));
  if (useWorkflow && workflowRow) {
    const storedOutcome = workflowRow.attempt_outcome === 'complete' || workflowRow.attempt_outcome === 'degraded' || workflowRow.attempt_outcome === 'failed'
      ? workflowRow.attempt_outcome : null;
    return assemble({
      evidence: 'workflow', source: workflowRow.workflow_name, checked_at: workflowRow.checked_at,
      recorded_at: workflowRow.recorded_at, max_age_hours: Number(workflowRow.max_age_hours),
      entries: parseEntries(workflowRow.report_json), problems: parseProblems(workflowRow.problems_json),
      freshness_ok: Number(workflowRow.freshness_ok) === 1,
      stored_attempt_outcome: storedOutcome,
      workflow: {
        run_id: workflowRow.workflow_run_id, run_attempt: String(workflowRow.workflow_run_attempt ?? 1),
        name: workflowRow.workflow_name,
        ref: workflowRow.workflow_ref, event: workflowRow.workflow_event, revision: workflowRow.git_revision,
      },
    }, now);
  }
  return assemble({
    evidence: 'manual', source: manualRow!.source, checked_at: manualRow!.checked_at,
    recorded_at: manualRow!.recorded_at, max_age_hours: Number(manualRow!.max_age_hours),
    entries: parseEntries(manualRow!.report_json), problems: [], freshness_ok: null, stored_attempt_outcome: null,
    workflow: null,
  }, now);

}
