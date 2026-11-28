import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import {
  CreateBucketCommand, DeleteObjectsCommand, GetObjectCommand, HeadBucketCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

/** S3 in production (AWS Mumbai); SeaweedFS (or any S3-compatible store) locally when S3_ENDPOINT is set. */
export function s3FromEnv(): S3Client {
  const endpoint = process.env.S3_ENDPOINT || undefined;
  return new S3Client({
    region: process.env.S3_REGION ?? 'ap-south-1',
    endpoint,
    forcePathStyle: Boolean(endpoint),
    credentials: process.env.S3_ACCESS_KEY
      ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY ?? '' }
      : undefined,
  });
}

/**
 * Dev convenience. In production, pre-provision the backups bucket (versioned, ideally with
 * Object Lock / retention) and give the worker credentials that cannot delete versions or the bucket.
 */
export async function ensureBucket(s3: S3Client, bucket: string): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (e) {
    const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
    const missing = err.name === 'NotFound' || err.name === 'NoSuchBucket' || err.$metadata?.httpStatusCode === 404;
    if (!missing) throw e;
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function uploadStream(s3: S3Client, bucket: string, key: string, body: Readable, contentType = 'application/octet-stream') {
  await new Upload({ client: s3, params: { Bucket: bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: process.env.S3_ENDPOINT ? undefined : 'AES256' } }).done();
}

export async function listObjects(s3: S3Client, bucket: string, prefix: string) {
  const out: { key: string; lastModified: Date; size: number }[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, lastModified: o.LastModified ?? new Date(0), size: o.Size ?? 0 });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}

export async function deleteObjects(s3: S3Client, bucket: string, keys: string[]) {
  for (let i = 0; i < keys.length; i += 1000) {
    const r = await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })) } }));
    if (r.Errors?.length) {
      const detail = r.Errors.slice(0, 5).map((x) => `${x.Key}: ${x.Code} ${x.Message ?? ''}`.trim()).join('; ');
      console.error(`[storage] deleteObjects failed for ${r.Errors.length} key(s): ${detail}`);
      throw new Error(`deleteObjects failed for ${r.Errors.length} key(s): ${detail}`);
    }
  }
}

export async function downloadToFile(s3: S3Client, bucket: string, key: string, path: string) {
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  await pipeline(r.Body as Readable, createWriteStream(path));
}

/** Bucket for customer documents (vault/ prefix) and import files (imports/ prefix). Read lazily. */
export function filesBucket(): string {
  const b = process.env.S3_BUCKET_FILES;
  if (!b) throw new Error('S3_BUCKET_FILES is not set');
  return b;
}

/** Stores bytes; server-side encryption (AES256) on AWS. Use keys under vault/ or imports/ for personal data. */
export async function putObject(s3: S3Client, bucket: string, key: string, body: Uint8Array, contentType: string): Promise<void> {
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: body, ContentType: contentType,
    ServerSideEncryption: process.env.S3_ENDPOINT ? undefined : 'AES256',
  }));
}

export async function getObjectBytes(s3: S3Client, bucket: string, key: string): Promise<Uint8Array> {
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!r.Body) throw new Error(`Object ${key} has no body`);
  return r.Body.transformToByteArray();
}
