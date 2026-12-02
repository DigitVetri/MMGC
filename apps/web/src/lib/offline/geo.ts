// Owner: Stage 4 track C. The phone's location for a runner step (lat, lng, accuracy), or why there is none. How long to
// wait for a fix is an operational choice of the app (not an MMGC rule): after it the step says "no location" and the
// MD's custody.runnerLocation rule decides (REFUSE, or a reason + an OH alert).

export type PhoneGeo =
  | { status: 'OK'; lat: number; lng: number; accuracyM: number | null }
  | { status: 'DENIED' | 'UNAVAILABLE' };

/** How long the phone looks for a fix before it reports "no location". */
export const GEO_TIMEOUT_MS = 15_000;

/** The current position; never throws (permission off → DENIED; no fix, no API or a timeout → UNAVAILABLE). */
export function currentPosition(geo: Geolocation | undefined = typeof navigator === 'undefined' ? undefined : navigator.geolocation): Promise<PhoneGeo> {
  if (!geo) return Promise.resolve({ status: 'UNAVAILABLE' });
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      (p) => resolve({
        status: 'OK', lat: p.coords.latitude, lng: p.coords.longitude,
        accuracyM: Number.isFinite(p.coords.accuracy) ? Math.round(p.coords.accuracy) : null,
      }),
      (e) => resolve({ status: e.code === 1 ? 'DENIED' : 'UNAVAILABLE' }),
      { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 },
    );
  });
}

/** The geo the server takes: the fix, or the status with the runner's reason (trimmed; null when none). */
export function geoInput(g: PhoneGeo, reason: string): Record<string, unknown> {
  if (g.status === 'OK') return { status: 'OK', lat: g.lat, lng: g.lng, accuracyM: g.accuracyM };
  const r = reason.trim();
  return { status: g.status, reason: r ? r.slice(0, 300) : null };
}
