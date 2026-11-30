import 'server-only';
import { customerLoanSummaries, listCustomers, maskPhonePartial, type CustomerListQuery } from '@mmgc/customers';
import type { Db } from '@mmgc/db';
import type { RiskFlag } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import { customerSearchQuery } from './search-input';

/** One customers-list row as the browser receives it: phones partly masked, paise as a string. */
export interface CustomerListItem {
  id: string;
  cid: string;
  legacySno: string | null;
  fullName: string;
  nickname: string | null;
  branchName: string;
  phoneMasked: string | null;
  riskFlags: RiskFlag[];
  loans: number;
  /** Readable loans only; `unreadableLoans` counts the ones left out (flagged, never a silent ₹0). */
  outstandingPaise: string;
  unreadableLoans: number;
}

export interface CustomerPageData {
  rows: CustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const CUSTOMERS_PAGE_SIZE = 50;

/** listCustomers + loan counts, mapped for the browser. `text` (search box) comes from a POST body only. */
export async function loadCustomerPage(
  db: Db, actor: Actor, opts: { text?: string; page?: number; sort?: CustomerListQuery['sort'] },
): Promise<CustomerPageData> {
  const r = await listCustomers(db, actor, {
    ...customerSearchQuery(opts.text ?? ''), page: opts.page, pageSize: CUSTOMERS_PAGE_SIZE, sort: opts.sort,
  });
  const loans = can(actor, 'loans.view') ? await customerLoanSummaries(db, actor, r.rows.map((c) => c.id)) : new Map();
  return {
    total: r.total,
    page: r.page,
    pageSize: r.pageSize,
    rows: r.rows.map((c) => {
      const s = loans.get(c.id);
      return {
        id: c.id, cid: c.cid, legacySno: c.legacySno, fullName: c.fullName, nickname: c.nickname, branchName: c.branchName,
        phoneMasked: c.primaryPhone ? maskPhonePartial(c.primaryPhone) : null, riskFlags: c.riskFlags,
        loans: s?.loans ?? 0, outstandingPaise: (s?.outstandingPaise ?? 0n).toString(), unreadableLoans: s?.unreadableLoans ?? 0,
      };
    }),
  };
}

/** `?sort=cid.desc` -> a sort the service accepts (anything else -> default newest first). */
export function parseCustomerSort(id: string | undefined, desc: boolean): CustomerListQuery['sort'] {
  return id === 'cid' || id === 'name' || id === 'createdAt' ? { id, desc } : undefined;
}
