'use server';
// Owner: Stage 4 track B (Q14). Register an imported loan's gold; a second person confirms on their own phone. Keyed (I6).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { confirmOpeningLot, registerOpeningLot } from '@mmgc/custody';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

const whole = (v: string) => (/^\d{1,4}$/.test(v) ? Number(v) : NaN);

export async function registerOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.opening.register', idempotency: { form: fd, action: 'custody.opening.register' } }, async (u, db) => {
    const purity = strs(fd, 'purityPpt');
    const gross = strs(fd, 'grossGrams');
    const net = strs(fd, 'netGrams');
    const count = strs(fd, 'jewelCount');
    const desc = strs(fd, 'description');
    const lines = purity.map((p, i) => ({
      purityPpt: whole(p), grossGrams: gross[i] ?? '', netGrams: net[i] ?? '', jewelCount: whole(count[i] ?? ''), description: desc[i] ?? '',
    }));
    await registerOpeningLot(db, u.actor, { loanId: str(fd, 'loanId'), lines, photoKeys: strs(fd, 'photoKeys') });
    revalidatePath('/custody/opening');
    return { message: (await getTranslations('lockers'))('opening.registered') };
  });
}

export async function decideOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.opening.confirm', idempotency: { form: fd, action: 'custody.opening.decide' } }, async (u, db) => {
    const decision = str(fd, 'decision') === 'REJECT' ? 'REJECT' : 'CONFIRM';
    const r = await confirmOpeningLot(db, u.actor, {
      openingId: str(fd, 'openingId'), decision, note: str(fd, 'note') || null, locationId: str(fd, 'locationId') || null,
    });
    revalidatePath('/custody/opening');
    const t = await getTranslations('lockers');
    return { message: r.status === 'CONFIRMED' ? t('opening.confirmed', { lotNo: r.lotNo ?? '' }) : t('opening.rejected') };
  });
}
