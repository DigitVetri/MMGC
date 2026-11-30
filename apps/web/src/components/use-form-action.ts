'use client';
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';

/*
 * Why this exists: React 19 resets an uncontrolled <form> after a successful
 * `<form action={fn}>` submission, even when the action returned an error. Users
 * then lose everything they typed (e.g. a duplicate mobile number wipes the whole
 * form). This hook submits through `onSubmit` + `startTransition` instead, so the
 * form is never auto-reset; the caller decides when to clear it (form.reset()).
 *
 * Because there is no form `action`, `useFormStatus` does not work: use the
 * returned `pending` (SubmitButton / ConfirmButton accept a `pending` prop).
 *
 * `prepare(fd)` may add or change fields before the action runs (e.g. build a JSON
 * value). If it throws, the action is not called and the message is returned as
 * `clientError`.
 *
 * D3: every submit carries a hidden `idempotencyKey` (one per form mount, kept across retries after an error,
 * renewed after a success), so a double-tap or a network retry never runs the mutation twice.
 */
export function useFormAction<S>(
  action: (prev: S, formData: FormData) => Promise<S>,
  initial: S,
  opts: { prepare?: (fd: FormData) => void } = {},
): { state: S; pending: boolean; clientError: string | null; onSubmit: (e: FormEvent<HTMLFormElement>) => void } {
  const [state, setState] = useState<S>(initial);
  const [clientError, setClientError] = useState<string | null>(null);
  const stateRef = useRef<S>(initial);
  const prepareRef = useRef(opts.prepare);
  const keyRef = useRef<string | null>(null);
  useEffect(() => { prepareRef.current = opts.prepare; });
  const [pending, startTransition] = useTransition();
  const onSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      // Pass the submitter so a clicked <button name value> (e.g. Approve/Reject) is included.
      const submitter = (e.nativeEvent as SubmitEvent).submitter;
      const fd = submitter instanceof HTMLElement ? new FormData(e.currentTarget, submitter) : new FormData(e.currentTarget);
      try {
        prepareRef.current?.(fd);
      } catch (err) {
        setClientError(err instanceof Error ? err.message : String(err));
        return;
      }
      setClientError(null);
      keyRef.current ??= newIdempotencyKey();
      fd.set(IDEMPOTENCY_FIELD, keyRef.current);
      startTransition(async () => {
        const next = await action(stateRef.current, fd);
        stateRef.current = next;
        if ((next as { status?: unknown } | null)?.status === 'ok') keyRef.current = null;
        // State updates after an await are no longer inside the transition: re-enter one.
        startTransition(() => { setState(next); });
      });
    },
    [action],
  );
  return { state, pending, clientError, onSubmit };
}
