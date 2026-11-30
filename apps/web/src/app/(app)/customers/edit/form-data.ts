// Customer 360 edit forms → the T2 service input. Pure (unit-tested); the services validate every value.
import { ValidationError } from '@mmgc/platform';

const DETAIL_FIELDS = ['fullName', 'nickname', 'careOf', 'dob', 'gender', 'address', 'pincode', 'preferredLanguage'] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];

export interface DuplicateOverrideInput {
  reason: string;
  candidateIds: string[];
}

const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};

const stale = () => new ValidationError('The form could not be read. Reload the page and try again.');

function version(fd: FormData): number {
  const v = text(fd, 'version');
  if (!/^\d{1,9}$/.test(v)) throw stale();
  return Number(v);
}

/** The "this is a different person" confirmation, only when ticked: the reason plus every candidate shown. */
export function overrideFromForm(fd: FormData): DuplicateOverrideInput | undefined {
  if (text(fd, 'overrideConfirmed') !== 'on') return undefined;
  let ids: unknown;
  try { ids = JSON.parse(text(fd, 'candidateIds') || '[]'); } catch { throw stale(); }
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) throw stale();
  return { reason: text(fd, 'overrideReason'), candidateIds: ids };
}

export function detailsFromForm(fd: FormData): {
  customerId: string; version: number; patch: Partial<Record<DetailField, string>> & { upiId?: string; duplicateOverride?: DuplicateOverrideInput };
} {
  const patch: Partial<Record<DetailField, string>> & { upiId?: string; duplicateOverride?: DuplicateOverrideInput } = {};
  for (const k of DETAIL_FIELDS) if (fd.has(k)) patch[k] = text(fd, k);
  // Decision Q5: a UPI id to save (vault; it adds to the ones on file). Blank = nothing to add.
  const upiId = text(fd, 'upiId').trim();
  if (upiId) patch.upiId = upiId;
  const o = overrideFromForm(fd);
  if (o) patch.duplicateOverride = o;
  return { customerId: text(fd, 'customerId'), version: version(fd), patch };
}

export function phoneFromForm(fd: FormData): {
  customerId: string; version: number; phoneId: string | null;
  input: { phone: string; label: string; whatsapp: boolean; isPrimary: boolean; duplicateOverride?: DuplicateOverrideInput };
} {
  const input: { phone: string; label: string; whatsapp: boolean; isPrimary: boolean; duplicateOverride?: DuplicateOverrideInput } = {
    phone: text(fd, 'phone'), label: text(fd, 'label'), whatsapp: text(fd, 'whatsapp') === 'on', isPrimary: text(fd, 'isPrimary') === 'on',
  };
  const o = overrideFromForm(fd);
  if (o) input.duplicateOverride = o;
  return { customerId: text(fd, 'customerId'), version: version(fd), phoneId: text(fd, 'phoneId') || null, input };
}
