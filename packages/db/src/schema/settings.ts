import { customType, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staff } from './org';

/**
 * H (3b integration): jsonb WITHOUT drizzle's second JSON.parse on read. node-postgres already parses jsonb; drizzle's
 * jsonb then JSON.parses any string again, so a setting saved as the string '99' (paise) came back as the number 99 and
 * the setting read as unreadable. Same SQL type (jsonb): no migration.
 */
const settingJsonb = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
  toDriver: (v) => JSON.stringify(v),
  fromDriver: (v) => v,
});

/** Append-only: every change is a new version. The highest version is current. */
export const settings = pgTable(
  'settings',
  {
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: settingJsonb('value').notNull(),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.key, t.version] })],
);
