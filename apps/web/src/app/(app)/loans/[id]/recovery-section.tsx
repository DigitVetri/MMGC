// Stage 6 · E2 (loan page): the loan's live recovery case, or — for the role the recovery rules name — opening one.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { liveRecoveryCaseOf, recoveryRules } from '@mmgc/collection';
import type { LoanPageData } from '@mmgc/lending';
import { can, type Actor } from '@mmgc/platform';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { OpenRecoveryForm } from '../../collection/recovery/forms';

export async function RecoverySection({ actor, page }: { actor: Actor; page: LoanPageData }) {
  const loan = page.loan;
  if (loan.type !== 'GOLD' || !can(actor, 'recovery.view', { branchId: loan.branchId })) return null;
  const db = getDb();
  const t = await getTranslations('recovery');
  const live = await liveRecoveryCaseOf(db, loan.id);
  if (live) {
    return (
      <section aria-label={t('title')} className="rounded-xl border border-line bg-surface p-4">
        <Link href={`/collection/recovery/${live.id}`} className="inline-flex min-h-11 items-center font-semibold text-accent underline underline-offset-2">
          {t('open.live', { ref: live.ref, status: t(`status.${live.status}`) })}
        </Link>
      </section>
    );
  }
  if (loan.status === 'CLOSED' || !can(actor, 'recovery.open', { branchId: loan.branchId })) return null;
  const rules = await recoveryRules(db);
  if (rules.opening && !actor.roles.includes(rules.opening.by)) return null;
  return (
    <section aria-label={t('open.title')} className="rounded-xl border border-line bg-surface p-4">
      <details>
        <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t('open.title')}</summary>
        <div className="space-y-3 pt-2">
          {rules.missing.length > 0 ? <Alert tone="warn">{t('open.rulesMissing', { names: rules.missing.join(', ') })}</Alert> : (
            <>
              <p className="text-sm text-muted">{t('open.help', { by: rules.opening!.by, scope: rules.opening!.scope })}</p>
              <OpenRecoveryForm loanId={loan.id} />
            </>
          )}
        </div>
      </details>
    </section>
  );
}
