/** Contract stubs: the owning track replaces the body and keeps the signature exactly (s4-contracts-report.md appendix). */
export function notImplemented4(track: 'a' | 'b' | 'c' | 'd', fn: string): never {
  throw new Error(`not implemented: s4-${track} (${fn})`);
}
