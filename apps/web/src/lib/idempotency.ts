/** Hidden field carrying the D3 idempotency key; must equal @mmgc/platform IDEMPOTENCY_KEY_FIELD (tested). */
export const IDEMPOTENCY_FIELD = 'idempotencyKey';

/** A fresh key per form mount / after each success. */
export const newIdempotencyKey = () => crypto.randomUUID();
