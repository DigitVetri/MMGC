'use client';
import { LogOut } from 'lucide-react';
import { logoutAction } from '@/app/(auth)/login/actions';
import { browserStorages, clearClientPii } from '@/app/(app)/customers/client-pii';

/**
 * Sign-out button. Before the server ends the session it clears the personal data the customers screens keep in this
 * browser (registration drafts, search texts), so the next person on a shared device finds none of it.
 */
export function SignOutForm({ label }: { label: string }) {
  return (
    <form
      action={logoutAction}
      onSubmit={() => { const { local, session } = browserStorages(); clearClientPii(local, session); }}
    >
      <button type="submit" className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink hover:bg-surface">
        <LogOut className="size-4" aria-hidden />
        {label}
      </button>
    </form>
  );
}
