'use server';
// Stage 8 · B: bank statement import, matching and posting from a line.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { bankMappingSchema, confirmBankMatch, importBankStatement, postBankLine, proposeBankMatch, unmatchBankLine } from '@mmgc/ledger';
import { ValidationError, parseInput } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { parseBankStatement } from '@/server/bank-statement-parse';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;
const path = (fd: FormData) => `/accounts/bank/${str(fd, 'accountId')}`;

export async function importStatementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bank.reconcile', idempotency: { form: fd, action: 'bank.import' } }, async (u, db) => {
    const t = await getTranslations('bank');
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ValidationError(t('noFile'));
    if (file.size > 5 * 1024 * 1024) throw new ValidationError(t('tooBig'));
    const mapping = parseInput(bankMappingSchema, {
      date: str(fd, 'colDate'), description: str(fd, 'colDescription'), reference: opt(fd, 'colReference'),
      amount: opt(fd, 'colAmount'), debit: opt(fd, 'colDebit'), credit: opt(fd, 'colCredit'), balance: str(fd, 'colBalance'),
    });
    const { lines, sha256 } = parseBankStatement(new Uint8Array(await file.arrayBuffer()), mapping);
    const r = await importBankStatement(db, u.actor, { accountId: str(fd, 'accountId'), fileName: file.name.slice(0, 200), fileSha256: sha256, mapping, lines });
    revalidatePath(path(fd));
    return { message: t('imported', { lines: r.lines, auto: r.autoMatched }) };
  });
}

export async function proposeMatchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bank.reconcile', idempotency: { form: fd, action: 'bank.propose' } }, async (u, db) => {
    await proposeBankMatch(db, u.actor, { lineId: str(fd, 'lineId'), entryId: str(fd, 'entryId') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('bank'))('proposed') };
  });
}

export async function confirmMatchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bank.reconcile', idempotency: { form: fd, action: 'bank.confirm' } }, async (u, db) => {
    await confirmBankMatch(db, u.actor, { matchId: str(fd, 'matchId') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('bank'))('confirmed') };
  });
}

export async function unmatchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bank.reconcile', idempotency: { form: fd, action: 'bank.unmatch' } }, async (u, db) => {
    await unmatchBankLine(db, u.actor, { matchId: str(fd, 'matchId'), reason: str(fd, 'reason') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('bank'))('unmatched') };
  });
}

export async function postLineAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bank.reconcile', idempotency: { form: fd, action: 'bank.postLine' } }, async (u, db) => {
    await postBankLine(db, u.actor, { lineId: str(fd, 'lineId'), kind: str(fd, 'kind'), branchId: str(fd, 'branchId') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('bank'))('posted') };
  });
}
