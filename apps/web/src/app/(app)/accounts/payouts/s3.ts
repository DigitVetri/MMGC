// Owner: 3a track D. Lazy S3 client for payout proofs (bucket created once per process; env read on first use).
import 'server-only';
import { ensureBucket, filesBucket, s3FromEnv } from '@mmgc/platform';

type S3 = ReturnType<typeof s3FromEnv>;
const g = globalThis as unknown as { __mmgcPayoutS3?: Promise<S3> };

export function payoutS3(): Promise<S3> {
  g.__mmgcPayoutS3 ??= (async () => {
    const s3 = s3FromEnv();
    await ensureBucket(s3, filesBucket());
    return s3;
  })().catch((e: unknown) => {
    g.__mmgcPayoutS3 = undefined;
    throw e;
  });
  return g.__mmgcPayoutS3;
}
