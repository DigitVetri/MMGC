// Owner: Stage 4 track D. An interim guard for the pg 9 hazard in a reader D does not own (review I3).
// deriveLoanBalances (customers/loan-balances.ts, the one balance reader) sends two selects with Promise.all. Inside a
// transaction `db` is ONE pg connection — the daily check's own transaction, or C's receipt transaction for the pickup
// check — so the two would overlap on one client: a deprecation warning on pg 8, an error on pg 9 (which would turn every
// pickup check into "the check failed"). Until its owner reads one query after another (requested in
// d-position-report.md, contract §11), D hands it this view of the same `db`: every query it builds is sent only after
// the previous one has finished, in the order they are awaited. Nothing else changes (same connection, same
// transaction, same results). Remove it once deriveLoanBalances is sequential; d-one-connection.test.ts guards both.
import type { DbOrTx } from '@mmgc/db';

type Settle = (value: unknown) => unknown;
type Then = (this: unknown, ok: Settle, ko: Settle) => unknown;

export function oneQueryAtATime<T extends DbOrTx>(db: T): T {
  let tail: Promise<unknown> = Promise.resolve();
  const wrap = <O extends object>(target: O): O =>
    new Proxy(target, {
      get(t, prop) {
        const v: unknown = Reflect.get(t, prop, t);
        if (typeof v !== 'function') return v;
        if (prop === 'then') {
          // Awaiting a query builder: start it only when the one before has settled.
          return (ok?: Settle, ko?: Settle) => {
            const run = tail.then(() => new Promise((res, rej) => { (v as Then).call(t, res, rej); }));
            tail = run.catch(() => undefined);
            return run.then(ok, ko);
          };
        }
        // Builder steps (select → from → where → orderBy) return builders: keep them in the queue too.
        return (...args: unknown[]) => {
          const r: unknown = (v as (...a: unknown[]) => unknown).apply(t, args);
          return r !== null && typeof r === 'object' ? wrap(r) : r;
        };
      },
    });
  return wrap(db);
}
