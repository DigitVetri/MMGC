// Stage 6 · E2 — the recovery process (PDF §10.1 step 8). Every rule is MMGC's, set by their legal adviser (6.150–6.191):
// REQUIRED settings with no default; no case opens until they are set. The process is copied onto the case when it opens
// (a later change of the setting does not change a running case).
import { z } from 'zod';

export const RECOVERY_STEP_KINDS = [
  'FINAL_CALL', 'FIRST_NOTICE', 'SECOND_NOTICE', 'FINAL_NOTICE', 'NEWSPAPER_NOTICE', 'VALUATION', 'MD_APPROVAL', 'SALE', 'SURPLUS_OR_SHORTFALL', 'CLOSE', 'OTHER',
] as const;
export type RecoveryStepKind = (typeof RECOVERY_STEP_KINDS)[number];
export const RECOVERY_NOTICE_KINDS = ['FIRST_NOTICE', 'SECOND_NOTICE', 'FINAL_NOTICE', 'NEWSPAPER_NOTICE'] as const satisfies readonly RecoveryStepKind[];
/** Steps recorded by their own action, not the step form: SALE by recording the sale (MD_APPROVAL by the MDs' approval). */
export const RECOVERY_LATER_STEPS = ['SALE'] as const satisfies readonly RecoveryStepKind[];
export const RECOVERY_STATUSES = ['OPEN', 'PAUSED', 'SOLD', 'REDEEMED', 'CLOSED', 'CANCELLED'] as const;
export type RecoveryStatus = (typeof RECOVERY_STATUSES)[number];
export const RECOVERY_LIVE = ['OPEN', 'PAUSED'] as const;
export const RECOVERY_SOURCES = ['DIRECT', 'MARGIN_CALL', 'TAKEOVER_LOSS'] as const;
export const NOTICE_DELIVERY_MODES = ['REGISTERED_POST_AD', 'SPEED_POST', 'HAND_DELIVERY', 'WHATSAPP'] as const;
export type NoticeDeliveryMode = (typeof NOTICE_DELIVERY_MODES)[number];
export const VALUER_KINDS = ['APPRAISER', 'INDEPENDENT'] as const;
export type ValuerKind = (typeof VALUER_KINDS)[number];

const step = z.object({
  kind: z.enum(RECOVERY_STEP_KINDS),
  /** The step's name when kind is OTHER (6.150 k). */
  name: z.string().trim().min(2).max(60).nullable(),
  /** At least this many days after the step before it (6.156: notice gaps, final notice → sale). */
  minDaysAfterPrevious: z.number().int().min(0).max(365),
}).strict().refine((s) => (s.kind === 'OTHER') === (s.name !== null), { message: 'Name the "Other" step (and only that one)', path: ['name'] });

/** 6.150 + 6.156 — required: the steps in order and the days between them. */
export const recoveryProcessSchema = z.object({ steps: z.array(step).min(2, 'Choose the steps').max(15) }).strict().superRefine((p, ctx) => {
  const kinds = p.steps.map((s) => s.kind).filter((k) => k !== 'OTHER');
  if (new Set(kinds).size !== kinds.length) ctx.addIssue({ code: 'custom', message: 'Each step appears once', path: ['steps'] });
  const at = (k: RecoveryStepKind) => p.steps.findIndex((s) => s.kind === k);
  const sale = at('SALE');
  if (sale !== -1) {
    if (at('VALUATION') === -1 || at('VALUATION') > sale) ctx.addIssue({ code: 'custom', message: 'The gold is valued before it is sold', path: ['steps'] });
    if (at('MD_APPROVAL') === -1 || at('MD_APPROVAL') > sale) ctx.addIssue({ code: 'custom', message: 'An MD approves before the gold is sold', path: ['steps'] });
    if (!p.steps.slice(0, sale).some((s) => (RECOVERY_NOTICE_KINDS as readonly string[]).includes(s.kind))) {
      ctx.addIssue({ code: 'custom', message: 'At least one notice comes before the sale', path: ['steps'] });
    }
    if (at('SURPLUS_OR_SHORTFALL') !== -1 && at('SURPLUS_OR_SHORTFALL') < sale) ctx.addIssue({ code: 'custom', message: 'Surplus or shortfall comes after the sale', path: ['steps'] });
  }
  if (at('CLOSE') !== -1 && at('CLOSE') !== p.steps.length - 1) ctx.addIssue({ code: 'custom', message: 'Closing the case is the last step', path: ['steps'] });
});
export type RecoveryProcess = z.infer<typeof recoveryProcessSchema>;

/** 6.153 / 6.154 — required: who opens a case, and which of the customer's loans go in. */
export const recoveryOpeningSchema = z.object({
  by: z.enum(['OH', 'MD'], 'Choose who opens a recovery case'),
  scope: z.enum(['THIS_LOAN', 'ALL_OVERDUE', 'ALL_LOANS'], 'Choose which loans go into recovery'),
}).strict();
export type RecoveryOpening = z.infer<typeof recoveryOpeningSchema>;

/** 6.177 — required: one MD, or both MDs, approve the sale of a customer's gold (the MD_APPROVAL step). */
export const recoverySaleApprovalSchema = z.enum(['ONE_MD', 'BOTH_MDS'], 'Choose who approves the sale');
export const saleApprovalsNeeded = (v: z.infer<typeof recoverySaleApprovalSchema>): number => (v === 'BOTH_MDS' ? 2 : 1);

/** 6.157 — required: how notices are delivered (each notice is recorded with one of these). */
export const recoveryNoticeDeliverySchema = z.array(z.enum(NOTICE_DELIVERY_MODES)).min(1, 'Choose how notices are delivered').max(NOTICE_DELIVERY_MODES.length);

/** 6.165 / 6.166 — required: who values the gold before the sale, and the reserve price as a share of the market value. */
export const recoveryValuationSchema = z.object({
  valuers: z.enum(['APPRAISER', 'INDEPENDENT', 'BOTH'], 'Choose who values the gold'),
  reservePriceBps: z.number().int().min(1, 'More than 0').max(10_000, 'At most 100 %'),
}).strict();
export type RecoveryValuation = z.infer<typeof recoveryValuationSchema>;

/** The kinds of valuer a VALUATION step needs (6.165). */
export const valuersNeeded = (v: RecoveryValuation): ValuerKind[] => (v.valuers === 'BOTH' ? ['APPRAISER', 'INDEPENDENT'] : [v.valuers]);

/** The earliest date the next step may be recorded (6.156), or null when the case is at its last step. */
export function nextStepOf(process: RecoveryProcess, done: readonly { doneOn: string }[], addDays: (d: string, n: number) => string): {
  index: number; kind: RecoveryStepKind; name: string | null; earliest: string | null;
} | null {
  const i = done.length;
  const s = process.steps[i];
  if (!s) return null;
  const prev = done[i - 1];
  return { index: i, kind: s.kind, name: s.name, earliest: prev ? addDays(prev.doneOn, s.minDaysAfterPrevious) : null };
}

/** The reserve price (6.166) of a valuation: the lowest valuation × the reserve share, rounded up to the rupee. */
export function reservePricePaise(valuationsPaise: readonly bigint[], reserveBps: number): bigint | null {
  if (valuationsPaise.length === 0) return null;
  const low = valuationsPaise.reduce((a, v) => (v < a ? v : a));
  const raw = (low * BigInt(reserveBps) + 9_999n) / 10_000n;
  return ((raw + 99n) / 100n) * 100n;
}

// ---------------------------------------------------------------- the sale (6.167–6.184)

export const RECOVERY_SALE_METHODS = ['AUCTION', 'QUOTES', 'OWN_STOCK'] as const;
export type RecoverySaleMethod = (typeof RECOVERY_SALE_METHODS)[number];

/** 6.167 / 6.169 / 6.170 — required: how recovered gold may be sold, the least bidders or quotes, and connected buyers. */
export const recoverySaleRulesSchema = z.object({
  methods: z.array(z.enum(RECOVERY_SALE_METHODS)).min(1, 'Choose how the gold may be sold').max(RECOVERY_SALE_METHODS.length),
  minBidders: z.number().int().min(1, 'At least 1').max(50),
  /** Staff, their relatives or the appraiser buying: never, or only with both MDs' approval of the sale. */
  connectedBuyers: z.enum(['NEVER', 'BOTH_MDS'], 'Choose whether staff or relatives may buy'),
}).strict();
export type RecoverySaleRules = z.infer<typeof recoverySaleRulesSchema>;

export const PROCEEDS_ORDERS = ['PENAL_INTEREST_PRINCIPAL', 'INTEREST_PENAL_PRINCIPAL', 'PRINCIPAL_INTEREST_PENAL'] as const;
/** 6.181 — required: the order the proceeds are applied in when they do not cover everything owed. */
export const recoveryProceedsOrderSchema = z.enum(PROCEEDS_ORDERS, 'Choose the order the sale money is applied in');
export type ProceedsOrder = (typeof PROCEEDS_ORDERS)[number];

/** 6.182 / 6.184 — required: the days to refund a surplus; what follows a shortfall. */
export const recoveryAfterSaleSchema = z.object({
  surplusRefundDays: z.number().int().min(1).max(365),
  shortfall: z.enum(['LEGAL', 'WRITE_OFF', 'MD_DECIDES'], 'Choose what follows a shortfall'),
}).strict();
export type RecoveryAfterSale = z.infer<typeof recoveryAfterSaleSchema>;

export interface Buckets { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint }

/**
 * The proceeds against what is owed: all of it settles the dues when it covers them (the surplus is the customer's);
 * otherwise it is applied bucket by bucket in `order`, and the rest is the shortfall.
 */
export function applyProceeds(pricePaise: bigint, owed: Buckets, order: ProceedsOrder): { split: Buckets; surplusPaise: bigint; shortfallPaise: bigint } {
  const total = owed.interestPaise + owed.penalPaise + owed.principalPaise;
  if (pricePaise >= total) return { split: { ...owed }, surplusPaise: pricePaise - total, shortfallPaise: 0n };
  const keys: Record<ProceedsOrder, (keyof Buckets)[]> = {
    PENAL_INTEREST_PRINCIPAL: ['penalPaise', 'interestPaise', 'principalPaise'],
    INTEREST_PENAL_PRINCIPAL: ['interestPaise', 'penalPaise', 'principalPaise'],
    PRINCIPAL_INTEREST_PENAL: ['principalPaise', 'interestPaise', 'penalPaise'],
  };
  const split: Buckets = { interestPaise: 0n, penalPaise: 0n, principalPaise: 0n };
  let left = pricePaise;
  for (const k of keys[order]) {
    const take = left < owed[k] ? left : owed[k];
    split[k] = take;
    left -= take;
  }
  return { split, surplusPaise: 0n, shortfallPaise: total - pricePaise };
}
