'use client';
import { LogOut } from 'lucide-react';
import { logoutAction } from '@/app/(auth)/login/actions';
import { browserStorages, clearClientPii } from '@/app/(app)/customers/client-pii';
import { signOutOfflineData } from '@/lib/offline/sync-client';

/** Asks the field app's service worker to forget the cached /field page (public/sw.js 'CLEAR'); never blocks sign-out. */
async function forgetFieldPage(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    reg?.active?.postMessage({ type: 'CLEAR' });
  } catch {
    // No service worker here: nothing was cached.
  }
}

/**
 * Sign-out button. Before the server ends the session it clears the personal data the customers screens keep in this
 * browser (registration drafts, search texts), and the Stage 4 field app's phone data (the snapshot, the outcomes, the
 * service worker's cached /field page), so the next person on a shared device finds none of it. Unsent field steps are
 * sent first; any still waiting (no signal) stay for their owner — gold that moved is never dropped (review C-I2).
 */
export function SignOutForm({ label }: { label: string }) {
  const signOut = async () => {
    await forgetFieldPage();
    await signOutOfflineData().catch(() => undefined);
    await logoutAction();
  };
  return (
    <form
      action={signOut}
      onSubmit={() => { const { local, session } = browserStorages(); clearClientPii(local, session); }}
    >
      <button type="submit" className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink hover:bg-surface">
        <LogOut className="size-4" aria-hidden />
        {label}
      </button>
    </form>
  );
}
