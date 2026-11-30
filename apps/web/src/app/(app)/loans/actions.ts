'use server';
// Owner: 3a track F. Loans search: a server action, so the search text (a name, CID or loan number) travels in the POST
// body and never appears in a URL or access log. Read-only: no idempotency key.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';
import { generateLoanDocuments } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { LOAN_STATUS_FILTERS, loadLoanPage, parseLoanSort, type LoanListPage } from './list-rows';

const searchSchema = z.object({
  text: z.string().max(100),
  page: z.number().int().min(1).max(100_000),
  sort: z.object({ id: z.string().max(20), desc: z.boolean() }).nullable(),
  status: z.enum(LOAN_STATUS_FILTERS).nullable(),
});

export async function searchLoansAction(input: z.input<typeof searchSchema>): Promise<ActionState<LoanListPage>> {
  return runAction(async () => {
    const user = await requireUser({ permission: 'loans.view', forAction: true });
    const q = searchSchema.parse(input);
    const data = await loadLoanPage(getDb(), user.actor, {
      text: q.text, page: q.page, sort: q.sort ? parseLoanSort(q.sort.id, q.sort.desc) : undefined, status: q.status ?? undefined,
    });
    return { data };
  });
}

/**
 * D-7: "Generate documents again" on the loan page (loans.book — the payout checker's people). Unkeyed on purpose:
 * generateLoanDocuments is idempotent per loan and kind, and its PDF and storage work must never run inside a keyed
 * action's transaction (I6). It also marks the loan's outbox row done and closes Accounts' failure item.
 */
export async function generateDocumentsAgainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'loans.book', idempotency: false }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    await generateLoanDocuments(db, u.actor, loanId);
    revalidatePath(`/loans/${loanId}`);
    return { message: (await getTranslations('goldLoan'))('loan.documentsGenerated') };
  });
}
