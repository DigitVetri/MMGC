// Stage 5 contracts: every track function exists with its exact contract name and, until its track lands, throws
// "not implemented: s5-<track> (<fn>)". Each track deletes its own lines from STUBBED as it implements them (the
// export list stays). The contract-implemented helpers are real (release gate, recovery hook, settings helpers).
import { describe, expect, it } from 'vitest';
import * as takeovers from './index';

/** Every track function (s5-contracts-report.md appendix). */
const CONTRACT: Record<'a' | 'b' | 'c' | 'd' | 'e', string[]> = {
  a: ['addLender', 'approveLender', 'updateLender', 'setLenderWarning', 'listLenders', 'recordLenderAccount', 'verifyLenderAccount', 'retireLenderAccount', 'listLenderAccounts', 'startTakeover', 'addLenderLoan', 'updateLenderLoan', 'removeLenderLoan', 'submitTakeover', 'resubmitTakeover', 'cancelTakeover', 'getTakeover', 'listTakeovers', 'uploadReceipt', 'readReceiptWithAi', 'confirmReceipt', 'estimateTakeover', 'recordEnquiry', 'searchTakeovers'],
  b: ['takeoverApprovalSummary', 'decideTakeoverLines', 'prepareLenderPayout', 'checkLenderPayout', 'cancelLenderPayout', 'recordLenderConfirmation', 'recordTransferFailure', 'setBankAccountUnavailable', 'listBankAccounts', 'openMoneyAtRiskInTx', 'addMoneyAtRiskInTx', 'closeMoneyAtRiskInTx', 'markMoneyAtRiskInRecoveryInTx', 'openMoneyAtRisk', 'listMoneyAtRisk', 'moneyAtRiskTile', 'runMoneyAtRiskWatch', 'requestPaymentCorrection', 'completePaymentCorrection'],
  c: ['startCollection', 'recordCollection', 'acceptCollectionDifference', 'startReappraisal', 'quoteConversion', 'convertToLoan', 'confirmConversion', 'convertToSale', 'takeoverSaleSettlement', 'requestShortfallException', 'recordBackOut', 'recordBackOutRepayment', 'requestTakeoverLoss', 'completeTakeoverLoss', 'collectionReleaseAuthorisation'],
  d: ['startFunding', 'recordCommitment', 'decideLateFunding', 'listFundings', 'recordFundingRepayment', 'refundFundingExcess', 'handOverToNewLender', 'fundingDeliveryAuthorisation', 'runFundingWatch'],
  e: ['takeoverIntelligence', 'exportTakeoverIntelligence', 'recordOpeningTakeover', 'confirmOpeningTakeover', 'rejectOpeningTakeover', 'listOpeningTakeovers'],
};
/** Still stubs (tracks remove their names here as they implement them). */
const STUBBED: Record<'a' | 'b' | 'c' | 'd' | 'e', string[]> = { ...structuredClone(CONTRACT), a: [], b: [], c: ['convertToSale', 'takeoverSaleSettlement', 'requestShortfallException', 'recordBackOut', 'recordBackOutRepayment', 'requestTakeoverLoss', 'completeTakeoverLoss'] }; // A, B implemented; C core (collect, re-appraise, convert to a loan)

const fn = (name: string) => (takeovers as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];

describe('@mmgc/takeovers contract functions', () => {
  for (const [track, names] of Object.entries(CONTRACT)) {
    for (const name of names) {
      it(`${name} (track ${track.toUpperCase()}) is exported`, () => expect(typeof fn(name)).toBe('function'));
    }
  }
  for (const [track, names] of Object.entries(STUBBED)) {
    for (const name of names) {
      it(`${name} is still the s5-${track} stub`, async () => {
        await expect(fn(name)!({} as never, {} as never, {} as never)).rejects.toThrow(`not implemented: s5-${track} (${name})`);
      });
    }
  }
  it('the contract-implemented helpers are exported', () => {
    for (const name of ['takeoverReleaseGate', 'openRecoveryCaseFromTakeover', 'requireTakeoverSetting', 'buildSettingsSnapshot']) {
      expect(typeof fn(name), name).toBe('function');
    }
  });
  it('the release gate answers only the Stage 5 purposes (3b / Stage 7 purposes get null at once, even while stubs)', async () => {
    for (const purpose of ['TRANSFER', 'VERIFICATION', 'RETURN_TO_CUSTOMER', 'PLEDGE_DELIVERY', 'PLEDGE_COLLECTION'] as const) {
      await expect(takeovers.takeoverReleaseGate({} as never, { lotId: 'x', purpose, jewelIds: null })).resolves.toBeNull();
    }
    await expect(takeovers.takeoverReleaseGate({} as never, { lotId: 'x', purpose: 'TAKEOVER_FUNDING_DELIVERY', jewelIds: null }))
      .rejects.toThrow('not implemented: s5-d (fundingDeliveryAuthorisation)');
  });
  it('lists 73 track functions', () => expect(Object.values(CONTRACT).flat()).toHaveLength(73));
});
