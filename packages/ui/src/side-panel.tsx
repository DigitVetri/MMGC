'use client';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from './cn';

export interface SidePanelLabels {
  close: string;
  prev: string;
  next: string;
  expand: string;
  position: (index: number, total: number) => string;
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** Detail panel that slides over a list. The list behind it never unmounts (F2). */
export function SidePanel({
  open, title, subtitle, onClose, onPrev, onNext, position, expandHref, labels, restoreFocusSelector, children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  position?: { index: number; total: number };
  expandHref?: string;
  labels: SidePanelLabels;
  /** Element to focus on close (e.g. the active row); preferred over the saved opener. */
  restoreFocusSelector?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Move focus to the heading only when the panel opens or shows a different record,
  // not on every re-render (e.g. after a save inside the panel).
  // Remember what had focus before the panel opened; give it back on close.
  const openerRef = useRef<HTMLElement | null>(null);
  const activeRowRef = useRef<string | null>(null);
  const selectorRef = useRef(restoreFocusSelector);
  selectorRef.current = restoreFocusSelector;
  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    activeRowRef.current = openerRef.current?.closest('[data-row-id]')?.getAttribute('data-row-id') ?? null;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      const target = selectorRef.current ? document.querySelector<HTMLElement>(selectorRef.current) : null;
      if (target) { target.focus(); return; }
      if (opener && opener.isConnected && opener !== document.body) { opener.focus(); return; }
      const rowId = activeRowRef.current ?? document.querySelector('[data-row-id][data-active="true"]')?.getAttribute('data-row-id');
      if (rowId) document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(rowId)}"]`)?.focus();
    };
  }, [open]);

  // Declared after the opener capture above so activeElement is still the opener here.
  useEffect(() => {
    if (open) headingRef.current?.focus();
  }, [open, title]);

  // Phones: the panel is full-screen, so stop the page behind it scrolling.
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.matchMedia?.('(max-width: 639px)').matches) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (!e.defaultPrevented) onClose(); }
      else if (e.ctrlKey || e.altKey || e.metaKey) return;
      else if (!isTyping(e.target) && e.key === 'ArrowDown' && onNext) { e.preventDefault(); onNext(); }
      else if (!isTyping(e.target) && e.key === 'ArrowUp' && onPrev) { e.preventDefault(); onPrev(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, onNext, onPrev]);

  if (!open) return null;
  const btn = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-2.5 py-1.5 text-sm text-ink sm:min-h-0 sm:min-w-0 hover:bg-sunken disabled:opacity-40';
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      className="fixed inset-0 z-40 flex flex-col border-line bg-surface shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(760px,72vw)] sm:border-l"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="truncate font-serif text-xl text-ink outline-none">
            {title}
          </h2>
          {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
        </div>
        {position && <span className="text-xs tabular-nums text-muted">{labels.position(position.index + 1, position.total)}</span>}
        <div className="flex items-center gap-1">
          <button type="button" className={btn} onClick={onPrev} disabled={!onPrev} aria-label={labels.prev}>↑</button>
          <button type="button" className={btn} onClick={onNext} disabled={!onNext} aria-label={labels.next}>↓</button>
          {expandHref && <a className={cn(btn, 'max-sm:hidden')} href={expandHref}>{labels.expand}</a>}
          <button type="button" className={btn} onClick={onClose} aria-label={labels.close}>✕</button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">{children}</div>
    </div>
  );
}
