'use client';
import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

/** Two-step submit: first click arms, second click submits. Replaces browser confirm(). */
export function ConfirmButton({
  label, confirmLabel, cancelLabel, variant = 'danger', name, value,
}: {
  label: string;
  confirmLabel: string;
  cancelLabel: string;
  variant?: ButtonVariant;
  name?: string;
  value?: string;
}) {
  const [armed, setArmed] = useState(false);
  const { pending } = useFormStatus();
  if (!armed) {
    return (
      <Button variant="secondary" onClick={() => setArmed(true)}>
        {label}
      </Button>
    );
  }
  return (
    <span className="inline-flex gap-2">
      <Button type="submit" variant={variant} disabled={pending} name={name} value={value}>{confirmLabel}</Button>
      <Button variant="ghost" onClick={() => setArmed(false)}>{cancelLabel}</Button>
    </span>
  );
}
