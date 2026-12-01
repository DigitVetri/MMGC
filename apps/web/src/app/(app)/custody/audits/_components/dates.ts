// Owner: Stage 4 track B. IST dates as the custody screens show them: "1 Dec 2026", "1 Dec 2026, 14:30".
import { todayIST } from '@mmgc/domain';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_MS = 330 * 60_000;

export function istDay(at: Date): string {
  const [y, m, d] = todayIST(at).split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export function istDayTime(at: Date): string {
  const ist = new Date(at.getTime() + IST_MS);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${istDay(at)}, ${hh}:${mm}`;
}
