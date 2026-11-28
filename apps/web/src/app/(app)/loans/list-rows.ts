import 'server-only';
// Owner: 3a track F. The loans list as the browser receives it (paise as strings).
import type { DbOrTx } from '@mmgc/db';
import type { LoanStatus, LoanType } from '@mmgc/domain';
import { LOAN_PAGE_SIZE, listLoans, type LoanListQuery } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';

export interface LoanListItem {
  id: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  concernCode: string;
  type: LoanType;
  status: LoanStatus;
  principalPaise: string;
  loanDate: string | null;
  source: 'NATIVE' | 'IMPORT';
}

export interface LoanPageData {
  rows: LoanListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const LOAN_STATUS_FILTERS = ['OPEN', 'REVIEW', 'CLOSED'] as const;
export type LoanStatusFilter = (typeof LOAN_STATUS_FILTERS)[number];
export const isLoanStatusFilter = (v: unknown): v is LoanStatusFilter => typeof v === 'string' && (LOAN_STATUS_FILTERS as readonly string[]).includes(v);

/** `?sort=subHead.asc` → a sort listLoans accepts (anything else → newest loan date first). */
export function parseLoanSort(id: string | undefined, desc: boolean): LoanListQuery['sort'] {
  return id === 'loanDate' || id === 'subHead' ? { id, desc } : undefined;
}

/** `text` (the search box) comes from a POST body only. */
export async function loadLoanPage(
  db: DbOrTx, actor: Actor, opts: { text?: string; page?: number; sort?: LoanListQuery['sort']; status?: LoanStatusFilter },
): Promise<LoanPageData> {
  const r = await listLoans(db, actor, { q: opts.text, page: opts.page, pageSize: LOAN_PAGE_SIZE, sort: opts.sort, status: opts.status });
  return {
    total: r.total, page: r.page, pageSize: r.pageSize,
    rows: r.rows.map((l) => ({
      id: l.id, subHead: l.subHead, customerCid: l.customerCid, customerName: l.customerName, concernCode: l.concernCode, type: l.type,
      status: l.status, principalPaise: l.principalPaise.toString(), loanDate: l.loanDate, source: l.source,
    })),
  };
}
