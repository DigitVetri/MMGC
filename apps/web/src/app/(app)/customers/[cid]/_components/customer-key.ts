import { CID_PATTERN, isUuid } from '@mmgc/domain';

/** The [cid] route segment -> a CID (normalised) or uuid; null for anything else, including a malformed % escape. */
export function parseCustomerKey(raw: string): string | null {
  if (raw.length > 100) return null;
  let key: string;
  try {
    key = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (isUuid(key)) return key.toLowerCase();
  const cid = String(key).replace(/\s+/g, '').toUpperCase();
  return CID_PATTERN.test(cid) ? cid : null;
}
