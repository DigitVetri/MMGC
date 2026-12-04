// Stage 6 · A: live gold value jobs (IST cron; cadences are operational, the times are risk.operations — DV 6.009, 6.011,
// 6.021, 6.022). Every body is idempotent: a revaluation row is written once per (loan, rate set, day, trigger).
import { getAiProvider } from '@mmgc/ai';
import { drainGatewayEvents, expirePaymentLinks } from '@mmgc/lending';
import type PgBoss from 'pg-boss';
import type { Db } from '@mmgc/db';
import { buildMorningListIfDue, buildRemindersIfDue, carryReminders, runMarginCallWatch, runPromisesWatch, runRecoveryWatch, runBandChangesDigest, scanRiskSignals, buildMorningBrief, runWhatsappSend, syncMetaTemplates, getWhatsappSender, runBandTaskRepeat, runNightlyRevaluationIfDue, runRateMissingCheck, runRevaluation } from '@mmgc/collection';

export interface RiskJob {
  name: string;
  cron: string;
  queue: Omit<PgBoss.Queue, 'name'>;
  run: (db: Db) => Promise<unknown>;
}

export const RISK_JOBS: readonly RiskJob[] = [
  // An approved gold rate revalues every live gold loan (the outbox decideGoldRate / an MD's rate writes).
  { name: 'risk-revaluation', cron: '*/5 * * * *', queue: { retryLimit: 1, retryDelay: 60, expireInSeconds: 1500 }, run: (db) => runRevaluation(db) },
  // Nightly, once, after risk.operations.nightlyRevaluationAt.
  { name: 'risk-nightly-revaluation', cron: '*/30 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runNightlyRevaluationIfDue(db) },
  // No rate approved by risk.operations.rateMissingAlertAt → the MDs (once a day).
  { name: 'risk-rate-missing', cron: '*/15 * * * *', queue: { retryLimit: 0, expireInSeconds: 600 }, run: (db) => runRateMissingCheck(db) },
  // An open band task with no action repeats every risk.operations.bandTaskRepeatDays.
  { name: 'risk-band-task-repeat', cron: '0 9 * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runBandTaskRepeat(db) },
  // The morning list of band changes to the MDs and OH.
  { name: 'risk-band-changes', cron: '0 8 * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runBandChangesDigest(db) },
  // B: the collectors' morning list, once a day, ready by collection.list.readyBy (DV 6.092).
  { name: 'collection-list-build', cron: '*/15 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => buildMorningListIfDue(db) },
  // C: settle promises — kept when paid in full, broken N hours after the promised time (DV 6.122–6.126).
  { name: 'promises-watch', cron: '*/10 * * * *', queue: { retryLimit: 0, expireInSeconds: 900 }, run: (db) => runPromisesWatch(db) },
  // D: queue today's reminders after reminders.schedule.buildAt (one per customer per day); carry the unsent at 23:55.
  { name: 'reminders-build', cron: '*/15 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => buildRemindersIfDue(db) },
  { name: 'reminders-carry', cron: '55 23 * * *', queue: { retryLimit: 2, retryDelay: 60, expireInSeconds: 600 }, run: (db) => carryReminders(db) },
  // E1: margin calls — closed loans, the day-before reminder, a second notice or LAPSED past the deadline.
  { name: 'margin-call-watch', cron: '7 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runMarginCallWatch(db) },
  // E2: a recovery case whose loan closed (the customer redeemed the gold) closes as REDEEMED.
  { name: 'recovery-watch', cron: '17 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runRecoveryWatch(db) },
  // Stage 10 · B: risk signals, nightly (does nothing until the MD turns ai.riskSignals on).
  { name: 'risk-signals', cron: '40 2 * * *', queue: { retryLimit: 1, retryDelay: 600, expireInSeconds: 3600 }, run: (db) => scanRiskSignals(db) },
  // Stage 10 · F: the morning brief at 07:00 (once a day; plain figures when AI is off).
  { name: 'morning-brief', cron: '0 7 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => buildMorningBrief(db, getAiProvider(db)) },
  // Stage 11 · A: open payment links past their time expire; webhook events left unprocessed are retried.
  { name: 'payment-links-expire', cron: '15 * * * *', queue: { retryLimit: 2, retryDelay: 120, expireInSeconds: 600 }, run: (db) => expirePaymentLinks(db) },
  { name: 'gateway-webhook-drain', cron: '*/5 * * * *', queue: { retryLimit: 1, retryDelay: 60, expireInSeconds: 240 }, run: (db) => drainGatewayEvents(db) },
  // Stage 11 · C: WhatsApp sending every 5 minutes (hours, limits and consent inside); Meta template statuses hourly.
  { name: 'whatsapp-send', cron: '*/5 * * * *', queue: { retryLimit: 1, retryDelay: 60, expireInSeconds: 240 }, run: (db) => runWhatsappSend(db, getWhatsappSender()) },
  { name: 'whatsapp-template-sync', cron: '20 * * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 600 }, run: (db) => syncMetaTemplates(db, getWhatsappSender()) },
];
