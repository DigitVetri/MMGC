// @mmgc/custody — Stage 4 gold custody. Kernel (core.ts, contracts) + one file per service (tracks A–D own their files).
import { servicingReleaseGate } from '@mmgc/lending';
import { registerReleaseGate } from './core';

export * from './types';
export * from './core';

// Stage 3b (H): a closed loan's lot / a completed part release's jewels may go back to the customer (lending's gate).
registerReleaseGate(servicingReleaseGate);
// A
export * from './handover';
export * from './freeze';
export * from './lots';
export * from './search';
export * from './photos';
export * from './handover-watch';
// B
export * from './locations';
export * from './audits';
export * from './audit-watch';
export * from './opening';
// C
export * from './transit';
export * from './sync';
export * from './field';
export * from './transit-watch';
// D
export * from './position';
export * from './position-export';
export * from './insurance';
export * from './insurance-check';
