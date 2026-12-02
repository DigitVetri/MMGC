// Owner: 3b track C. The data of the closure slip and the part-release slip, read from the outbox row's source (the
// CLOSURE / PART_RELEASE loan event) — A's runDocumentJobs (documents-generate worker) calls it for the kinds
// CLOSURE_SLIP and PART_RELEASE_SLIP, renders with @mmgc/pdf renderClosureSlip (the MD's FINAL CLOSURE_SLIP wording
// through currentTemplate when there is one; a fixed layout otherwise) and stores it with storeGeneratedPdf.
import { and, asc, branches, customers, eq, goldLots, inArray, isNull, jewels, loanEvents, loans, payments, requests, type DbOrTx } from '@mmgc/db';
import { emiPaymentPayloadSchema, partReleasePayloadSchema, paymentPayloadSchema, servicingDues } from '@mmgc/domain';
import type { ClosureSlipData, SlipJewel } from '@mmgc/pdf';
import { ValidationError } from '@mmgc/platform';
import { loadServicingLoan, servicingOptionsOf, servicingScheme, withEngine } from './servicing-loan';

export interface ClosingDocumentJob {
  kind: string;
  sourceType: string;
  sourceId: string;
  loanId: string | null;
  createdAt: Date;
}

const BUCKETS = [['principalPaise', 'Principal'], ['interestPaise', 'Interest'], ['penalPaise', 'Penal'], ['feesPaise', 'Charges']] as const;

export async function closingDocumentData(db: DbOrTx, job: ClosingDocumentJob): Promise<ClosureSlipData> {
  if ((job.kind !== 'CLOSURE_SLIP' && job.kind !== 'PART_RELEASE_SLIP') || job.sourceType !== 'loan_event' || !job.loanId) {
    throw new ValidationError('This is not a closure or part-release slip job.');
  }
  const [ev] = await db.select({ id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, payload: loanEvents.payload })
    .from(loanEvents).where(and(eq(loanEvents.id, job.sourceId), eq(loanEvents.loanId, job.loanId)));
  const expected = job.kind === 'CLOSURE_SLIP' ? 'CLOSURE' : 'PART_RELEASE';
  if (!ev || ev.kind !== expected) throw new ValidationError('The slip’s loan event was not found.');
  const [l] = await db.select({
    subHead: loans.subHead, loanDate: loans.loanDate, principalPaise: loans.principalPaise, goldLotId: loans.goldLotId, customerId: loans.customerId,
  }).from(loans).where(eq(loans.id, job.loanId));
  const [c] = await db.select({ name: customers.fullName, cid: customers.cid, branchName: branches.name }).from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId)).where(eq(customers.id, l!.customerId));
  const lot = l!.goldLotId ? (await db.select({ lotNo: goldLots.lotNo }).from(goldLots).where(eq(goldLots.id, l!.goldLotId)))[0] ?? null : null;

  // The settling payments: the PAYMENT events of that day written right before the event (one transaction).
  const before = await db.select({ id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, payload: loanEvents.payload })
    .from(loanEvents).where(eq(loanEvents.loanId, job.loanId)).orderBy(asc(loanEvents.seq));
  const settling: typeof before = [];
  for (const e of before.filter((x) => x.seq < ev.seq).reverse()) {
    if (e.eventDate !== ev.eventDate || (e.kind !== 'PAYMENT' && e.kind !== 'ADJUSTMENT_IN' && e.kind !== 'RENEWAL')) break;
    if (e.kind === 'PAYMENT') settling.push(e);
    if (job.kind === 'PART_RELEASE_SLIP') break;
  }
  const totals = { principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, feesPaise: 0n };
  for (const e of settling) {
    // H: an EMI loan's PAYMENT carries charges and no penal (E's emiPaymentPayloadSchema); a gold loan's the engine's.
    const gold = paymentPayloadSchema.safeParse(e.payload);
    const split = gold.success ? { ...gold.data.split, feesPaise: '0' } : { ...emiPaymentPayloadSchema.parse(e.payload).split, penalPaise: '0' };
    totals.principalPaise += BigInt(split.principalPaise);
    totals.interestPaise += BigInt(split.interestPaise);
    totals.penalPaise += BigInt(split.penalPaise);
    totals.feesPaise += BigInt(split.feesPaise);
  }
  const receipts = settling.length
    ? await db.select({ receiptNo: payments.receiptNo }).from(payments).where(inArray(payments.loanEventId, settling.map((e) => e.id)))
    : [];
  const settlement = settling.length ? BUCKETS.filter(([k]) => k !== 'feesPaise' || totals.feesPaise > 0n).map(([k, label]) => ({ label, paise: totals[k] })) : [];
  const amount = totals.principalPaise + totals.interestPaise + totals.penalPaise + totals.feesPaise;

  const jewelCols = {
    id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, category: jewels.category, grossMg: jewels.grossMg, netMg: jewels.netMg,
    purityPpt: jewels.purityPpt,
  };
  const slip = (rows: (SlipJewel & { id: string })[]): SlipJewel[] => rows.map(({ id: _id, ...j }) => j);
  let slipJewels: SlipJewel[] = [];
  let partRelease: ClosureSlipData['partRelease'] = null;
  if (job.kind === 'CLOSURE_SLIP') {
    if (l!.goldLotId) {
      slipJewels = slip(await db.select(jewelCols).from(jewels).where(and(eq(jewels.goldLotId, l!.goldLotId), isNull(jewels.releasedAt))).orderBy(asc(jewels.lineNo)));
    }
  } else {
    const p = partReleasePayloadSchema.parse(ev.payload);
    const rows = await db.select(jewelCols).from(jewels).where(inArray(jewels.id, [...p.releasedJewelIds, ...p.keptJewelIds])).orderBy(asc(jewels.lineNo));
    slipJewels = slip(rows.filter((j) => p.releasedJewelIds.includes(j.id)));
    const [r] = await db.select({ ref: requests.ref }).from(requests).where(eq(requests.id, p.requestId));
    const loan = await loadServicingLoan(db, job.loanId);
    const upTo = loan.events.filter((e) => e.seq <= ev.seq);
    const scheme = await servicingScheme(db, loan);
    const after = withEngine(() => servicingDues(upTo, scheme, ev.eventDate, servicingOptionsOf(loan)));
    partRelease = { requestRef: r?.ref ?? '', keptJewels: slip(rows.filter((j) => p.keptJewelIds.includes(j.id))), principalAfterPaise: after.principalPaise };
  }
  return {
    kind: job.kind, source: { type: job.sourceType, id: job.sourceId }, branchName: c!.branchName, customer: { name: c!.name, cid: c!.cid },
    loan: { subHead: l!.subHead, loanDate: l!.loanDate, principalPaise: l!.principalPaise }, date: ev.eventDate, generatedAt: job.createdAt,
    settlement, amountSettledPaise: amount, receiptNos: receipts.map((x) => x.receiptNo), jewels: slipJewels, lotNo: lot?.lotNo ?? null, partRelease,
  };
}
