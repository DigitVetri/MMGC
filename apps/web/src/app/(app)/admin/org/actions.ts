'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { createBranch, createConcern, updateBranch, updateConcern } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

const GATE = { permission: 'admin.org.manage' } as const;

async function done(): Promise<{ message: string }> {
  revalidatePath('/admin/org');
  return { message: (await getTranslations('common'))('saved') };
}

export async function createBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'org.createBranch' } }, async (u) => {
    await createBranch(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name'), address: str(fd, 'address') });
    return done();
  });
}

export async function updateBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'org.updateBranch' } }, async (u) => {
    await updateBranch(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), address: str(fd, 'address'), active: bool(fd, 'active') });
    return done();
  });
}

export async function createConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'org.createConcern' } }, async (u) => {
    await createConcern(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name') });
    return done();
  });
}

export async function updateConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'org.updateConcern' } }, async (u) => {
    await updateConcern(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), active: bool(fd, 'active') });
    return done();
  });
}
