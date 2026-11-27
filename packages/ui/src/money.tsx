import { formatINR, formatINRShort, type PaiseDisplay } from '@mmgc/domain';
import { cn } from './cn';

/** Shows paise as rupees. `short` gives ₹64.83 Cr with the full amount on hover. */
export function Money({
  paise,
  short = false,
  display = 'auto',
  className,
}: {
  paise: bigint | string;
  short?: boolean;
  display?: PaiseDisplay;
  className?: string;
}) {
  let value: bigint;
  try {
    value = typeof paise === 'bigint' ? paise : BigInt(paise);
  } catch {
    return <span className={cn('tabular-nums', className)}>—</span>;
  }
  return (
    <span
      className={cn('tabular-nums', className)}
      title={short ? formatINR(value, { paise: 'always' }) : undefined}
    >
      {short ? formatINRShort(value) : formatINR(value, { paise: display })}
    </span>
  );
}
