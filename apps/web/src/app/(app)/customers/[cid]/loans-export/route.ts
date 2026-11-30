// Owner: T4. F4 Excel download of a customer's grouped loans (loans.view, branch-scoped, audited).
import { randomBytes } from 'node:crypto';
import { getTranslations } from 'next-intl/server';
import { exportCustomerLoans, type LoansExportLabels } from '@mmgc/customers';
import { LOAN_STATUSES, LOAN_TYPES, type LoanStatus, type LoanType } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { parseCustomerKey } from '../_components/customer-key';
import { requireUser } from '@/server/session';

export async function GET(_req: Request, { params }: { params: Promise<{ cid: string }> }): Promise<Response> {
  const user = await requireUser({ permission: 'loans.view' });
  const key = parseCustomerKey((await params).cid);
  if (!key) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const t = await getTranslations('customer360.loans');
  const tl = await getTranslations('loanTypes');
  const ts = await getTranslations('customer360.loanStatus');
  const tc = await getTranslations('common');
  const labels: LoansExportLabels = {
    sheetName: t('exportSheet'),
    title: (c, name) => t('exportTitle', { cid: c, name }),
    generatedOn: (date) => t('exportGeneratedOn', { date }),
    columns: {
      number: tc('number'), sno: t('sno'), type: t('type'), concern: t('concern'), subHead: t('subHead'), status: t('status'), loanDate: t('loanDate'),
      roi: t('roi'), principal: t('principal'), pendingPrincipal: t('pendingPrincipal'), pendingInterest: t('pendingInterest'), totalDue: t('totalDue'),
      asOf: t('asOf'), monthsDue: t('monthsDue'), lastPaidDate: t('lastPaid'), lastPaidAmount: t('lastPaidAmount'), vehicle: t('vehicle'),
      followBy: t('followBy'), support: t('support'),
    },
    types: Object.fromEntries(LOAN_TYPES.map((x) => [x, tl(x)])) as Record<LoanType, string>,
    statuses: Object.fromEntries(LOAN_STATUSES.map((x) => [x, ts(x)])) as Record<LoanStatus, string>,
    subtotal: (type) => t('subtotal', { type }),
    grandTotal: t('grandTotal'),
    balanceUnreadable: t('unreadable'),
  };
  try {
    const { filename, bytes } = await exportCustomerLoans(getDb(), user.actor, key, labels);
    return new Response(bytes as BodyInit, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    // D2: never log the message or cause (query parameters carry personal data) — only the error name and a reference.
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[loans-export] unexpected error', { name: e instanceof Error ? e.name : typeof e, ref });
    return new Response(tc('unexpectedErrorRef', { ref }), { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
