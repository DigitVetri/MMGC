/**
 * Stage 3b tracks (A payments, B top-up + renewal, C part release + closing, D purchase, E EMI, F policies) and the
 * servicing engine (contracts part 2, branch s3b-engine — its bodies arrive with that merge).
 */
export const STAGE3B_TRACKS = ['a', 'b', 'c', 'd', 'e', 'f', 'engine'] as const;
export type Stage3bTrack = (typeof STAGE3B_TRACKS)[number];

/** Contract stubs: the owning track replaces the body and keeps the signature exactly (s3b-contracts-report.md appendix). */
export function notImplemented3b(track: Stage3bTrack, fn: string): never {
  throw new Error(`not implemented: 3b-${track} (${fn})`);
}
