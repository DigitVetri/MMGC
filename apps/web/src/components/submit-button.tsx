'use client';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

export function SubmitButton({
  children,
  pendingText,
  variant = 'primary',
  className,
  pending: pendingProp,
}: {
  children: React.ReactNode;
  pendingText?: string;
  variant?: ButtonVariant;
  className?: string;
  /** Overrides useFormStatus (needed when the form uses onSubmit, see useFormAction). */
  pending?: boolean;
}) {
  const status = useFormStatus();
  const pending = pendingProp ?? status.pending;
  return (
    <Button type="submit" variant={variant} disabled={pending} className={className} aria-busy={pending}>
      {pending && pendingText ? pendingText : children}
    </Button>
  );
}
