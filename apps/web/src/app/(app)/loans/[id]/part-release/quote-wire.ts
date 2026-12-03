// Owner: 3b track C. A part-release quote crossing from the server to the client (bigint → string).
import type { PartReleaseQuote } from '@mmgc/lending';

/** A quote crossing to the client (bigint → string). */
export interface QuoteWire {
  ok: boolean;
  refusal: string | null;
  requiredPaymentPaise: string;
  split: { interestPaise: string; penalPaise: string; principalPaise: string };
  keptEligiblePaise: string;
  principalAfterPaise: string;
  ltvAfterBps: number | null;
  remainingNetMg: number;
  remainingValuePaise: string;
  rateDate: string;
  explain: string[];
}

export const toQuoteWire = (q: PartReleaseQuote): QuoteWire => ({
  ok: q.ok, refusal: q.refusal, requiredPaymentPaise: q.requiredPaymentPaise.toString(),
  split: { interestPaise: q.split.interestPaise.toString(), penalPaise: q.split.penalPaise.toString(), principalPaise: q.split.principalPaise.toString() },
  keptEligiblePaise: q.keptEligiblePaise.toString(), principalAfterPaise: q.principalAfterPaise.toString(), ltvAfterBps: q.ltvAfterBps,
  remainingNetMg: q.remainingNetMg, remainingValuePaise: q.remainingValuePaise.toString(), rateDate: q.rateDate, explain: q.explain,
});

