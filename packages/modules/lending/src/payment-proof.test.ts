// Stage 3b process review I-10: the UPI / bank payment proof against the real database — uploadPaymentProof (sniffed,
// photo metadata removed, stored under the loan's payment-proof prefix, the document row filed on the loan: P-M26) and
// the checks postPaymentInTx makes before it attaches one (assertPaymentProof: this customer's PAYMENT_PROOF, uploaded by
// the person taking the payment, under THIS loan's prefix, not already on a live payment; free again once reversed).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auditLog, documents, eq, payments, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ValidationError } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { seedCustomer } from './journey-test-seed';
import { PAYMENT_MESSAGES, paymentProofPrefix, requestPaymentReversal, reversePayment, takePayment, uploadPaymentProof } from './payments';
import { bookedLoan, confirmedPayment, setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

// A 1×1 PNG (signature, IHDR, IEND) and the same image carrying a tEXt chunk with camera / location text.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const SECRET = 'Comment\0GPS 13.0827N 80.2707E';
const TEXT_CHUNK = [0, 0, 0, SECRET.length, ...Buffer.from('tEXt'), ...Buffer.from(SECRET, 'latin1'), 0, 0, 0, 0];
const PNG_WITH_TEXT = Uint8Array.from([...PNG.subarray(0, 33), ...TEXT_CHUNK, ...PNG.subarray(33)]);

type S3 = Parameters<typeof uploadPaymentProof>[1];
interface SentCommand { constructor: { name: string }; input: { Key?: string; Body?: Uint8Array; ContentType?: string; Delete?: { Objects: { Key: string }[] } } }
function fakeS3() {
  const sent: SentCommand[] = [];
  const s3 = { send: vi.fn(async (cmd: SentCommand) => { sent.push(cmd); return {}; }) } as unknown as S3;
  return { s3, sent };
}

let t: TestDb;
let w: PaymentsWorld;
let refSeq = 0;
const upiRef = () => `UTRPROOF${String(++refSeq).padStart(6, '0')}`;

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const upload = async (actor: PaymentsWorld['ops']['actor'], loanId: string, bytes: Uint8Array = PNG) =>
  (await uploadPaymentProof(t.db, fakeS3().s3, actor, { loanId, file: { bytes, mime: 'image/png' } })).documentId;

/** A UPI payment of ₹1,000 on `loanId` by `actor`, with the proof `proofDocumentId`. */
const payWithProof = async (actor: PaymentsWorld['ops']['actor'], loanId: string, proofDocumentId: string) =>
  takePayment(t.db, actor, await confirmedPayment(t.db, w, actor, loanId, 100_000n, { mode: 'UPI', reference: upiRef(), proofDocumentId }));

describe('uploadPaymentProof', () => {
  it('stores the photo without its metadata under the loan’s payment-proof prefix; the document row is filed on the loan', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const { s3, sent } = fakeS3();
    const { documentId } = await uploadPaymentProof(t.db, s3, w.ops.actor, { loanId, file: { bytes: PNG_WITH_TEXT, mime: 'image/png', name: 'gpay.png' } });
    expect(sent).toHaveLength(1);
    const put = sent[0]!;
    expect(put.constructor.name).toBe('PutObjectCommand');
    expect(put.input.Key).toBe(`${paymentProofPrefix(w.customerId, loanId)}${documentId}.png`);
    expect(put.input.Key!.startsWith(`vault/customers/${w.customerId}/payment-proofs/${loanId}/`)).toBe(true);
    expect(put.input.ContentType).toBe('image/png');
    // The tEXt chunk (location text) is gone: what is stored is the bare image.
    const body = Buffer.from(put.input.Body!);
    expect(body.equals(Buffer.from(PNG))).toBe(true);
    expect(body.includes(Buffer.from('GPS'))).toBe(false);
    expect(body.includes(Buffer.from('tEXt'))).toBe(false);
    const [d] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect(d).toMatchObject({
      type: 'PAYMENT_PROOF', category: 'PAYMENT', customerId: w.customerId, loanId, uploadedBy: w.ops.id, mime: 'image/png',
      s3Key: put.input.Key, sizeBytes: PNG.byteLength, sha256: createHash('sha256').update(PNG).digest('hex'),
    });
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, documentId));
    expect(audits.map((a) => a.action)).toEqual(['payment.proof_uploaded']);
  });

  it('refuses bytes that are not the declared image (wrong magic bytes) before anything is stored', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const { s3, sent } = fakeS3();
    const notPng = new Uint8Array(Buffer.from('hello, this is not an image'));
    await expect(uploadPaymentProof(t.db, s3, w.ops.actor, { loanId, file: { bytes: notPng, mime: 'image/png' } })).rejects.toBeInstanceOf(ValidationError);
    // A type outside the list is refused whatever the bytes are.
    await expect(uploadPaymentProof(t.db, s3, w.ops.actor, { loanId, file: { bytes: PNG, mime: 'image/gif' } })).rejects.toBeInstanceOf(ValidationError);
    expect(sent).toHaveLength(0);
  });

  it('removes the stored object again when the document row cannot be written', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const { s3, sent } = fakeS3();
    // A staff id with no staff row: the documents.uploaded_by foreign key refuses the row after the object is stored.
    const ghost = { ...w.ops.actor, staffId: randomUUID() };
    await expect(uploadPaymentProof(t.db, s3, ghost, { loanId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toThrow();
    expect(sent.map((c) => c.constructor.name)).toEqual(['PutObjectCommand', 'DeleteObjectsCommand']);
    expect(sent[1]!.input.Delete!.Objects).toEqual([{ Key: sent[0]!.input.Key }]);
  });
});

describe('a payment’s proof (assertPaymentProof)', () => {
  it('the uploader’s own proof of this loan is attached to the payment', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const proof = await upload(w.ops.actor, loanId);
    const r = await payWithProof(w.ops.actor, loanId, proof);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.paymentId));
    expect(p!.proofDocumentId).toBe(proof);
  });

  it('refuses a proof another person uploaded (only its uploader may attach it)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const proof = await upload(w.ops2.actor, loanId);
    await expect(payWithProof(w.ops.actor, loanId, proof)).rejects.toThrow(PAYMENT_MESSAGES.proof);
    expect(await t.db.select().from(payments).where(eq(payments.proofDocumentId, proof))).toEqual([]);
  });

  it('refuses a proof of another customer, even one filed under this loan’s prefix', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const other = await seedCustomer(t.db, w.branchId, 'Murugan Pandian');
    const [doc] = await t.db.insert(documents).values({
      customerId: other.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `${paymentProofPrefix(w.customerId, loanId)}${randomUUID()}.png`,
      sha256: 'c'.repeat(64), mime: 'image/png', sizeBytes: PNG.byteLength, uploadedBy: w.ops.id,
    }).returning();
    const e = await payWithProof(w.ops.actor, loanId, doc!.id).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as ValidationError).fieldErrors).toEqual({ proofDocumentId: PAYMENT_MESSAGES.proof });
    // And a real upload on the other customer's own loan cannot be attached to this loan either.
    const { loanId: theirLoan } = await bookedLoan(t.db, w, { daysAgo: 30, customerId: other.id });
    const theirs = await upload(w.ops.actor, theirLoan);
    await expect(payWithProof(w.ops.actor, loanId, theirs)).rejects.toThrow(PAYMENT_MESSAGES.proof);
  });

  it('refuses the same customer’s proof uploaded for another of their loans (the prefix names the loan)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const { loanId: otherLoan } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const proof = await upload(w.ops.actor, otherLoan);
    await expect(payWithProof(w.ops.actor, loanId, proof)).rejects.toThrow(PAYMENT_MESSAGES.proof);
    // It still belongs to its own loan.
    expect((await payWithProof(w.ops.actor, otherLoan, proof)).paymentId).toBeTruthy();
  });

  it('refuses a proof already on a live payment; once that payment is reversed (an MD approves) the proof may be used again', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    const proof = await upload(w.ops.actor, loanId);
    const first = await payWithProof(w.ops.actor, loanId, proof);
    await expect(payWithProof(w.ops.actor, loanId, proof)).rejects.toThrow(PAYMENT_MESSAGES.proof);

    const rev = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: first.paymentId, reason: 'Posted twice by mistake' });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, rev.requestId));
    await decideStep(t.db, w.md.actor, { requestId: rev.requestId, expectedVersion: r!.version, decision: 'APPROVE' });
    await reversePayment(t.db, w.acc1.actor, { requestId: rev.requestId });
    expect((await t.db.select().from(payments).where(eq(payments.id, first.paymentId)))[0]!.reversedByRequestId).toBe(rev.requestId);

    const again = await payWithProof(w.ops.actor, loanId, proof);
    expect((await t.db.select().from(payments).where(eq(payments.id, again.paymentId)))[0]!.proofDocumentId).toBe(proof);
  });
});
