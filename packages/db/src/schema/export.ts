// Stage 8 · G — each ledger account's Tally ledger name (entered by Accounts with the CA). Every change is in the audit
// trail; the export refuses while any account it needs is unmapped.
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { ledgerAccounts } from './ledger';
import { staff } from './org';

export const tallyLedgerMap = pgTable('tally_ledger_map', {
  accountId: uuid('account_id').primaryKey().references(() => ledgerAccounts.id),
  tallyLedger: text('tally_ledger').notNull(),
  tallyGroup: text('tally_group'),
  updatedBy: uuid('updated_by').notNull().references(() => staff.id),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});
