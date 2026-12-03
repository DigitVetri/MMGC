// @mmgc/takeovers — Stage 5 (takeovers & takeover funding). Contracts: types, settings helpers, the release gate and the
// recovery hook are implemented here; every track function is a stub with its exact signature (contract.test.ts lists
// them). Loading this package registers the takeover release gate with the Stage 4 kernel (purposes TAKEOVER_COLLECTION
// and TAKEOVER_FUNDING_DELIVERY only).
import { registerCollectionRecorder, registerDeliveryRecorder, registerReleaseGate, registerTakeoverReturnRecorder } from '@mmgc/custody';
import { recordQueuedCollection } from './collection';
import { recordTakeoverReturn } from './back-out';
import { recordDeliveryToNewLender } from './funding-handover';
import { takeoverReleaseGate } from './release-gate';

registerReleaseGate(takeoverReleaseGate);
registerDeliveryRecorder(recordDeliveryToNewLender);
registerTakeoverReturnRecorder(recordTakeoverReturn);
registerCollectionRecorder(recordQueuedCollection);

export * from './types';
export * from './settings';
export * from './release-gate';
export * from './recovery-hook';
// A
export * from './lenders';
export * from './lender-accounts';
export * from './takeover';
export * from './receipts';
export * from './estimate';
export * from './enquiries';
export * from './search';
// B
export * from './approval-summary';
export * from './lender-payouts';
export * from './bank-accounts';
export * from './money-at-risk';
export * from './money-at-risk-watch';
export * from './payment-correction';
// C
export * from './collection';
export * from './reappraisal';
export * from './conversion';
export * from './shortfall';
export * from './back-out';
export * from './ack';
export * from './loss';
export * from './release-gate-collection';
// D
export * from './funding';
export * from './funding-repayments';
export * from './funding-handover';
export * from './funding-watch';
// E
export * from './intelligence';
export * from './intelligence-export';
export * from './openings';
export * from './c-views';
export * from './funding-views';
