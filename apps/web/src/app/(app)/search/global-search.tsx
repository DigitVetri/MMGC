'use client';
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Alert, Button, Card, CardHeader, EmptyState, Input } from '@mmgc/ui';
import { GLOBAL_SEARCH_EVENT, GLOBAL_SEARCH_MAX, takeGlobalSearch } from '@/lib/global-search';
import { globalSearchAction, type GlobalSearchResult } from './actions';
import { GoldLotResults } from './gold-lot-results-list';

const session = () => { try { return window.sessionStorage; } catch { return null; } };

/**
 * /search body. The text comes from the shell's box (handed over in sessionStorage) or this page's own box, and is
 * searched by POST; the URL never holds it. Results: customers (masked mobile, opens their panel) and staff.
 */
export function GlobalSearch({ canOpenStaff }: { canOpenStaff: boolean }) {
  const t = useTranslations();
  const [text, setText] = useState('');
  const [ran, setRan] = useState<string | null>(null);
  const [result, setResult] = useState<GlobalSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const statusRef = useRef<HTMLParagraphElement>(null);

  const run = useCallback((raw: string) => {
    const q = raw.trim().slice(0, GLOBAL_SEARCH_MAX);
    setText(q);
    if (q.length < 2) { setRan(null); setResult(null); setError(t('search.typeMore')); return; }
    setError(null);
    startTransition(async () => {
      const r = await globalSearchAction({ q });
      startTransition(() => {
        if (r.status === 'ok' && r.data) { setResult(r.data); setRan(q); }
        else { setResult(null); setRan(null); setError(r.status === 'error' ? r.message : t('search.typeMore')); }
      });
    });
  }, [t]);

  useEffect(() => {
    const pendingText = takeGlobalSearch(session());
    if (pendingText) run(pendingText);
    const onHandOver = () => { const q = takeGlobalSearch(session()); if (q) run(q); };
    window.addEventListener(GLOBAL_SEARCH_EVENT, onHandOver);
    return () => window.removeEventListener(GLOBAL_SEARCH_EVENT, onHandOver);
  }, [run]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); run(text); };
  const nothing = result && result.customers.length === 0 && result.staff.length === 0 && (result.lots ?? []).length === 0;

  return (
    <div className="space-y-4">
      <form method="post" role="search" onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="search-page-q">{t('search.label')}</label>
        <Input
          id="search-page-q" type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={GLOBAL_SEARCH_MAX}
          placeholder={t('search.placeholder')} className="max-w-md flex-1" autoComplete="off"
        />
        <Button type="submit" variant="secondary" disabled={pending} aria-busy={pending}>{t('search.button')}</Button>
      </form>
      <p ref={statusRef} role="status" aria-live="polite" className="text-sm text-muted">
        {pending ? t('search.searching') : ran ? t('search.resultsFor', { q: ran }) : ''}
      </p>
      {error && <Alert tone="info">{error}</Alert>}
      {nothing && <EmptyState title={t('search.noResults')} />}
      {result && result.customers.length > 0 && (
        <Card>
          <CardHeader title={t('search.customersGroup')} />
          <ul className="divide-y divide-line">
            {result.customers.map((c) => (
              <li key={c.id}>
                <Link href={`/customers?open=${c.cid}`} className="block px-4 py-3 hover:bg-sunken">
                  <span className="font-medium">{c.fullName}</span>
                  {c.nickname && <span className="text-muted"> ({c.nickname})</span>}
                  <span className="text-sm tabular-nums text-muted"> · {c.cid} · {c.branchName}{c.phoneMasked ? ` · ${c.phoneMasked}` : ''}</span>
                </Link>
              </li>
            ))}
          </ul>
          {result.customersTotal > result.customers.length && (
            <p className="border-t border-line px-4 py-3 text-sm text-muted">
              {t('search.moreCustomers', { count: result.customersTotal - result.customers.length })}{' '}
              <Link href="/customers" className="text-accent underline">{t('search.openCustomers')}</Link>
            </p>
          )}
        </Card>
      )}
      {result?.lots && result.lots.length > 0 && <GoldLotResults lots={result.lots} />}
      {result && result.staff.length > 0 && (
        <Card>
          <CardHeader title={t('search.staffGroup')} />
          <ul className="divide-y divide-line">
            {result.staff.map((s) => {
              const body = (
                <>
                  <span className="font-medium">{s.name}</span>
                  <span className="text-sm tabular-nums text-muted"> · {s.mobile} · {s.roles.map((r) => t(`roles.${r}`)).join(', ')}</span>
                </>
              );
              return (
                <li key={s.id}>
                  {canOpenStaff ? <Link href={`/admin/staff?open=${s.id}`} className="block px-4 py-3 hover:bg-sunken">{body}</Link> : <p className="px-4 py-3">{body}</p>}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
