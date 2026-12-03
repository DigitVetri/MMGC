// Owner: Stage 5 track B (home slot; Stage 6 moves it onto the management dashboard). Money at risk: total, count, age
// groups (DV 5.113) — each figure opens the list. Shown to moneyAtRisk.view holders; renders nothing until B lands.
import { can, type Actor } from '@mmgc/platform';

export async function MoneyAtRiskCard({ actor }: { actor: Actor }) {
  if (!can(actor, 'moneyAtRisk.view')) return null;
  return null;
}
