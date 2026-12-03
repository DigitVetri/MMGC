export * from './schemes';
export * from './gold-rates';
// Stage 3a
export * from './types-3a';
export * from './files-3a';
export * from './loan-series';
export * from './appraisal';
export * from './payout';
export * from './booking';
export * from './booking-takeover';
export * from './gold-loan';
export * from './loans';
export * from './loan-documents';
export * from './flagged';
export * from './approval-summary';
export * from './photo-image';
// Stage 3b (contracts: types, payout dispatcher, dues provider; tracks: services — stubs until each track lands)
export * from './types-3b';
export * from './payout-completion';
export * from './dues-provider';
export * from './payments';
export * from './credit';
export * from './imported-scheme';
export * from './opening-correction';
export * from './document-jobs';
// H: every 3b document kind's generator registered with the outbox runner (side effect; the worker and the web share it).
import './document-generators';
export * from './topup';
export * from './renewal';
export * from './part-release';
export * from './closing';
export * from './handback';
export * from './purchase';
export * from './stock';
export * from './emi-loans';
export * from './vehicles';
export * from './withdraw-approval';
export * from './collection-facts';
export * from './waivers';
