export type ActionState<T = unknown> =
  | { status: 'idle' }
  | { status: 'ok'; message?: string; data?: T }
  | { status: 'error'; message: string; fieldErrors?: Record<string, string> };

export const IDLE = { status: 'idle' } as const satisfies ActionState<never>;
