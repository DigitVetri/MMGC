// Owner: 3a track B (Appraisal). Strict gram parser for appraisal weights (Stage 1 deferred item: parseGrams strips commas
// and spaces leniently, so "12,345" could silently become 12 kg). Re-exported from appraisal.ts.
import { WeightParseError, type Milligrams } from './weight';

/** The largest weight a jewels/gold_lots integer column holds (int4), in mg. */
export const MAX_WEIGHT_MG = 2_147_483_647;

const STRICT_RE = /^(\d+)(?:\.(\d{1,3}))?$/;

/**
 * "12.345" (grams, up to 3 decimals; an optional trailing "g") → 12345 mg. Unlike parseGrams it never strips commas or
 * inner spaces: "12,345" is refused (it could mean 12.345 g or 12 kg), as are signs, exponents and a bare "." part.
 */
export function parseGramsStrict(input: string): Milligrams {
  const cleaned = input.trim().replace(/\s*g$/i, '');
  if (cleaned === '') throw new WeightParseError(input, 'Enter the weight in grams, like 12.345');
  if (cleaned.includes(',')) throw new WeightParseError(input, 'Use a dot for decimals, not a comma, like 12.345');
  const m = STRICT_RE.exec(cleaned);
  if (!m) throw new WeightParseError(input, 'Enter grams like 12.345 (digits and up to 3 decimals)');
  const mg = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0') || '0');
  if (!Number.isSafeInteger(mg) || mg > MAX_WEIGHT_MG) throw new WeightParseError(input, 'This weight is too large. Check the figure');
  return mg;
}
