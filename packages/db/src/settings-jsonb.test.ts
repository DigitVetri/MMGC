// H (3b integration): a setting value round-trips exactly — a string of digits stays a string (paise), true / null /
// numbers / objects keep their JSON type (drizzle's jsonb re-parsed strings on read).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, settings } from './index';
import { createTestDb, type TestDb } from './testing/index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t?.drop(); });

describe('settings.value round trip', () => {
  it.each([['99'], ['true'], ['null'], ['mmgc.test@okbank'], [99], [true], [{ a: '1', b: [1, '2'] }], [['x', 1]]])('%j', async (value) => {
    const key = `test.roundTrip.${Math.random().toString(36).slice(2)}`;
    await t.db.insert(settings).values({ key, version: 1, value });
    const [row] = await t.db.select().from(settings).where(and(eq(settings.key, key), eq(settings.version, 1)));
    expect(row!.value).toStrictEqual(value);
  });
});
