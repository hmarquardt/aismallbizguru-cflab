// Machine route for the verified backup result.
//
// The `production backups` GitHub Actions workflow already exports, restores,
// verifies, and uploads all three databases. This route lets it hand that result
// to the Worker so the Console can attest backup freshness automatically,
// WITHOUT giving the Worker (or the dashboard) any backup-bucket credential.
//
// Boundaries that must not be relaxed:
//   * The route is mounted at `/api/backup` and is authenticated by the Worker
//     Secret `CFLAB_BACKUP_ATTESTATION_TOKEN` with a constant-time comparison.
//     It fails closed (503) when the secret is unset or too short, like
//     `/api/tls/*` does for `TLS_PROBE_INGEST_TOKEN`.
//   * It accepts exactly one thing — a report about databases that were already
//     captured and restored by the workflow. There is no read, list, delete, or
//     bucket operation here, and no SQL, database id, table name, or bucket
//     name is accepted from the request.
//   * It writes only `bs_backup_attestations`. It never writes observation,
//     evidence, alert, or settings rows.
//   * Ingestion is idempotent per workflow run and refuses a report older than
//     the newest stored one, so a duplicated or replayed delivery cannot alter
//     the attested state.

import { Hono, type MiddlewareHandler } from 'hono';
import type { ContextEnv } from '../types';
import { ApiError } from '../http';
import { hashToken } from '../shared/crypto';
import { recordWorkflowAttestation, validateAttestation } from './attestation';

/** A short token is treated as unconfigured rather than as a weak credential. */
export const MIN_ATTESTATION_TOKEN_LENGTH = 32;
const MAX_BODY_BYTES = 32_000;

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([hashToken(a), hashToken(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i += 1) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

const requireAttestationToken: MiddlewareHandler<ContextEnv> = async (c, next) => {
  const configured = c.env.CFLAB_BACKUP_ATTESTATION_TOKEN;
  if (!configured || configured.trim().length < MIN_ATTESTATION_TOKEN_LENGTH) {
    throw new ApiError(503, 'attestation_unconfigured', 'Backup attestation reporting is not configured');
  }
  const match = /^Bearer\s+(\S+)$/i.exec((c.req.header('Authorization') ?? '').trim());
  if (!match?.[1]) throw new ApiError(401, 'unauthorized', 'Bearer token required');
  if (!await constantTimeEqual(match[1], configured.trim())) {
    throw new ApiError(401, 'unauthorized', 'Invalid attestation token');
  }
  await next();
};

async function readBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    throw new ApiError(413, 'payload_too_large', 'The report is too large');
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ApiError(413, 'payload_too_large', 'The report is too large');
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON');
  }
}

export const backupMachineRoutes = new Hono<ContextEnv>();
backupMachineRoutes.use('*', requireAttestationToken);

backupMachineRoutes.post('/attestation', async c => {
  const body = await readBody(c.req.raw);
  const now = new Date();
  const validated = validateAttestation(body, now);
  if (!validated.ok) {
    const status = validated.reason === 'too_large' ? 413 : validated.reason === 'stale_checked_at' ? 409 : 400;
    throw new ApiError(status, validated.reason, validated.message);
  }
  const stored = await recordWorkflowAttestation(c.env.BTC_SIGNALS, validated.value, now);
  if (stored.status === 'replayed') {
    // A delayed or out-of-order delivery never overwrites newer evidence.
    throw new ApiError(409, 'replayed_report',
      `The report is older than the recorded attestation (${stored.newest_checked_at ?? 'unknown'}); it was not recorded`);
  }
  const record = stored.record!;
  // A duplicate delivery answers with the verdict that is actually stored, not
  // with a recomputation, so a retry can never report a different result than an
  // earlier successful delivery of the same attempt.
  return c.json({
    recorded: record.recorded,
    duplicate: record.duplicate,
    status: stored.status,
    ok: record.ok,
    partial: record.partial,
    durable: record.durable,
    attempt_outcome: record.attempt_outcome,
    checked_at: record.checked_at,
    workflow_run_id: record.workflow_run_id,
    workflow_run_attempt: record.workflow_run_attempt,
  }, record.recorded ? 201 : 200);
});

