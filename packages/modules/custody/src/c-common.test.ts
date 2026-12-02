// Track C: the runner-location rule (custody.runnerLocation) as a pure decision, for every leg / setting / phone state.
import { describe, expect, it } from 'vitest';
import type { GeoInput } from '@mmgc/domain';
import { runnerLocationDecision } from './c-common';

const OK: GeoInput = { status: 'OK', lat: 13.0827, lng: 80.2707, accuracyM: 12 };
const DENIED = (reason: string | null = null): GeoInput => ({ status: 'DENIED', reason });
const UNAVAILABLE = (reason: string | null = null): GeoInput => ({ status: 'UNAVAILABLE', reason });
const NOT_REQUIRED: GeoInput = { status: 'NOT_REQUIRED' };
const REFUSE = { whenUnavailable: 'REFUSE' as const };
const ALLOW = { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' as const };

describe('runnerLocationDecision (custody.runnerLocation, Q10)', () => {
  it('a leg with no person side (counter → locker) needs no location, whatever the setting', () => {
    for (const rule of [null, REFUSE, ALLOW]) {
      expect(runnerLocationDecision(rule, false, NOT_REQUIRED)).toEqual({ ok: true, alert: false });
      expect(runnerLocationDecision(rule, false, OK)).toEqual({ ok: true, alert: false });
    }
  });

  it('while the setting is unset every runner leg is refused — even with a location (plan §3.6: "runner legs refused")', () => {
    for (const geo of [OK, DENIED('no signal'), UNAVAILABLE(), NOT_REQUIRED]) {
      const d = runnerLocationDecision(null, true, geo);
      expect(d).toMatchObject({ ok: false, code: 'SETTING_NOT_SET' });
      expect(!d.ok && d.message).toMatch(/An MD must choose what happens when a runner's phone has no location/);
    }
  });

  it('with a location the leg goes ahead under either rule, without an alert', () => {
    expect(runnerLocationDecision(REFUSE, true, OK)).toEqual({ ok: true, alert: false });
    expect(runnerLocationDecision(ALLOW, true, OK)).toEqual({ ok: true, alert: false });
  });

  it('REFUSE: location turned off or no fix → refused with what to do', () => {
    for (const geo of [DENIED('permission off'), UNAVAILABLE('basement')]) {
      const d = runnerLocationDecision(REFUSE, true, geo);
      expect(d).toMatchObject({ ok: false, code: 'LOCATION_REFUSED' });
      expect(!d.ok && d.message).toMatch(/Turn on location/);
    }
  });

  it('ALLOW_WITH_REASON_AND_ALERT: a reason of at least 3 characters lets it go ahead with an OH alert; none (or too short) is refused', () => {
    expect(runnerLocationDecision(ALLOW, true, DENIED('Permission blocked by phone'))).toEqual({ ok: true, alert: true, reason: 'Permission blocked by phone' });
    expect(runnerLocationDecision(ALLOW, true, UNAVAILABLE('  lift  '))).toEqual({ ok: true, alert: true, reason: 'lift' });
    for (const reason of [null, '', '  ', 'ab']) {
      expect(runnerLocationDecision(ALLOW, true, UNAVAILABLE(reason))).toMatchObject({ ok: false, code: 'LOCATION_REASON_MISSING' });
    }
  });

  it('a runner leg sent with "not required" was never located: refused under both rules (the phone must try)', () => {
    expect(runnerLocationDecision(REFUSE, true, NOT_REQUIRED)).toMatchObject({ ok: false, code: 'LOCATION_NOT_TAKEN' });
    expect(runnerLocationDecision(ALLOW, true, NOT_REQUIRED)).toMatchObject({ ok: false, code: 'LOCATION_NOT_TAKEN' });
  });
});
