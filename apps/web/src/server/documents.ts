import 'server-only';
// Owner: T3. Server helpers for the documents routes: S3 client, route-handler auth, short-lived file links.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { isInvalidTextRepresentation } from '@mmgc/db';
import {
  ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, actorFromSession, can, filesS3, type Actor, type Permission,
} from '@mmgc/platform';
import { getTranslations } from 'next-intl/server';
import { env } from './env';
import { getRequestInfo } from './request';
import { getCurrentUser, type CurrentUser } from './session';

/**
 * The one S3 client for the files bucket (platform filesS3: one per process, the bucket created on first use). Every
 * route and action that reads or writes customer files (documents, payment proofs, gold photos) uses this.
 */
export const getFilesS3 = () => filesS3();

/** Messages for route handlers (no request locale there): the app's one locale, explicitly. */
export const routeTranslations = (namespace: 'common' | 'documents' | 'import' | 'goldLoan' | 'payout') => getTranslations({ locale: 'en', namespace });

export type RouteAuth = { ok: true; user: CurrentUser } | { ok: false; status: 401 | 403; message: string };

/**
 * Route-handler version of requireUser: no redirects (JSON / file responses). A signed-in user with a pending
 * sign-in step (2-step, starter PIN, 2-step setup) is refused like a signed-out one. With a list, any one of the
 * permissions is enough (e.g. the payment proof: payout.prepare or payout.check); branch scope is the service's.
 */
export async function authenticateRoute(permission: Permission | readonly Permission[]): Promise<RouteAuth> {
  const user = await getCurrentUser();
  const t = await routeTranslations('documents');
  if (!user) return { ok: false, status: 401, message: t('errors.sessionEnded') };
  const pending = (user.staff.totpEnabled && !user.mfaVerified) || user.staff.pinIsStarter || (user.mfaRequired && !user.staff.totpEnabled);
  if (pending) return { ok: false, status: 401, message: t('errors.sessionEnded') };
  const any = typeof permission === 'string' ? [permission] : permission;
  if (!any.some((p) => can(user.roles, p))) return { ok: false, status: 403, message: new ForbiddenError().message };
  const { ip } = await getRequestInfo();
  const actor: Actor = actorFromSession(user, ip);
  return { ok: true, user: { ...user, actor } };
}

/** File links live this long; after that the documents view must be reloaded (no long-lived or shareable URLs). */
export const DOCUMENT_LINK_TTL_MS = 15 * 60 * 1000;

function linkKey(): Buffer {
  const master = Buffer.from(env('APP_ENCRYPTION_KEY'), 'base64');
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'mmgc-document-link-v1', 32));
}

const mac = (documentId: string, staffId: string, exp: number) =>
  createHmac('sha256', linkKey()).update(`${documentId}:${staffId}:${exp}`).digest('base64url');

/** Token for /api/documents/<id>/file, bound to the document, the signed-in staff member and an expiry. */
export function signDocumentLink(documentId: string, staffId: string, now = Date.now()): string {
  const exp = Math.floor((now + DOCUMENT_LINK_TTL_MS) / 1000);
  return `${exp}.${mac(documentId, staffId, exp)}`;
}

export function verifyDocumentLink(token: string | null, documentId: string, staffId: string, now = Date.now()): 'OK' | 'EXPIRED' | 'BAD' {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '');
  if (!m) return 'BAD';
  const exp = Number(m[1]);
  const want = Buffer.from(mac(documentId, staffId, exp));
  const got = Buffer.from(m[2]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'BAD';
  return exp * 1000 < now ? 'EXPIRED' : 'OK';
}

/** RFC 6266 Content-Disposition: an ASCII fallback plus the UTF-8 name. */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** download: always an attachment; inline: show a PDF in the browser (images are inline by default). */
export const documentFileUrl = (documentId: string, staffId: string, opts: { download?: boolean; inline?: boolean } = {}) =>
  `/api/documents/${documentId}/file?t=${signDocumentLink(documentId, staffId)}${opts.download ? '&download=1' : opts.inline ? '&inline=1' : ''}`;

export interface RouteErrorBody {
  ok: false;
  message: string;
  fieldErrors?: Record<string, string>;
}

/**
 * Known errors -> status + plain-English message (as runAction does for server actions). Anything else is logged
 * with name / code / a reference only (D2: never the message, it may hold personal data).
 */
export async function routeError(e: unknown): Promise<{ status: number; body: RouteErrorBody }> {
  const tc = await routeTranslations('common');
  if (e instanceof ValidationError) return { status: 400, body: { ok: false, message: e.message, fieldErrors: e.fieldErrors } };
  if (e instanceof ForbiddenError) return { status: 403, body: { ok: false, message: e.message } };
  if (e instanceof NotFoundError) return { status: 404, body: { ok: false, message: e.message } };
  if (e instanceof ConflictError) return { status: 409, body: { ok: false, message: e.message } };
  if (e instanceof DomainError) return { status: 422, body: { ok: false, message: e.message } };
  if (isInvalidTextRepresentation(e)) {
    return { status: 400, body: { ok: false, message: tc('invalidInput') } };
  }
  const ref = randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
  const code = (e as { code?: unknown } | null)?.code;
  console.error('[route] unexpected error', { name: e instanceof Error ? e.name : typeof e, code: typeof code === 'string' ? code : null, ref });
  return { status: 500, body: { ok: false, message: tc('unexpectedErrorRef', { ref }) } };
}

/** Upload request cap: the 10 MB file limit plus room for the multipart envelope and the small text fields. */
export const UPLOAD_BODY_CAP = 10 * 1024 * 1024 + 256 * 1024;
