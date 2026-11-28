import { deleteObjects, ensureBucket, listObjects, s3FromEnv, uploadStream } from '@mmgc/platform';
import type { BackupStore } from './jobs/backup';

export async function s3BackupStore(): Promise<BackupStore> {
  const s3 = s3FromEnv();
  const bucket = process.env.S3_BUCKET_BACKUPS ?? 'mmgc-backups';
  await ensureBucket(s3, bucket);
  return {
    upload: (key, body) => uploadStream(s3, bucket, key, body),
    list: (prefix) => listObjects(s3, bucket, prefix),
    remove: (keys) => deleteObjects(s3, bucket, keys),
  };
}
