import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { deleteObjects, downloadToFile, ensureBucket, listObjects, s3FromEnv, uploadStream } from './storage';

// Runs only against a local S3-compatible store (SeaweedFS via docker compose) when S3_ENDPOINT is set.
describe.skipIf(!process.env.S3_ENDPOINT)('storage (S3 round-trip)', () => {
  const s3 = s3FromEnv();
  const bucket = 'mmgc-storage-test';
  const key = `test/${Date.now()}.txt`;
  let dir: string | undefined;

  afterAll(async () => {
    await deleteObjects(s3, bucket, [key]).catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('uploads, lists, downloads and deletes an object', async () => {
    await ensureBucket(s3, bucket);
    await ensureBucket(s3, bucket); // idempotent
    await uploadStream(s3, bucket, key, Readable.from([Buffer.from('hello seaweed')]), 'text/plain');

    const listed = await listObjects(s3, bucket, 'test/');
    expect(listed.map((o) => o.key)).toContain(key);

    dir = await mkdtemp(join(tmpdir(), 'mmgc-s3-'));
    const out = join(dir, 'out.txt');
    await downloadToFile(s3, bucket, key, out);
    expect(await readFile(out, 'utf8')).toBe('hello seaweed');

    await deleteObjects(s3, bucket, [key]);
    expect((await listObjects(s3, bucket, 'test/')).map((o) => o.key)).not.toContain(key);
  });
});
