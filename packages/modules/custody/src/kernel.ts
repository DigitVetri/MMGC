// The custody kernel's entry point for packages below @mmgc/custody (3a booking in @mmgc/lending imports it as
// '@mmgc/custody/kernel'): core.ts only — never the track files, which depend on @mmgc/lending.
export * from './core';
export type * from './types';
