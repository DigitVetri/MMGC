'use server';
import { z } from 'zod';
import type { Role } from '@mmgc/domain';
import { ValidationError, can, listStaff } from '@mmgc/platform';
import { getTranslations } from 'next-intl/server';
import type { ActionState } from '@/lib/action-state';
import { GLOBAL_SEARCH_MAX } from '@/lib/global-search';
import { runAction } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { loadCustomerPage } from '../customers/list-rows';
import { searchGoldLots, type GlobalSearchLot } from './gold-lot-results';
import { searchTakeoverResults, type GlobalSearchTakeover } from './takeover-results';

export interface GlobalSearchCustomer {
  id: string;
  cid: string;
  fullName: string;
  nickname: string | null;
  branchName: string;
  /** Partly masked (98XXXX3210), as in the customers list. */
  phoneMasked: string | null;
}
export interface GlobalSearchResult {
  customers: GlobalSearchCustomer[];
  /** All customer matches (the list shows the first page; the rest are in the customers screen's own search). */
  customersTotal: number;
  staff: { id: string; name: string; mobile: string; roles: Role[] }[];
  /** Stage 4 slot: gold lots (track A). */
  lots?: GlobalSearchLot[];
  /** Stage 5 slot: takeovers (track A renders them). */
  takeovers?: GlobalSearchTakeover[];
}

const GLOBAL_SEARCH_LIMIT = 20;
const schema = z.object({ q: z.string().trim().min(2).max(GLOBAL_SEARCH_MAX) });

/**
 * Global search (customers by name / CID / S.No / mobile, staff by name / mobile digits), each group only for staff
 * who may see it. A server action, so the text travels in the POST body — never in a URL or an access log.
 * Read-only: no idempotency key.
 */
export async function globalSearchAction(input: { q: string }): Promise<ActionState<GlobalSearchResult>> {
  return runAction(async () => {
    const user = await requireUser({ forAction: true });
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new ValidationError((await getTranslations('search'))('typeMore'));
    const { q } = parsed.data;
    const db = getDb();
    const [customers, staff, lots] = await Promise.all([
      can(user.actor, 'customers.view') ? loadCustomerPage(db, user.actor, { text: q, page: 1 }) : Promise.resolve(null),
      can(user.roles, 'search.staff') ? listStaff(db, { q, includeInactive: true }) : Promise.resolve([]),
      searchGoldLots(db, user.actor, q),
    ]);
    const takeovers = await searchTakeoverResults(db, user.actor, q);
    return {
      data: {
        customers: (customers?.rows ?? []).slice(0, GLOBAL_SEARCH_LIMIT).map((c) => ({
          id: c.id, cid: c.cid, fullName: c.fullName, nickname: c.nickname, branchName: c.branchName, phoneMasked: c.phoneMasked,
        })),
        customersTotal: customers?.total ?? 0,
        staff: staff.slice(0, GLOBAL_SEARCH_LIMIT).map((s) => ({ id: s.id, name: s.name, mobile: s.mobile, roles: s.roles })),
        lots: lots.slice(0, GLOBAL_SEARCH_LIMIT),
        takeovers: takeovers.slice(0, GLOBAL_SEARCH_LIMIT),
      },
    };
  });
}
