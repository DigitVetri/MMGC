import { describe, expect, it } from 'vitest';
import { auditCheckStatus } from './audit-check';

const now = new Date('2026-11-28T06:00:00Z');
const run = (ok: boolean | null, hoursAgo: number, info: unknown = {}) => ({
  id: 'r', job: 'audit.verify', ok, info, startedAt: new Date(now.getTime() - hoursAgo * 3_600_000), finishedAt: new Date(now.getTime() - hoursAgo * 3_600_000),
});

describe('auditCheckStatus', () => {
  it('never / ok / stale / broken', () => {
    expect(auditCheckStatus(null, now)).toEqual({ kind: 'never' });
    expect(auditCheckStatus(run(true, 3), now)).toEqual({ kind: 'ok', at: run(true, 3).finishedAt });
    expect(auditCheckStatus(run(true, 37), now)).toMatchObject({ kind: 'stale' });
    expect(auditCheckStatus(run(false, 3, { brokenSeq: '42' }), now)).toMatchObject({ kind: 'broken', seq: '42' });
    // A broken chain stays loud even when the job has since stopped running.
    expect(auditCheckStatus(run(false, 90, { brokenSeq: '42' }), now)).toMatchObject({ kind: 'broken', seq: '42' });
    // A run that could not finish is reported as failed (with its time), not as "more than a day ago".
    expect(auditCheckStatus(run(false, 3, { error: 'Error' }), now)).toMatchObject({ kind: 'failed', at: run(false, 3).finishedAt });
    expect(auditCheckStatus(run(null, 3), now)).toMatchObject({ kind: 'failed' });
  });
});
