/** Words dropped before comparing names (titles, not part of the person's name). */
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'smt', 'sri', 'shri', 'sree', 'thiru', 'thirumathi', 'tmt', 'selvi', 'dr', 'late']);

/** A name in comparable form: lower case, punctuation and titles removed, single spaces. Keeps Tamil script. */
export function normaliseName(input: string): string {
  return input
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '' && !HONORIFICS.has(w))
    .join(' ');
}

/** Score at or above which two names are treated as "very similar" (duplicate warning, document name match). */
export const NAME_MATCH_THRESHOLD = 0.85;

function jaro(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;
  const range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const ma = new Array<boolean>(la).fill(false);
  const mb = new Array<boolean>(lb).fill(false);
  let matches = 0;
  for (let i = 0; i < la; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(lb, i + range + 1); j++) {
      if (mb[j] || a[i] !== b[j]) continue;
      ma[i] = true;
      mb[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < la; i++) {
    if (!ma[i]) continue;
    while (!mb[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  return (matches / la + matches / lb + (matches - t / 2) / matches) / 3;
}

function jaroWinkler(a: string, b: string): number {
  const j = jaro(a, b);
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  return j + prefix * 0.1 * (1 - j);
}

/** How well one word matches another: an initial matches any word starting with that letter. */
function wordScore(x: string, y: string): number {
  if (x.length === 1 || y.length === 1) return x[0] === y[0] ? 1 : 0;
  const s = jaroWinkler(x, y);
  // Unrelated words still share some letters by chance; below this they count as no match at all.
  return s < WORD_FLOOR ? 0 : s;
}

const WORD_FLOOR = 0.75;

/** Best one-to-one pairing of the shorter word list against the longer one (greedy on score), weighted by word length. */
function tokenScore(short: string[], long: string[]): number {
  const used = new Set<number>();
  let total = 0;
  let weight = 0;
  for (const w of [...short].sort((p, q) => q.length - p.length)) {
    let best = 0;
    let bestIdx = -1;
    long.forEach((v, i) => {
      if (used.has(i)) return;
      const s = wordScore(w, v);
      if (s > best) { best = s; bestIdx = i; }
    });
    if (bestIdx >= 0) used.add(bestIdx);
    const wt = w.length === 1 ? 1 : 2;
    total += best * wt;
    weight += wt;
  }
  return weight === 0 ? 0 : total / weight;
}

/**
 * 0..1 similarity of two personal names, tolerant of word order, initials ("R Kumar" ~ "Kumar Ramasamy"),
 * titles and small spelling differences ("Lakshmi" ~ "Laxmi"). Symmetric. Rounded to 2 decimals.
 */
export function nameSimilarity(a: string, b: string): number {
  const na = normaliseName(a);
  const nb = normaliseName(b);
  if (na === '' || nb === '') return 0;
  const ta = na.split(' ');
  const tb = nb.split(' ');
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // Extra unmatched words in the longer name cost a little (a middle name or surname may be missing on one document).
  const s = tokenScore(short, long) * (1 - 0.05 * (long.length - short.length));
  return Math.round(Math.min(1, Math.max(0, s)) * 100) / 100;
}
