// Stage 4 contracts: the four custody worker jobs (plan §3.8), IST cron. Cadences are operational, not MMGC rules; the
// thresholds they apply are MD settings (custody.handoverAlert, custody.transitAlert, custody.audit, insurance.check) —
// unset → no escalation and a custody.settingsMissing item. Bodies are the tracks' (A, C, B, D) service functions.
import type PgBoss from 'pg-boss';
import type { Db } from '@mmgc/db';
import { runAuditWatch, runHandoverWatch, runInsuranceCheck, runTransitWatch } from '@mmgc/custody';

export interface CustodyJob {
  name: string;
  cron: string;
  queue: Omit<PgBoss.Queue, 'name'>;
  run: (db: Db) => Promise<unknown>;
}

export const CUSTODY_JOBS: readonly CustodyJob[] = [
  // A: unreceived hand-overs (receiver, then OH) and gold left at the counter (idempotent per level).
  { name: 'custody-handover-watch', cron: '*/5 * * * *', queue: { retryLimit: 0, expireInSeconds: 240 }, run: (db) => runHandoverWatch(db) },
  // C: gold on the road too long (OH, then MDs).
  { name: 'custody-transit-watch', cron: '*/5 * * * *', queue: { retryLimit: 0, expireInSeconds: 240 }, run: (db) => runTransitWatch(db) },
  // B: creates the period's surprise audits, then due / overdue alerts.
  { name: 'custody-audit-watch', cron: '20 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runAuditWatch(db) },
  // D: the daily insurance check (alerts only, PDF §9.4).
  { name: 'insurance-check', cron: '0 6 * * *', queue: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 }, run: (db) => runInsuranceCheck(db) },
];
