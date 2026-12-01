'use server';
// Owner: Stage 4 track B. Lockers: create, rename, switch off / on (custody.locations.manage). I6: each keyed, in one transaction.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { createLocation, renameLocation, setLocationActive } from '@mmgc/custody';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

const GATE = { permission: 'custody.locations.manage' } as const;

async function done(key: 'created' | 'renamed' | 'switchedOff' | 'switchedOn'): Promise<{ message: string }> {
  revalidatePath('/custody/locations');
  return { message: (await getTranslations('lockers'))(`done.${key}`) };
}

export async function createLockerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'custody.location.create' } }, async (u, db) => {
    await createLocation(db, u.actor, { branchId: str(fd, 'branchId'), code: str(fd, 'code'), name: str(fd, 'name') });
    return done('created');
  });
}

export async function renameLockerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'custody.location.rename' } }, async (u, db) => {
    await renameLocation(db, u.actor, { locationId: str(fd, 'locationId'), name: str(fd, 'name'), expectedVersion: int(fd, 'expectedVersion') });
    return done('renamed');
  });
}

export async function setLockerActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'custody.location.active' } }, async (u, db) => {
    const active = str(fd, 'active') === 'true';
    await setLocationActive(db, u.actor, { locationId: str(fd, 'locationId'), active, expectedVersion: int(fd, 'expectedVersion') });
    return done(active ? 'switchedOn' : 'switchedOff');
  });
}
