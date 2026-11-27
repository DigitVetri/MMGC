'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { createBranch, createConcern, updateBranch, updateConcern } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'admin.org.manage' });

async function done(): Promise<{ message: string }> {
  revalidatePath('/admin/org');
  return { message: (await getTranslations('common'))('saved') };
}

export async function createBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await createBranch(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name'), address: str(fd, 'address') });
    return done();
  });
}

export async function updateBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await updateBranch(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), address: str(fd, 'address'), active: bool(fd, 'active') });
    return done();
  });
}

export async function createConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await createConcern(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name') });
    return done();
  });
}

export async function updateConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await updateConcern(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), active: bool(fd, 'active') });
    return done();
  });
}
