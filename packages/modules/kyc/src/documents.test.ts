import { describe, expect, it } from 'vitest';
import { DOCUMENT_MAX_BYTES, documentS3Key, isDocumentMime } from './documents';

describe('document storage contract', () => {
  it('keeps every customer document under vault/', () => {
    expect(documentS3Key('c1', 'd1', 'image/jpeg')).toBe('vault/customers/c1/d1.jpg');
    expect(documentS3Key('c1', 'd1', 'application/pdf')).toBe('vault/customers/c1/d1.pdf');
  });
  it('allows only images and PDF, up to 10 MB', () => {
    expect(isDocumentMime('image/png')).toBe(true);
    expect(isDocumentMime('text/html')).toBe(false);
    expect(DOCUMENT_MAX_BYTES).toBe(10_485_760);
  });
});
