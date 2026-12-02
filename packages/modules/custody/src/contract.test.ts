// Stage 4 contracts: every track function exists with its exact contract name. Integration (E): all four tracks have
// landed, so none of them is a "not implemented: s4-<track>" stub any more (the tracks deleted their lines as they went).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as custody from './index';

const CONTRACT: Record<'a' | 'b' | 'c' | 'd', string[]> = {
  a: ['startHandover', 'receiveHandover', 'cancelHandover', 'listMyHandovers', 'flagLot', 'designateVerification', 'weighForVerification',
    'proposeUnfreeze', 'decideUnfreeze', 'getLotPage', 'findLots', 'uploadCustodyPhoto', 'getCustodyFile', 'runHandoverWatch'],
  b: ['createLocation', 'renameLocation', 'setLocationActive', 'listLocations', 'lotsAtLocation', 'scheduleAudits', 'startAudit', 'weighAuditLot',
    'markAuditLotMissing', 'countersignAudit', 'completeAudit', 'cancelAudit', 'getAudit', 'listAudits', 'runAuditWatch', 'registerOpeningLot',
    'confirmOpeningLot', 'listImportedLoansWithoutLot'],
  c: ['recordCheckpoint', 'listInTransit', 'syncOfflineActions', 'resolveSyncConflict', 'listMyCarriedLots', 'runTransitWatch'],
  d: ['goldPosition', 'positionLots', 'exportPosition', 'savePolicy', 'withdrawPolicy', 'listPolicies', 'uploadPolicyFile', 'policyFileLocation',
    'runInsuranceCheck', 'checkTransitCover'],
};

describe('custody contract functions', () => {
  for (const [track, fns] of Object.entries(CONTRACT)) {
    for (const fn of fns) {
      it(`${fn} (track ${track.toUpperCase()}) is exported`, () => {
        expect(typeof (custody as unknown as Record<string, unknown>)[fn]).toBe('function');
      });
    }
  }
  it('no source file still holds a contract stub', () => {
    const dir = __dirname;
    const stubbed = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => /not implemented: s4-/.test(readFileSync(join(dir, f), 'utf8')));
    expect(stubbed).toEqual([]);
  });
});
