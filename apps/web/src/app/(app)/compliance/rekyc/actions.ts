'use server';
// Stage 8 · F: risk level, re-KYC, deceased borrowers.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { confirmCustomerDeath, recordRekyc, reportCustomerDeath, setCustomerRisk } from '@mmgc/kyc';
import { customers, eq } from '@mmgc/db';
import { NotFoundError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const P = '/compliance/rekyc';
const msg = async (k: string) => (await getTranslations('compliance.rekyc'))(k);

export async function setRiskAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'kyc.risk', idempotency: { form: fd, action: 'kyc.risk' } }, async (u, db) => {
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, str(fd, 'cid').trim().toUpperCase()));
    if (!c) throw new NotFoundError('No customer with this CID.');
    await setCustomerRisk(db, u.actor, { customerId: c.id, level: str(fd, 'level') as 'LOW', reason: str(fd, 'reason') });
    revalidatePath(P); return { message: await msg('riskSet') };
  });
}
export async function rekycAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'kyc.risk', idempotency: { form: fd, action: 'kyc.rekyc' } }, async (u, db) => {
    await recordRekyc(db, u.actor, { customerId: str(fd, 'customerId'), note: str(fd, 'note') });
    revalidatePath(P); return { message: await msg('rekycDone') };
  });
}
export async function reportDeathAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'deceased.report', idempotency: { form: fd, action: 'deceased.report' } }, async (u, db) => {
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, str(fd, 'cid').trim().toUpperCase()));
    if (!c) throw new NotFoundError('No customer with this CID.');
    await reportCustomerDeath(db, u.actor, { customerId: c.id, diedOn: str(fd, 'diedOn'), note: str(fd, 'note') });
    revalidatePath(P); return { message: await msg('deathReported') };
  });
}
export async function confirmDeathAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'deceased.confirm', idempotency: { form: fd, action: 'deceased.confirm' } }, async (u, db) => {
    await confirmCustomerDeath(db, u.actor, { deathId: str(fd, 'deathId') });
    revalidatePath(P); return { message: await msg('deathConfirmed') };
  });
}
