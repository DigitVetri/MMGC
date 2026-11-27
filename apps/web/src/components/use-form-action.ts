'use client';
import { useCallback, useRef, useState, useTransition, type FormEvent } from 'react';

/*
 * Why this exists: React 19 resets an uncontrolled <form> after a successful
 * `<form action={fn}>` submission, even when the action returned an error. Users
 * then lose everything they typed (e.g. a duplicate mobile number wipes the whole
 * form). This hook submits through `onSubmit` + `startTransition` instead, so the
 * form is never auto-reset; the caller decides when to clear it (form.reset()).
 *
 * Because there is no form `action`, `useFormStatus` does not work: use the
 * returned `pending` (SubmitButton / ConfirmButton accept a `pending` prop).
 */
export function useFormAction<S>(
  action: (prev: S, formData: FormData) => Promise<S>,
  initial: S,
): { state: S; pending: boolean; onSubmit: (e: FormEvent<HTMLFormElement>) => void } {
  const [state, setState] = useState<S>(initial);
  const stateRef = useRef<S>(initial);
  const [pending, startTransition] = useTransition();
  const onSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      startTransition(async () => {
        const next = await action(stateRef.current, fd);
        stateRef.current = next;
        setState(next);
      });
    },
    [action],
  );
  return { state, pending, onSubmit };
}
