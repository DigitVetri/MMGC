import type { S3Client } from '@aws-sdk/client-s3';

/** In-memory stand-in for the S3 commands the document service uses (Put/Get/DeleteObjects). Tests only. */
export function memoryS3(): { s3: S3Client; objects: Map<string, { body: Uint8Array; contentType: string | undefined }> } {
  const objects = new Map<string, { body: Uint8Array; contentType: string | undefined }>();
  const send = async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const { Bucket, Key } = cmd.input as { Bucket: string; Key: string };
    switch (cmd.constructor.name) {
      case 'PutObjectCommand':
        objects.set(`${Bucket}/${Key}`, { body: new Uint8Array(cmd.input.Body as Uint8Array), contentType: cmd.input.ContentType as string });
        return {};
      case 'GetObjectCommand': {
        const o = objects.get(`${Bucket}/${Key}`);
        if (!o) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        const copy = new Uint8Array(o.body);
        const half = Math.ceil(copy.byteLength / 2);
        return {
          Body: {
            transformToByteArray: async () => copy,
            // Like a Node stream: the body arrives in more than one chunk.
            async *[Symbol.asyncIterator]() { yield copy.subarray(0, half); if (half < copy.byteLength) yield copy.subarray(half); },
          },
        };
      }
      case 'DeleteObjectsCommand': {
        const del = (cmd.input.Delete as { Objects: { Key: string }[] }).Objects;
        for (const d of del) objects.delete(`${Bucket}/${d.Key}`);
        return {};
      }
      default:
        throw new Error(`memoryS3: unsupported ${cmd.constructor.name}`);
    }
  };
  return { s3: { send } as unknown as S3Client, objects };
}

/** Smallest byte prefixes that pass the document type sniffing. */
export const SAMPLE = {
  jpeg: (extra = 'x') => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode(extra)]),
  png: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
  pdf: () => new TextEncoder().encode('%PDF-1.4\n%test\n'),
  webp: () => new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 ')]),
};
