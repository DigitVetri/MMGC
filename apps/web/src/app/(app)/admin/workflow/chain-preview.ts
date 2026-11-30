import type { ChainDefinition, ChainStep, StepPermission } from '@mmgc/domain';

/** Which steps run for an amount up to the OH limit and for one above it (the only condition chains have today). */
export function chainPaths(chain: ChainDefinition, limits: { ohMaxPaise: string }): { atOrBelow: string[]; above: string[]; limitPaise: string } {
  const limit = BigInt(limits.ohMaxPaise);
  const runs = (s: ChainStep, amount: bigint) => !s.when || (s.when.op === 'LTE' ? amount <= limit : amount > limit);
  return {
    atOrBelow: chain.steps.filter((s) => runs(s, limit)).map((s) => s.code),
    above: chain.steps.filter((s) => runs(s, limit + 1n)).map((s) => s.code),
    limitPaise: limits.ohMaxPaise,
  };
}

const ACRONYMS = new Set(['MD', 'OH', 'KYC', 'LTV', 'IT', 'HR', 'UPI', 'CID']);

/** "APPRAISER_CHECK" → "Appraiser check": a fallback label for step codes without a message. */
export function humanStep(code: string): string {
  return code
    .split('_')
    .filter(Boolean)
    .map((w, i) => (ACRONYMS.has(w) ? w : i === 0 ? w[0]! + w.slice(1).toLowerCase() : w.toLowerCase()))
    .join(' ');
}

/** 'requests.approve.oh' → message key 'approveOh' (dots are message paths). Shared by server and client screens. */
export const permissionKey = (p: StepPermission) =>
  ({ 'requests.check': 'check', 'requests.approve.oh': 'approveOh', 'requests.approve.md': 'approveMd', 'payout.prepare': 'payoutPrepare', 'payout.check': 'payoutCheck' })[p];
