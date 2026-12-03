import type { ReactNode } from 'react';
import { cn } from './cn';

export type BadgeTone = 'neutral' | 'navy' | 'gold' | 'ok' | 'warn' | 'danger' | 'severe';
const tones: Record<BadgeTone, string> = {
  neutral: 'bg-sunken text-muted',
  navy: 'bg-navy-soft text-navy',
  gold: 'bg-gold-soft text-gold-ink',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn-ink',
  danger: 'bg-danger-soft text-danger',
  /** Solid fill, for the most serious state (the High critical LTV band). */
  severe: 'bg-severe text-on-severe',
};

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>
      {children}
    </span>
  );
}
