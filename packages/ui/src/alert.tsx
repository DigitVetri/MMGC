import type { ReactNode } from 'react';
import { cn } from './cn';

const tones = {
  ok: 'border-ok/30 bg-ok-soft text-ok',
  danger: 'border-danger/30 bg-danger-soft text-danger',
  warn: 'border-warn/40 bg-warn-soft text-warn-ink',
  info: 'border-accent/30 bg-navy-soft text-navy',
} as const;

export function Alert({ tone = 'info', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-lg border px-3 py-2 text-sm', tones[tone])}
    >
      {children}
    </div>
  );
}
