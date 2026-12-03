// Test support (not exported from the package index). Final review P-I1: completing a part release needs photos
// uploaded for that very request, so tests upload them through the real uploadPartReleasePhoto (a fake S3 that only
// records the keys) instead of making keys up.
import { vi } from 'vitest';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { uploadPartReleasePhoto } from '../part-release';

/** A 1 × 1 PNG (sniffed as image/png, readable size). */
export const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0,
  0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export const putKeys: string[] = [];
export const fakeS3 = { send: vi.fn(async (cmd: { input: { Key: string } }) => { putKeys.push(cmd.input.Key); return {}; }) } as unknown as Parameters<typeof uploadPartReleasePhoto>[1];

/** Uploads one reference photo for an approved part release and returns its key. */
export async function uploadedPartReleasePhoto(db: DbOrTx, actor: Actor, requestId: string): Promise<string> {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  return (await uploadPartReleasePhoto(db, fakeS3, actor, { requestId, file: { bytes: TINY_PNG } })).key;
}
