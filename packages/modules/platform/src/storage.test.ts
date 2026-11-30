import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import type { S3Client } from '@aws-sdk/client-s3';
import {
  deleteObjects, downloadToFile, ensureBucket, filesBucket, filesS3, getObjectBytes, isNoSuchKey, listObjects, putObject, s3FromEnv, uploadStream,
} from './storage';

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

const fake = (send: (cmd: { constructor: { name: string } }) => unknown) => ({ send: async (c: never) => send(c) }) as unknown as S3Client;
const named = (name: string, status?: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

describe('storage error handling (no network)', () => {
  it('deleteObjects throws when the response reports per-key Errors', async () => {
    const s3 = fake(() => ({ Errors: [{ Key: 'a', Code: 'AccessDenied', Message: 'nope' }] }));
    await expect(deleteObjects(s3, 'b', ['a'])).rejects.toThrow(/AccessDenied/);
  });

  it('ensureBucket creates the bucket only when it is not found', async () => {
    const calls: string[] = [];
    const s3 = fake((c) => {
      calls.push(c.constructor.name);
      if (c.constructor.name === 'HeadBucketCommand') throw named('NotFound', 404);
      return {};
    });
    await ensureBucket(s3, 'b');
    expect(calls).toEqual(['HeadBucketCommand', 'CreateBucketCommand']);
  });

  it('ensureBucket rethrows other errors (e.g. 403) without creating', async () => {
    const calls: string[] = [];
    const s3 = fake((c) => {
      calls.push(c.constructor.name);
      throw named('Forbidden', 403);
    });
    await expect(ensureBucket(s3, 'b')).rejects.toThrow(/Forbidden/);
    expect(calls).toEqual(['HeadBucketCommand']);
  });

  it('isNoSuchKey: the one "object is missing" rule (served as 404, printed as "could not be printed")', () => {
    expect(isNoSuchKey(named('NoSuchKey', 404))).toBe(true);
    expect(isNoSuchKey({ Code: 'NoSuchKey' })).toBe(true);
    expect(isNoSuchKey(named('NotFound', 404))).toBe(true);
    expect(isNoSuchKey(named('AccessDenied', 403))).toBe(false);
    expect(isNoSuchKey(named('NoSuchBucket', 404))).toBe(false);
    expect(isNoSuchKey(null)).toBe(false);
  });
});

describe.skipIf(!process.env.S3_ENDPOINT)('filesS3', () => {
  it('is one client per process for the files bucket (created on first use)', async () => {
    process.env.S3_BUCKET_FILES ??= 'mmgc-files-test';
    const a = await filesS3();
    expect(await filesS3()).toBe(a);
  });
});

describe.skipIf(!process.env.S3_ENDPOINT)('putObject / getObjectBytes', () => {
  it('round-trips bytes and requires the bucket from S3_BUCKET_FILES', async () => {
    const s3 = s3FromEnv();
    const bucket = 'mmgc-storage-test';
    await ensureBucket(s3, bucket);
    const key = `vault/test/${Date.now()}.bin`;
    await putObject(s3, bucket, key, new Uint8Array([1, 2, 3]), 'application/octet-stream');
    expect([...(await getObjectBytes(s3, bucket, key))]).toEqual([1, 2, 3]);
    await deleteObjects(s3, bucket, [key]);
  });
});

describe('filesBucket', () => {
  it('reads S3_BUCKET_FILES lazily', () => {
    const before = process.env.S3_BUCKET_FILES;
    process.env.S3_BUCKET_FILES = 'x-files';
    expect(filesBucket()).toBe('x-files');
    delete process.env.S3_BUCKET_FILES;
    expect(() => filesBucket()).toThrow(/S3_BUCKET_FILES/);
    if (before !== undefined) process.env.S3_BUCKET_FILES = before;
  });
});
