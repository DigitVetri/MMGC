import PgBoss from 'pg-boss';
import { createDb } from '@mmgc/db';
import { dbRoleProblem, errorSummary, s3FromEnv } from '@mmgc/platform';
import { runAuditVerify } from './jobs/audit-verify';
import { cleanupAuth } from './jobs/cleanup';
import { runComplaintOverdue } from './jobs/complaint-overdue';
import { beat } from './jobs/heartbeat';
import { runBackup } from './jobs/backup';
import { runAndRecordBackup } from './jobs/backup-record';
import { runDocumentExpiryJob } from './jobs/document-expiry';
import { runImportRowPurgeJob } from './jobs/import-row-purge';
import { fetchInboundMedia, getWhatsappSender } from '@mmgc/collection';
import { s3BackupStore } from './s3-store';
import { WORKFLOW_ESCALATE_CRON, WORKFLOW_ESCALATE_JOB, runWorkflowEscalation } from './jobs/workflow-escalate';
import { LOAN_DOCUMENTS_CRON, LOAN_DOCUMENTS_JOB, runLoanDocumentsJob } from './jobs/loan-documents';
import { LEDGER_OPENING_BALANCES_CRON, LEDGER_OPENING_BALANCES_JOB, runLedgerOpeningBalancesJob } from './jobs/ledger-opening-balances';
import { CUSTODY_JOBS } from './jobs/custody-jobs';
import { TAKEOVER_JOBS } from './jobs/takeover-jobs';
import { RISK_JOBS } from './jobs/risk-jobs';
import { FUNDING_JOBS } from './jobs/funding-jobs';
import { STAGE3B_JOBS } from './jobs/stage3b-jobs';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const { db, pool } = createDb(url, { max: 5 });
const boss = new PgBoss({ connectionString: url, schema: 'pgboss' });
// D2: like the web app, logs carry only the error summary (name, code, stack frames), never the message.
boss.on('error', (e) => console.error('[worker] pg-boss error', errorSummary(e)));

const TZ = { tz: 'Asia/Kolkata' };

const jobs: { name: string; cron: string; queue: Omit<PgBoss.Queue, 'name'>; run: () => Promise<unknown> }[] = [
  { name: 'heartbeat', cron: '* * * * *', queue: { retryLimit: 0, expireInSeconds: 120 }, run: () => beat(db) },
  { name: 'auth-cleanup', cron: '30 2 * * *', queue: { retryLimit: 1, retryDelay: 60, expireInSeconds: 900 }, run: () => cleanupAuth(db) },
  // D10: the audit page shows this result instead of walking the chain on every view.
  { name: 'audit-verify', cron: '30 3 * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 3600 }, run: () => runAuditVerify(db) },
  // T3: My-actions alerts 30 days before a document expires (once per document).
  { name: 'document-expiry', cron: '15 6 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 900 }, run: () => runDocumentExpiryJob(db) },
  // T4: overdue complaints -> My actions (owner + OH), every morning IST.
  { name: 'complaint-overdue', cron: '15 7 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 900 }, run: () => runComplaintOverdue(db) },
  // Minor 9 + m7: imports' row copies and sealed files (personal data) are deleted after the MD's retention period.
  // Stage 11 · D: photos / PDFs / voice notes customers sent on WhatsApp, fetched to storage (never in the webhook request).
  { name: 'whatsapp-media', cron: '*/2 * * * *', queue: { retryLimit: 1, retryDelay: 60, expireInSeconds: 110 }, run: () => fetchInboundMedia(db, s3FromEnv(), getWhatsappSender()) },
  { name: 'import-row-purge', cron: '45 3 * * *', queue: { retryLimit: 1, retryDelay: 600, expireInSeconds: 3600 }, run: () => runImportRowPurgeJob(db, s3FromEnv()) },
  {
    name: 'nightly-backup',
    cron: '0 1 * * *',
    // One retry after 10 minutes; a hung dump is expired after 3 h (BACKUP_TIMEOUT_MINUTES, default 60, aborts it first).
    queue: { retryLimit: 1, retryDelay: 600, expireInSeconds: 10800 },
    run: async () => runAndRecordBackup(db, async () => runBackup({ databaseUrl: url, store: await s3BackupStore() })),
  },
  // Stage 3a: SLA escalation of overdue approval steps (idempotent per level, so a skipped minute is caught up next run).
  { name: WORKFLOW_ESCALATE_JOB, cron: WORKFLOW_ESCALATE_CRON, queue: { retryLimit: 0, expireInSeconds: 120 }, run: () => runWorkflowEscalation(db) },
  // Stage 3a D-7: booked loans' PDFs from their outbox rows (retries with backoff; Accounts are told after repeated failures).
  { name: LOAN_DOCUMENTS_JOB, cron: LOAN_DOCUMENTS_CRON, queue: { retryLimit: 0, expireInSeconds: 600 }, run: () => runLoanDocumentsJob(db) },
  // Stage 3a I-3: a queued "Post opening balances" run, ~50 s per tick, one short transaction per loan (progress on the ledger page).
  {
    name: LEDGER_OPENING_BALANCES_JOB, cron: LEDGER_OPENING_BALANCES_CRON, queue: { retryLimit: 0, expireInSeconds: 300 },
    run: () => runLedgerOpeningBalancesJob(db),
  },
  // Stage 4: custody-handover-watch, custody-transit-watch, custody-audit-watch, insurance-check (jobs/custody-jobs.ts).
  ...CUSTODY_JOBS.map((j) => ({ name: j.name, cron: j.cron, queue: j.queue, run: () => j.run(db) })),
  // Stage 3b: documents-generate, policies-daily-report, emi-overdue, renewals-due, interest-month-end (jobs/stage3b-jobs.ts).
  // interest-month-end fires on days 28–31; its body runs only on the month's last day (IST).
  ...STAGE3B_JOBS.map((j) => ({ name: j.name, cron: j.cron, queue: j.queue, run: () => j.run(db) })),
  // Stage 5: takeover-money-at-risk-watch (B), takeover-funding-watch (D) — jobs/takeover-jobs.ts.
  ...TAKEOVER_JOBS.map((j) => ({ name: j.name, cron: j.cron, queue: j.queue, run: () => j.run(db) })),
  // Stage 6: live gold value — revaluation, nightly, rate missing, band repeats, band changes (jobs/risk-jobs.ts).
  ...RISK_JOBS.map((j) => ({ name: j.name, cron: j.cron, queue: j.queue, run: () => j.run(db) })),
  // Stage 7: the IPM member review reminder (A) and the daily pledge interest (B) — jobs/funding-jobs.ts.
  ...FUNDING_JOBS.map((j) => ({ name: j.name, cron: j.cron, queue: j.queue, run: () => j.run(db) })),
];

// D10: in production the worker must not run as a superuser or the table owner (it could switch off the guards).
if (process.env.NODE_ENV === 'production') {
  const problem = await dbRoleProblem(db);
  if (problem) {
    console.error(`[worker] REFUSING TO START: ${problem}`);
    process.exit(1);
  }
}

await boss.start();
for (const j of jobs) {
  await boss.createQueue(j.name, { name: j.name, ...j.queue });
  // createQueue is a no-op for an existing queue, so also apply the settings to queues created by earlier versions.
  await boss.updateQueue(j.name, { name: j.name, ...j.queue });
  await boss.schedule(j.name, j.cron, {}, TZ);
  await boss.work(j.name, async () => {
    const started = Date.now();
    try {
      const result = await j.run();
      console.log(`[worker] ${j.name} done in ${Date.now() - started} ms`, result ?? '');
    } catch (e) {
      console.error(`[worker] ${j.name} FAILED after ${Date.now() - started} ms:`, errorSummary(e));
      throw e;
    }
  });
}
await beat(db);
console.log('[worker] started:', jobs.map((j) => `${j.name} (${j.cron})`).join(', '));

async function shutdown(signal: string) {
  console.log(`[worker] ${signal} received, stopping…`);
  await boss.stop({ graceful: true, timeout: 30_000 });
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
