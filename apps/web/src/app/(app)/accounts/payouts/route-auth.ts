// Owner: 3a track D. Session check for the payout proof route handlers (same pending-step rules as requireUser).
import 'server-only';
import { actorFromSession, type Actor } from '@mmgc/platform';
import { getRequestInfo } from '@/server/request';
import { getCurrentUser } from '@/server/session';

/** The signed-in, fully verified actor, or null (no session, 2-step pending, starter PIN, 2-step not set up). */
export async function routeActor(): Promise<Actor | null> {
  const user = await getCurrentUser();
  if (!user) return null;
  if ((user.staff.totpEnabled && !user.mfaVerified) || user.staff.pinIsStarter || (user.mfaRequired && !user.staff.totpEnabled)) return null;
  const { ip } = await getRequestInfo();
  return actorFromSession(user, ip);
}
