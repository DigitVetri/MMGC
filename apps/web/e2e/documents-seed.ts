// Owner: T3. Test customers for the documents journeys, written straight into the E2E database
// (customer registration is another track's screen; these specs must not depend on it).
import pg from 'pg';
import { E2E_DATABASE_URL } from './env';

export interface SeedCustomer {
  cid: string;
  branch: 'HO' | 'B2';
  fullName: string;
  dob?: string;
  whatsapp?: string | null;
  language?: 'ta' | 'en';
  /** Adds one PAN document row (no stored file) uploaded by this staff mobile. */
  withDocumentBy?: string;
}

/** Creates the customer once (idempotent by CID) and returns its id. */
export async function seedCustomer(c: SeedCustomer): Promise<string> {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const existing = await client.query<{ id: string }>('SELECT id FROM customers WHERE cid = $1', [c.cid]);
    if (existing.rows[0]) return existing.rows[0].id;
    const { rows: [branch] } = await client.query<{ id: string }>('SELECT id FROM branches WHERE code = $1', [c.branch]);
    const name = c.fullName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const { rows: [row] } = await client.query<{ id: string }>(
      `INSERT INTO customers (cid, branch_id, full_name, name_normalised, dob, preferred_language)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (cid) DO UPDATE SET cid = EXCLUDED.cid RETURNING id`,
      [c.cid, branch!.id, c.fullName, name, c.dob ?? null, c.language ?? 'ta'],
    );
    const id = row!.id;
    if (c.whatsapp) {
      await client.query(
        `INSERT INTO customer_phones (customer_id, phone, phone_hash, is_primary, whatsapp) VALUES ($1, $2, $3, true, true)
         ON CONFLICT DO NOTHING`,
        [id, c.whatsapp, '0'.repeat(48) + c.whatsapp.slice(-10).padStart(16, '0')],
      );
    }
    if (c.withDocumentBy) {
      const { rows: [s] } = await client.query<{ id: string }>('SELECT id FROM staff WHERE mobile = $1', [c.withDocumentBy]);
      await client.query(
        `INSERT INTO documents (customer_id, type, category, s3_key, sha256, mime, size_bytes, uploaded_by, expiry_date)
         VALUES ($1, 'PAN', 'IDENTITY', $2, $3, 'image/jpeg', 4, $4, $5)`,
        [id, `vault/customers/${id}/seed-pan.jpg`, 'a'.repeat(64), s!.id, '2099-01-01'],
      );
    }
    return id;
  } finally {
    await client.end();
  }
}
