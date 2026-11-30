/** Stage 3a build tracks: A interest, B appraisal, C workflow, D payout/booking/ledger, E PDFs, F journey UI. */
export type Track3a = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/** Placeholder body for a Stage 3a contract function a track implements. Message: `not implemented: 3a-<track> (<fn>)`. */
export function notImplemented3a(track: Track3a, fn: string): never {
  throw new Error(`not implemented: 3a-${track} (${fn})`);
}
