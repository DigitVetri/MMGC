// Owner: 3a track E. Amounts in words, Indian system (thousand, lakh, crore), as printed on agreements and receipts.

const ONES = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
] as const;
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'] as const;

/** 1..99 */
function belowHundred(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 === 0 ? t : `${t} ${ONES[n % 10]!}`;
}

/** 1..99_99_999 (below one crore). */
function belowCrore(n: number): string[] {
  const out: string[] = [];
  const lakh = Math.floor(n / 100_000);
  const thousand = Math.floor(n / 1000) % 100;
  const hundred = Math.floor(n / 100) % 10;
  const rest = n % 100;
  if (lakh) out.push(belowHundred(lakh), 'Lakh');
  if (thousand) out.push(belowHundred(thousand), 'Thousand');
  if (hundred) out.push(ONES[hundred]!, 'Hundred');
  if (rest) out.push(belowHundred(rest));
  return out;
}

const CRORE = 10_000_000n;

/**
 * A whole number in Indian words: 2,81,000 → "Two Lakh Eighty One Thousand"; 1,23,45,678 → "One Crore Twenty Three
 * Lakh …". Beyond 99 crore the crore count is itself written in Indian words ("One Lakh Crore").
 */
export function indianNumberWords(n: bigint): string {
  if (n < 0n) throw new RangeError('Amounts in words must not be negative');
  if (n === 0n) return 'Zero';
  const words: string[] = [];
  const crores = n / CRORE;
  const rest = Number(n % CRORE);
  if (crores > 0n) words.push(indianNumberWords(crores), 'Crore');
  if (rest > 0) words.push(...belowCrore(rest));
  return words.join(' ');
}

/** Paise in words as on an Indian cheque or receipt: "Rupees Two Lakh Eighty One Thousand and Fifty Paise Only". */
export function amountInWords(paise: bigint): string {
  if (paise < 0n) throw new RangeError('Amounts in words must not be negative');
  const rupees = paise / 100n;
  const p = paise % 100n;
  if (p === 0n) return `Rupees ${indianNumberWords(rupees)} Only`;
  const paiseWords = `${indianNumberWords(p)} Paise`;
  if (rupees === 0n) return `${paiseWords} Only`;
  return `Rupees ${indianNumberWords(rupees)} and ${paiseWords} Only`;
}
