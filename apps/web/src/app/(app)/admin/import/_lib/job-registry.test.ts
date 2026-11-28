import { describe, expect, it } from 'vitest';
import { JobAlreadyRunningError, createJobRegistry, createSlots } from './job-registry';

const describeAs = { done: (r: unknown) => `done ${String(r)}`, failed: (e: unknown) => `failed ${(e as Error).message}` };

describe('import job registry', () => {
  it('runs one job per batch, records the outcome, and allows the next job afterwards', async () => {
    let clock = 1000;
    const reg = createJobRegistry(() => clock);
    let release!: (v: string) => void;
    const job = reg.start('check', 'b1', () => new Promise<string>((r) => { release = r; }), describeAs);
    expect(job).toMatchObject({ kind: 'check', state: 'running', startedAt: 1000 });
    expect(() => reg.start('commit', 'b1', async () => 1, describeAs)).toThrow(JobAlreadyRunningError);
    reg.start('dryRun', 'b2', async () => 'other', describeAs); // other batches are independent
    clock = 1500;
    release('ok');
    await reg.settled('b1');
    expect(reg.get('b1')).toMatchObject({ state: 'done', message: 'done ok', finishedAt: 1500 });
    reg.start('commit', 'b1', async () => { throw new Error('nope'); }, describeAs);
    await reg.settled('b1');
    expect(reg.get('b1')).toMatchObject({ kind: 'commit', state: 'failed', message: 'failed nope' });
    expect(reg.get('missing')).toBeNull();
  });
});

describe('finished jobs are evicted', () => {
  it('a finished job is forgotten after the keep time', async () => {
    let clock = 0;
    const reg = createJobRegistry(() => clock, { keepFinishedMs: 1000 });
    reg.start('check', 'b1', async () => 1, describeAs);
    await reg.settled('b1');
    clock = 500;
    expect(reg.get('b1')?.state).toBe('done');
    clock = 2000;
    expect(reg.get('b1')).toBeNull();
  });
});

describe('import worker slots', () => {
  it('lets at most N jobs run at once and frees a slot when one ends', () => {
    const slots = createSlots(2);
    const a = slots.tryAcquire();
    const b = slots.tryAcquire();
    expect(a && b).toBeTruthy();
    expect(slots.tryAcquire()).toBeNull();
    a!();
    a!(); // releasing twice is harmless
    expect(slots.inUse()).toBe(1);
    expect(slots.tryAcquire()).not.toBeNull();
  });
});
