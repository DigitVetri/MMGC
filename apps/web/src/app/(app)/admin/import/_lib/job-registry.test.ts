import { describe, expect, it } from 'vitest';
import { JobAlreadyRunningError, createJobRegistry } from './job-registry';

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
