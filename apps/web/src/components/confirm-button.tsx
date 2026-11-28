'use client';
import { useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

/**
 * Two-step submit: first click arms, second click submits. Replaces browser confirm().
 * Armed state is local, so a ConfirmButton rendered inside a side panel MUST be given
 * `resetKey` (the record id) so it disarms when the panel moves to another record.
 */
export function ConfirmButton({
  label, confirmLabel, cancelLabel, variant = 'danger', name, value, resetKey, pending: pendingProp, ariaLabel,
}: {
  label: string;
  confirmLabel: string;
  cancelLabel: string;
  variant?: ButtonVariant;
  name?: string;
  value?: string;
  resetKey?: string | number | null;
  /** Overrides useFormStatus (needed when the form uses onSubmit, see useFormAction). */
  pending?: boolean;
  /** Accessible name for the arming button and group when several look alike (e.g. include the item name). */
  ariaLabel?: string;
}) {
  const [armed, setArmed] = useState(false);
  const status = useFormStatus();
  const pending = pendingProp ?? status.pending;
  const groupRef = useRef<HTMLSpanElement>(null);
  const wasPending = useRef(false);
  const restoreFocus = useRef(false);
  const cancel = () => { restoreFocus.current = true; setArmed(false); };

  // Disarm when the record changes (adjust state during render, per React docs).
  const [prevKey, setPrevKey] = useState(resetKey);
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setArmed(false);
  }

  // Disarm once a submit completes.
  useEffect(() => {
    if (wasPending.current && !pending) setArmed(false);
    wasPending.current = pending;
  }, [pending]);

  useEffect(() => {
    if (armed) groupRef.current?.querySelector<HTMLElement>('button[type="submit"]')?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      groupRef.current?.querySelector<HTMLElement>('button')?.focus();
    }
  }, [armed]);

  if (!armed) {
    return (
      // Distinct keys: the arming click must not be able to flip this same DOM button to type="submit"
      // and submit the form as its default action.
      <span key="idle" ref={groupRef} className="contents">
        <Button key="arm" variant="secondary" aria-label={ariaLabel} onClick={() => setArmed(true)}>
          {label}
        </Button>
      </span>
    );
  }
  return (
    <span
      key="armed"
      ref={groupRef}
      role="group"
      aria-label={ariaLabel ?? label}
      className="inline-flex gap-2"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // Disarm only; keep Escape from also closing an enclosing SidePanel.
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }}
    >
      <Button key="confirm" type="submit" variant={variant} disabled={pending} name={name} value={value}>{confirmLabel}</Button>
      <Button variant="ghost" onClick={cancel}>{cancelLabel}</Button>
    </span>
  );
}
