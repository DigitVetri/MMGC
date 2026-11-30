import type { S3Client } from '@aws-sdk/client-s3';

/** In-memory stand-in for the S3 calls the importer makes (put / get / delete / head / create bucket). */
export function fakeS3(): S3Client & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const client = {
    objects,
    async send(cmd: { constructor: { name: string }; input: { Bucket?: string; Key?: string; Body?: Uint8Array } }) {
      const key = `${cmd.input.Bucket}/${cmd.input.Key}`;
      switch (cmd.constructor.name) {
        case 'PutObjectCommand':
          objects.set(key, new Uint8Array(cmd.input.Body!));
          return {};
        case 'GetObjectCommand': {
          const body = objects.get(key);
          if (!body) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
          return { Body: { transformToByteArray: async () => body } };
        }
        case 'DeleteObjectsCommand': {
          const input = cmd.input as unknown as { Bucket: string; Delete: { Objects: { Key: string }[] } };
          for (const o of input.Delete.Objects) objects.delete(`${input.Bucket}/${o.Key}`);
          return { Errors: [] };
        }
        case 'HeadBucketCommand':
        case 'CreateBucketCommand':
          return {};
        default:
          throw new Error(`fake S3: ${cmd.constructor.name} not supported`);
      }
    },
  };
  return client as unknown as S3Client & { objects: Map<string, Uint8Array> };
}
