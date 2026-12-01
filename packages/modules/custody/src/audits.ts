// Owner: Stage 4 track B (surprise locker audits). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { AuditDetail, AuditRow, RecordedCustodyEvent, ScheduleAuditsResult } from './types';

/**
 * System (the audit watch): one audit per branch per period from custody.audit — sample per locker (auditSampleSize,
 * selectSample with a random seed; seed_hash = auditSeedHash(seed) committed now, the seed revealed at completion), a random
 * start window inside the MD's window, due after completeWithinHours. Unset setting → none + custody.settingsMissing.
 * Idempotent per (branch, period).
 */
export async function scheduleAudits(_db: DbOrTx, _now?: Date): Promise<ScheduleAuditsResult> {
  return notImplemented4('b', 'scheduleAudits');
}

/** custody.audit.run — the Locker person starts it in its window, on their own device; the lot list is revealed. */
export async function startAudit(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<AuditDetail> {
  return notImplemented4('b', 'startAudit');
}

/** custody.audit.run — AUDIT_WEIGH through the kernel (no move); a mismatch freezes the lot (AUDIT_MISMATCH). */
export async function weighAuditLot(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<RecordedCustodyEvent> {
  return notImplemented4('b', 'weighAuditLot');
}

/** custody.audit.run — a sampled lot not found: AUDIT_MISSING freeze and an MD item at once. */
export async function markAuditLotMissing(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ freezeId: string }> {
  return notImplemented4('b', 'markAuditLotMissing');
}

/** custody.audit.countersign — a second person (custody.audit.secondPersonRoles), on their own device, not the auditor. */
export async function countersignAudit(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('b', 'countersignAudit');
}

/** Completes the audit: the seed revealed (the DB checks its hash), report items, custody.auditReport. */
export async function completeAudit(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<AuditDetail> {
  return notImplemented4('b', 'completeAudit');
}

/** custody.audit.schedule — the MD cancels with a reason (the seed is revealed). */
export async function cancelAudit(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('b', 'cancelAudit');
}

/** custody.audit.view / custody.audit.run — the audit; items hidden from all but the MD until started. */
export async function getAudit(_db: DbOrTx, _actor: Actor, _auditId: string): Promise<AuditDetail> {
  return notImplemented4('b', 'getAudit');
}

/** custody.audit.view — the audits of the branches the actor sees, newest first. */
export async function listAudits(_db: DbOrTx, _actor: Actor): Promise<AuditRow[]> {
  return notImplemented4('b', 'listAudits');
}
