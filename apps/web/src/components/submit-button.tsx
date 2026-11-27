'use client';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

export function SubmitButton({
  children,
  pendingText,
  variant = 'primary',
  className,
}: {
  children: React.ReactNode;
  pendingText?: string;
  variant?: ButtonVariant;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending} className={className} aria-busy={pending}>
      {pending && pendingText ? pendingText : children}
    </Button>
  );
}
