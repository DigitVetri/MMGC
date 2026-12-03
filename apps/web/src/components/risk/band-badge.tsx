// Stage 6 · A: a risk band as a badge — the colour climbs with the band (the top band is severe, the one below danger).
import { Badge, type BadgeTone } from '@mmgc/ui';

export function bandTone(band: number, bandCount: number): BadgeTone {
  if (band <= 0) return 'ok';
  if (band >= bandCount - 1) return 'severe';
  return band >= bandCount - 2 ? 'danger' : 'warn';
}

export function BandBadge({ band, labels }: { band: number | null; labels: readonly string[] | null }) {
  if (band === null || !labels) return <Badge tone="neutral">—</Badge>;
  return <Badge tone={bandTone(band, labels.length)}>{labels[band] ?? String(band + 1)}</Badge>;
}
