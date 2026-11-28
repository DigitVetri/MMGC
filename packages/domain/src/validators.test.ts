import { describe, expect, it } from 'vitest';
import { isUuid, paiseString, positivePaiseString } from './validators';

describe('paiseString', () => {
  it.each(['0', '1', '650000', '999999999999999'])('accepts %j', (v) => {
    expect(paiseString.safeParse(v).success).toBe(true);
  });
  it.each(['', '01', '007', '-5', '1.5', '1e3', ' 5', 'abc', '1000000000000000'])('rejects %j', (v) => {
    expect(paiseString.safeParse(v).success).toBe(false);
  });
  it('explains in plain English', () => {
    expect(paiseString.safeParse('01').error!.issues[0]!.message).toMatch(/whole amount/);
    expect(paiseString.safeParse('1000000000000000').error!.issues[0]!.message).toMatch(/too large/);
  });
});

describe('positivePaiseString', () => {
  it('rejects zero but accepts any positive canonical amount', () => {
    expect(positivePaiseString.safeParse('0').success).toBe(false);
    expect(positivePaiseString.safeParse('0').error!.issues[0]!.message).toMatch(/greater than zero/);
    expect(positivePaiseString.safeParse('1').success).toBe(true);
    expect(positivePaiseString.safeParse('0001').success).toBe(false);
  });
});

describe('isUuid', () => {
  it('accepts canonical UUIDs in either case', () => {
    expect(isUuid('0b0e8a3e-1f2a-4c3d-9e4f-5a6b7c8d9e0f')).toBe(true);
    expect(isUuid('0B0E8A3E-1F2A-4C3D-9E4F-5A6B7C8D9E0F')).toBe(true);
  });
  it.each(['', 'new', 'branch:123', '0b0e8a3e1f2a4c3d9e4f5a6b7c8d9e0f', '0b0e8a3e-1f2a-4c3d-9e4f-5a6b7c8d9e0g', null, undefined, 42])(
    'rejects %j',
    (v) => {
      expect(isUuid(v)).toBe(false);
    },
  );
});
