// @mmgc/ledger — double-entry ledger core and posting rules (Stage 3a track D). Stage 8 adds reconciliation,
// daily close, GST and exports alongside.
export * from './types';
export * from './post';
export * from './posting-rules';
export * from './opening-runs';
// Stage 3b posting rules — one file per track (stubs until each track lands).
export * from './posting-rules-payment';
export * from './posting-rules-topup';
export * from './posting-rules-closing';
export * from './posting-rules-purchase';
export * from './posting-rules-recovery';
export * from './posting-rules-emi';
export * from './bank-rec';
export * from './day-close';
export * from './expenses';
export * from './journals';
export * from './compliance-flags';
export * from './tally';
