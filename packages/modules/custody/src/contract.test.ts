// Stage 4 contracts: every track stub exists with its exact name and throws "not implemented: s4-<track>" until the
// track replaces it (tracks delete their lines here as they implement).
import { describe, expect, it } from 'vitest';
import * as custody from './index';

const STUBS: Record<'a' | 'b' | 'c' | 'd', string[]> = {
  a: ['startHandover', 'receiveHandover', 'cancelHandover', 'listMyHandovers', 'flagLot', 'designateVerification', 'weighForVerification',
    'proposeUnfreeze', 'decideUnfreeze', 'getLotPage', 'findLots', 'uploadCustodyPhoto', 'getCustodyFile', 'runHandoverWatch'],
  b: ['createLocation', 'renameLocation', 'setLocationActive', 'listLocations', 'lotsAtLocation', 'scheduleAudits', 'startAudit', 'weighAuditLot',
    'markAuditLotMissing', 'countersignAudit', 'completeAudit', 'cancelAudit', 'getAudit', 'listAudits', 'runAuditWatch', 'registerOpeningLot',
    'confirmOpeningLot', 'listImportedLoansWithoutLot'],
  c: ['recordCheckpoint', 'listInTransit', 'syncOfflineActions', 'resolveSyncConflict', 'listMyCarriedLots', 'runTransitWatch'],
  d: ['goldPosition', 'positionLots', 'exportPosition', 'savePolicy', 'withdrawPolicy', 'listPolicies', 'uploadPolicyFile', 'policyFileLocation',
    'runInsuranceCheck', 'checkTransitCover'],
};

describe('custody contract stubs', () => {
  for (const [track, fns] of Object.entries(STUBS)) {
    for (const fn of fns) {
      it(`${fn} (track ${track.toUpperCase()}) is exported and not implemented yet`, async () => {
        const f = (custody as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[fn];
        expect(typeof f).toBe('function');
        await expect(f!({}, {}, {}, {})).rejects.toThrow(`not implemented: s4-${track}`);
      });
    }
  }
});
