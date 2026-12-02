// Owner: Stage 4 track D. Turns the gold position into what the screen shows: translated line labels, grams and
// rupees as text, and the drill-down id of every number ("<section>.<key>") ↔ the positionLots query behind it.
import { formatGrams, formatINR, isUuid, GOLD_LOT_STATUSES, type GoldLotStatus } from '@mmgc/domain';
import type { GoldPositionDetail, PositionTotalsRowDetail } from '@mmgc/custody';

export const SECTIONS = ['loc', 'con', 'pur', 'sta', 'frz', 'tot'] as const;
export type Section = (typeof SECTIONS)[number];

/** The goldPosition.json word of a section (its heading under `sections.`, its table caption under `captions.`). */
const SECTION_MESSAGE = { loc: 'location', con: 'concern', pur: 'purity', sta: 'status', frz: 'other' } as const;
export const sectionMessageKey = <S extends Exclude<Section, 'tot'>>(s: S): (typeof SECTION_MESSAGE)[S] => SECTION_MESSAGE[s];

/** "1,234.567 g"; a negative part (a corrected weight) keeps its sign. */
export const gramsText = (mg: number): string => (mg < 0 ? `−${formatGrams(-mg)}` : formatGrams(mg));
export const rupeesText = (paise: bigint): string => formatINR(paise, { paise: 'always' });

/** Message key of a fixed line ("STATUS:UNDER_LOAN" → "fixed.STATUS_UNDER_LOAN"), or null for a data line (a locker, a concern…). */
export const FIXED_KEYS = new Set([
  'TOTAL', 'TRANSIT', 'INSTITUTION', 'OTHER:CUSTOMER', 'FROZEN', 'OWNER:STOCK', 'OWNER:PLEDGE', 'NO_OPEN_LOAN', 'PURITY:UNSPLIT',
  'STATUS:UNDER_LOAN', 'STATUS:PLEDGED_OUT', 'STATUS:FOR_SALE', 'STATUS:IN_TRANSIT', 'STATUS:RELEASED',
]);
export const fixedMessageKey = (key: string): string | null => (FIXED_KEYS.has(key) ? `fixed.${key.replace(':', '_')}` : null);

export interface LineView {
  /** The drill-down id: "<section>.<key>". */
  id: string;
  label: string;
  count: number;
  net: string;
  /** Rupees, or null when the line has no value. */
  value: string | null;
  /** When some lots have no value: the valued part in rupees (a lower bound — "at least"), and how many lots are not valued. */
  partial: { atLeast: string; unvalued: number } | null;
}

/** The valued part of a row whose full value is unknown (null when it has a value, or when nothing in it could be valued). */
export const partialOf = (r: Pick<PositionTotalsRowDetail, 'valuePaise' | 'valuedPaise' | 'unvaluedCount'>): LineView['partial'] =>
  r.valuePaise === null && r.unvaluedCount > 0 && r.valuedPaise > 0n ? { atLeast: rupeesText(r.valuedPaise), unvalued: r.unvaluedCount } : null;

export interface PositionView {
  total: LineView;
  sections: { section: Exclude<Section, 'tot'>; lines: LineView[] }[];
}

export function positionView(p: GoldPositionDetail, labelOf: (r: PositionTotalsRowDetail) => string): PositionView {
  const line = (section: Section, r: PositionTotalsRowDetail): LineView => ({
    id: `${section}.${r.key}`, label: labelOf(r), count: r.count, net: gramsText(r.netMg), value: r.valuePaise === null ? null : rupeesText(r.valuePaise),
    partial: partialOf(r),
  });
  return {
    total: line('tot', p.total),
    sections: [
      { section: 'loc', lines: [...p.byLocation, p.inTransit, p.institutions].map((r) => line('loc', r)) },
      { section: 'con', lines: p.byConcern.map((r) => line('con', r)) },
      { section: 'pur', lines: p.byPurity.map((r) => line('pur', r)) },
      { section: 'sta', lines: p.byStatus.map((r) => line('sta', r)) },
      { section: 'frz', lines: [line('frz', p.frozen)] },
    ],
  };
}

/** The positionLots filter behind a drill-down id; null when the id is not one of ours. */
export function drillQuery(open: string): Record<string, unknown> | null {
  const dot = open.indexOf('.');
  if (dot < 0) return null;
  const section = open.slice(0, dot);
  const key = open.slice(dot + 1);
  if (key.length > 60) return null;
  switch (section) {
    case 'tot': return key === 'TOTAL' ? {} : null;
    case 'frz': return key === 'FROZEN' ? { frozen: true } : null;
    case 'loc': {
      if (key === 'TRANSIT' || key === 'INSTITUTION' || key === 'OTHER:CUSTOMER') return { place: key };
      return key.startsWith('LOCATION:') && isUuid(key.slice(9)) ? { place: key } : null;
    }
    case 'con': {
      if (key === 'OWNER:STOCK') return { concernGroup: 'STOCK' };
      if (key === 'OWNER:PLEDGE') return { concernGroup: 'PLEDGE' };
      if (key === 'NO_OPEN_LOAN') return { concernGroup: 'NO_OPEN_LOAN' };
      return key.startsWith('CONCERN:') && isUuid(key.slice(8)) ? { concernId: key.slice(8) } : null;
    }
    case 'pur': {
      if (key === 'PURITY:UNSPLIT') return { purityUnsplit: true };
      const m = /^PURITY:([1-9]\d{0,2})$/.exec(key);
      return m ? { purityPpt: Number(m[1]) } : null;
    }
    case 'sta': {
      const s = key.startsWith('STATUS:') ? key.slice(7) : '';
      return (GOLD_LOT_STATUSES as readonly string[]).includes(s) ? { status: s as GoldLotStatus } : null;
    }
    default: return null;
  }
}
