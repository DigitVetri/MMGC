import 'server-only';
import { s3FromEnv } from '@mmgc/platform';

type S3Client = ReturnType<typeof s3FromEnv>;

const g = globalThis as unknown as { __mmgcImportS3?: S3Client };

/** One S3 client per server process for import files (read lazily, so `next build` needs no S3 settings). */
export function importS3(): S3Client {
  g.__mmgcImportS3 ??= s3FromEnv();
  return g.__mmgcImportS3;
}
