// Stage 9 · D. GET → the month's salary bank list (CSV for net banking): code, name, account, IFSC, amount. Accounts only;
// the service records every download. Cross-site requests are refused.
import { randomBytes } from 'node:crypto';
import { eq, payrollRuns } from '@mmgc/db';
import { salaryBankList } from '@mmgc/hrms';
import { DomainError, ForbiddenError, ValidationError, errorSummary } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';

export const dynamic = 'force-dynamic';
const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export async function GET(req: Request, ctx: { params: Promise<{ month: string }> }) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') return text('Forbidden', 403);
  const auth = await authenticateRoute('payroll.pay');
  if (!auth.ok) return text(auth.message, auth.status);
  const { month } = await ctx.params;
  try {
    const db = getDb();
    const [run] = await db.select({ id: payrollRuns.id }).from(payrollRuns).where(eq(payrollRuns.month, month));
    if (!run) return text('This payroll was not found.', 404);
    const list = await salaryBankList(db, auth.user.actor, run.id);
    const body = ['Code,Name,Account,IFSC,Amount', ...list.rows.map((r) => [r.code, r.name, r.account, r.ifsc, (Number(r.amountPaise) / 100).toFixed(2)].map(cell).join(','))].join('\r\n');
    return new Response(`${body}\r\n`, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="salaries-${month}.csv"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch (e) {
    if (e instanceof ForbiddenError) return text(e.message, 403);
    if (e instanceof ValidationError) return text(e.message, 400);
    if (e instanceof DomainError) return text(e.message, 409);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[salary-bank-list] unexpected error', { ref, error: errorSummary(e) });
    return text(`Something went wrong (ref ${ref}).`, 500);
  }
}
