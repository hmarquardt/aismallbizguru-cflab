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
//     missing token or a GitHub outage).
//
// Both are read here so the Console reports one answer, and the newest record
// wins. "Fresh" is recomputed from each database's own capture timestamp; a
// claimed `ok: true` is never trusted on its own, and a report that does not
// cover every production database can never be fresh.

export const BACKUP_DATABASES = ['cflab', 'cflab-analytics', 'cflab-bitcoin-signals'] as const;
export const BACKUP_FRESHNESS_HOURS = 30;
/** A report older than this is not accepted as evidence, even if it claims `ok`. */
export const BACKUP_EVIDENCE_MAX_AGE_HOURS = 168;
export type BackupDatabaseName = typeof BACKUP_DATABASES[number];
export type BackupDatabaseStatus = 'fresh' | 'stale' | 'missing';

export interface BackupDatabaseEvidence {
  database: string;
  status: BackupDatabaseStatus;
  captured_at: string | null;
  age_hours: number | null;
  bytes: number | null;
  rows: number | null;
  sha256: string | null;
  /** The isolated-restore outcome reported by the backup workflow, when known. */
  verified: boolean | null;
  note: string | null;
}

export interface BackupEvidence {
  /** True when any evidence record exists at all. */
  recorded: boolean;
  /** How the evidence arrived. */
  evidence: 'workflow' | 'manual' | null;
  /** The workflow or tool that produced it. */
  source: string | null;
  checked_at: string | null;
  recorded_at: string | null;
  age_hours: number | null;
  max_age_hours: number;
  /** Recomputed: every production database is fresh AND verified. null when nothing is recorded. */
  ok: boolean | null;
  /** True when the record covers the databases but at least one is not good. */
  partial: boolean;
  /** True when the evidence record itself is older than its freshness window. */
  stale: boolean;
  databases: BackupDatabaseEvidence[];
  missing: string[];
  stale_databases: string[];
  problems: string[];
  workflow: { run_id: string; name: string; ref: string; event: string; revision: string } | null;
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
  note?: unknown;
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

function normalizeEntry(entry: StoredEntry, now: Date, maxAgeHours: number): BackupDatabaseEvidence {
  const database = text(entry.database, 64) ?? 'unknown';
  const capturedAt = text(entry.captured_at, 40);
  const age = ageHours(capturedAt, now);
  const declared = entry.status === 'fresh' || entry.status === 'stale' || entry.status === 'missing' ? entry.status : 'missing';
  const verified = typeof entry.verified === 'boolean' ? entry.verified : null;
  // Freshness is recomputed, never inherited: a report can say "fresh" about a
  // capture that has since aged out, and a failed restore can never be fresh.
  const withinWindow = age !== null && age >= 0 && age <= maxAgeHours;
  const status: BackupDatabaseStatus = declared !== 'fresh' || !withinWindow || verified === false
    ? (declared === 'missing' ? 'missing' : 'stale')
    : 'fresh';
  return {
    database, status, captured_at: capturedAt, age_hours: age,
    bytes: finite(entry.bytes), rows: finite(entry.rows), sha256: text(entry.sha256, 64),
    verified, note: text(entry.note, 300),
  };
}

const EMPTY_NOTE = 'No backup verification has been recorded. The production backups workflow records it automatically; an administrator can also record node scripts/backup/backup-status.mjs --json in Settings.';

/** The honest answer when no evidence can be read at all. */
export function emptyBackupEvidence(): BackupEvidence {
  return {
    recorded: false, evidence: null, source: null, checked_at: null, recorded_at: null,
    age_hours: null, max_age_hours: BACKUP_FRESHNESS_HOURS, ok: null, partial: false, stale: true,
    databases: BACKUP_DATABASES.map(database => ({
      database, status: 'missing' as const, captured_at: null, age_hours: null,
      bytes: null, rows: null, sha256: null, verified: null, note: 'no evidence recorded',
    })),
    missing: [...BACKUP_DATABASES], stale_databases: [], problems: [], workflow: null, note: EMPTY_NOTE,
  };
}

interface ManualRow { id: string; checked_at: string; recorded_at: string | null; source: string; max_age_hours: number; report_json: string }
interface WorkflowRow {
  id: string; checked_at: string; recorded_at: string; max_age_hours: number; is_partial: number;
  report_json: string; problems_json: string;
  workflow_run_id: string; workflow_name: string; workflow_ref: string; workflow_event: string; git_revision: string;
}

function assemble(input: {
  evidence: 'workflow' | 'manual';
  source: string;
  checked_at: string;
  recorded_at: string | null;
  max_age_hours: number;
  entries: StoredEntry[];
  problems: string[];
  workflow: BackupEvidence['workflow'];
}, now: Date): BackupEvidence {
  const maxAgeHours = Number.isFinite(input.max_age_hours) && input.max_age_hours > 0 ? input.max_age_hours : BACKUP_FRESHNESS_HOURS;
  const databases = input.entries.slice(0, 12).map(entry => normalizeEntry(entry, now, maxAgeHours));
  const reported = new Set(databases.map(entry => entry.database));
  // A database the report does not mention is 'missing', not 'fine'.
  for (const database of BACKUP_DATABASES) {
    if (reported.has(database)) continue;
    databases.push({
      database, status: 'missing', captured_at: null, age_hours: null,
      bytes: null, rows: null, sha256: null, verified: null, note: 'not covered by this report',
    });
  }
  const covered = BACKUP_DATABASES.every(database => databases.some(entry => entry.database === database));
  const missing = databases.filter(entry => entry.status === 'missing').map(entry => entry.database);
  const staleDatabases = databases.filter(entry => entry.status === 'stale').map(entry => entry.database);
  // `ok` must agree with the write path (src/backup/attestation.ts deriveVerdict):
  // a run that reported any problem is not a clean verification, even if every
  // database it did report looks fresh.
  const ok = covered && databases.length > 0 && input.problems.length === 0
    && databases.every(entry => entry.status === 'fresh');
  const age = ageHours(input.checked_at, now);
  const stale = !Number.isFinite(Date.parse(input.checked_at)) || (age !== null && age > maxAgeHours);
  const reasons = [
    missing.length ? `no capture for ${missing.join(', ')}` : '',
    staleDatabases.length ? `stale capture for ${staleDatabases.join(', ')}` : '',
    input.problems.length ? `${input.problems.length} reported problem(s)` : '',
  ].filter(Boolean);
  return {
    recorded: true, evidence: input.evidence, source: input.source, checked_at: input.checked_at,
    recorded_at: input.recorded_at, age_hours: age, max_age_hours: maxAgeHours,
    ok, partial: !ok, stale, databases, missing, stale_databases: staleDatabases,
    problems: input.problems, workflow: input.workflow,
    note: ok
      ? `All ${databases.length} databases have a capture inside ${maxAgeHours}h with a passing isolated restore.`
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
      `SELECT id, checked_at, recorded_at, max_age_hours, is_partial, report_json, problems_json,
              workflow_run_id, workflow_name, workflow_ref, workflow_event, git_revision
       FROM bs_backup_attestations ORDER BY checked_at DESC LIMIT 1`).first<WorkflowRow>();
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
    return assemble({
      evidence: 'workflow', source: workflowRow.workflow_name, checked_at: workflowRow.checked_at,
      recorded_at: workflowRow.recorded_at, max_age_hours: Number(workflowRow.max_age_hours),
      entries: parseEntries(workflowRow.report_json), problems: parseProblems(workflowRow.problems_json),
      workflow: {
        run_id: workflowRow.workflow_run_id, name: workflowRow.workflow_name,
        ref: workflowRow.workflow_ref, event: workflowRow.workflow_event, revision: workflowRow.git_revision,
      },
    }, now);
  }
  return assemble({
    evidence: 'manual', source: manualRow!.source, checked_at: manualRow!.checked_at,
    recorded_at: manualRow!.recorded_at, max_age_hours: Number(manualRow!.max_age_hours),
    entries: parseEntries(manualRow!.report_json), problems: [], workflow: null,
  }, now);
}
