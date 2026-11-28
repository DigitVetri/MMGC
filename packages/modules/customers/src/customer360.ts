// Owner: T4 (Customer 360). The header strip read by the 360 page and side panel (needs only customers.view).
import { asc, branches, customerPhones, customers, desc, eq, inArray, loans, referralPartners, staff, type DbOrTx } from '@mmgc/db';
import { maskAadhaar, type AadhaarQrStatus, type CustomerLanguage, type CustomerSource, type RiskFlag } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { getCustomerRef } from './access';
import type { PhoneRow } from './types';

export interface Customer360Header {
  id: string;
  cid: string;
  legacySno: string | null;
  fullName: string;
  nickname: string | null;
  branchId: string;
  branchName: string;
  /** XXXX XXXX 1234, or null when not known. */
  aadhaarMasked: string | null;
  aadhaarQrStatus: AadhaarQrStatus;
  preferredLanguage: CustomerLanguage;
  referralPartner: { id: string; name: string } | null;
  riskFlags: RiskFlag[];
  source: CustomerSource;
  /** Primary first. */
  phones: PhoneRow[];
  /** Distinct follow-by / support staff across the customer's loans (open loans first). */
  followBy: string[];
  support: string[];
  version: number;
}

const distinct = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];

/** By uuid or CID within the actor's branch scope (NotFoundError outside it). customers.view. */
export async function getCustomer360Header(db: DbOrTx, actor: Actor, idOrCid: string): Promise<Customer360Header> {
  const ref = await getCustomerRef(db, actor, idOrCid, 'customers.view');
  const [[c], phones, staffRows] = await Promise.all([
    db
      .select({
        id: customers.id, cid: customers.cid, legacySno: customers.legacySno, fullName: customers.fullName, nickname: customers.nickname,
        branchId: customers.branchId, branchName: branches.name, aadhaarLast4: customers.aadhaarLast4, aadhaarQrStatus: customers.aadhaarQrStatus,
        preferredLanguage: customers.preferredLanguage, riskFlags: customers.riskFlags, source: customers.source, version: customers.version,
        partnerId: referralPartners.id, partnerName: referralPartners.name,
      })
      .from(customers)
      .innerJoin(branches, eq(branches.id, customers.branchId))
      .leftJoin(referralPartners, eq(referralPartners.id, customers.referralPartnerId))
      .where(eq(customers.id, ref.id)),
    db
      .select({
        id: customerPhones.id, phone: customerPhones.phone, isPrimary: customerPhones.isPrimary, whatsapp: customerPhones.whatsapp,
        aadhaarMatch: customerPhones.aadhaarMatch, label: customerPhones.label,
      })
      .from(customerPhones)
      .where(eq(customerPhones.customerId, ref.id))
      .orderBy(desc(customerPhones.isPrimary), asc(customerPhones.createdAt)),
    db
      .select({ status: loans.status, followBy: loans.followByStaffId, support: loans.supportStaffId })
      .from(loans)
      .where(eq(loans.customerId, ref.id)),
  ]);
  const ids = distinct(staffRows.flatMap((r) => [r.followBy, r.support]));
  const names = new Map<string, string>();
  if (ids.length) {
    for (const s of await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, ids))) names.set(s.id, s.name);
  }
  const ordered = [...staffRows].sort((a, b) => Number(a.status === 'CLOSED') - Number(b.status === 'CLOSED'));
  const row = c!;
  return {
    id: row.id, cid: row.cid, legacySno: row.legacySno, fullName: row.fullName, nickname: row.nickname, branchId: row.branchId,
    branchName: row.branchName, aadhaarMasked: row.aadhaarLast4 ? maskAadhaar(row.aadhaarLast4) : null, aadhaarQrStatus: row.aadhaarQrStatus,
    preferredLanguage: row.preferredLanguage, referralPartner: row.partnerId ? { id: row.partnerId, name: row.partnerName! } : null,
    riskFlags: row.riskFlags as RiskFlag[], source: row.source, phones, version: row.version,
    followBy: distinct(ordered.map((r) => (r.followBy ? names.get(r.followBy) ?? null : null))),
    support: distinct(ordered.map((r) => (r.support ? names.get(r.support) ?? null : null))),
  };
}
