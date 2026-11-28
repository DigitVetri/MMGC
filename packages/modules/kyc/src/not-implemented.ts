/** Placeholder body for a contract function a later track implements. */
export function notImplemented(track: 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6', fn: string): never {
  throw new Error(`not implemented: ${track} (${fn})`);
}
