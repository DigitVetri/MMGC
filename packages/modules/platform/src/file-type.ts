// Owner: T3 (moved from kyc document-fields at the Stage 3a final review, Minor 1). The one byte sniffer for uploaded
// files: customer documents, payment proofs, jewel and lot photos. The browser's claimed type is never trusted.

/** True when the first bytes are what the declared file type should start with (never trust the browser's type alone). */
export function fileLooksLike(bytes: Uint8Array, mime: string): boolean {
  const starts = (sig: readonly number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  switch (mime) {
    case 'image/jpeg': return starts([0xff, 0xd8, 0xff]);
    case 'image/png': return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp': return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    case 'application/pdf': return starts([0x25, 0x50, 0x44, 0x46, 0x2d]);
    default: return false;
  }
}

/** The allowed type the bytes really are (JPEG, PNG, WebP, PDF), whatever the browser claimed; null for anything else. */
export function sniffDocumentMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' | null {
  for (const m of ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const) if (fileLooksLike(bytes, m)) return m;
  return null;
}
