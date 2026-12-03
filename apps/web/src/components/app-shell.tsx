'use client';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlarmClock, Archive, Bot, CalendarClock, FileCheck, Receipt, ShoppingCart, TrendingUp, BookOpenText, Building2, ClipboardCheck, ClipboardList, Coins, Contact, FileText, Gem, HandCoins, Handshake, Inbox, Lock, MapPin, Menu,
  MessageSquareWarning, Package, Percent, PieChart, ScrollText, Search, Settings, ShieldCheck, Truck, Upload, UserRound, Users, Vault, Wallet, Workflow, X,
  ArrowLeftRight, Banknote, History, Landmark, Lightbulb, TriangleAlert,
} from 'lucide-react';
import { cn } from '@mmgc/ui';
import { GLOBAL_SEARCH_EVENT, stashGlobalSearch } from '@/lib/global-search';
import type { IconName } from '@/nav';
import { SignOutForm } from './sign-out';
import { ThemeToggle } from './theme-toggle';

const ICONS = {
  inbox: Inbox, search: Search, coins: Coins, users: Users, building: Building2,
  percent: Percent, settings: Settings, scroll: ScrollText,
  contact: Contact, complaint: MessageSquareWarning, handshake: Handshake, upload: Upload,
  loan: HandCoins, approval: ClipboardCheck, wallet: Wallet, ledger: BookOpenText, workflow: Workflow, template: FileText, gem: Gem,
  vault: Vault, package: Package, chart: PieChart, audit: ClipboardList, lock: Lock, shield: ShieldCheck, truck: Truck, mapPin: MapPin, archive: Archive,
  receipt: Receipt, cart: ShoppingCart, trendUp: TrendingUp, calendar: CalendarClock, alarm: AlarmClock, bot: Bot, fileCheck: FileCheck,
  switch: ArrowLeftRight, landmark: Landmark, risk: TriangleAlert, banknote: Banknote, lightbulb: Lightbulb, history: History,
} satisfies Record<IconName, unknown>;

export interface ShellNavItem {
  href: string;
  label: string;
  icon: IconName;
  section: 'work' | 'takeovers' | 'custody' | 'funding' | 'manage';
}

export interface ShellLabels {
  work: string;
  /** Stage 5: "Takeovers". */
  takeovers: string;
  /** Stage 4: "Gold & custody". */
  custody: string;
  funding: string;
  manage: string;
  search: string;
  searchLabel: string;
  menu: string;
  menuTitle: string;
  closeMenu: string;
  signOut: string;
  theme: string;
  account: string;
  skip: string;
  main: string;
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

export function AppShell({
  user,
  nav,
  labels,
  children,
}: {
  user: { name: string; roles: string };
  nav: ShellNavItem[];
  labels: ShellLabels;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const onGlobalSearch = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const input = searchRef.current;
    let session: Storage | null = null;
    try { session = window.sessionStorage; } catch { /* blocked */ }
    if (!input || !stashGlobalSearch(session, input.value)) return;
    input.value = '';
    input.blur();
    if (pathname === '/search') window.dispatchEvent(new Event(GLOBAL_SEARCH_EVENT));
    else router.push('/search');
  };
  const [drawer, setDrawer] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  // Close the drawer whenever the route changes.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setDrawer(false);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !isTyping(e.target)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') setDrawer(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Focus moves into the drawer on open and back to the menu button on close.
  useEffect(() => {
    if (drawer) {
      drawerRef.current?.querySelector<HTMLElement>('button, a[href]')?.focus();
    } else if (wasOpen.current) {
      menuBtnRef.current?.focus();
    }
    wasOpen.current = drawer;
  }, [drawer]);

  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const f = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'),
    );
    if (f.length === 0) return;
    const first = f[0]!;
    const last = f[f.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !e.currentTarget.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !e.currentTarget.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  // The most specific item wins (Stage 4: /custody and /custody/lots both match /custody/lots/…; only one is current).
  const matches = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
  const activeHref = nav.filter((i) => matches(i.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const isActive = (href: string) => href === activeHref;

  const navList = (
    <nav aria-label={labels.main} className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
      {(['work', 'takeovers', 'custody', 'funding', 'manage'] as const).map((section) => {
        const items = nav.filter((i) => i.section === section);
        if (items.length === 0) return null;
        return (
          <div key={section}>
            <p className="px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-muted">
              {labels[section]}
            </p>
            <ul className="space-y-1">
              {items.map((i) => {
                const Icon = ICONS[i.icon];
                const active = isActive(i.href);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm',
                        active ? 'bg-navy-soft font-semibold text-navy' : 'text-ink hover:bg-surface',
                      )}
                    >
                      <Icon className="size-4" aria-hidden />
                      {i.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );

  const footer = (
    <div className="space-y-1 border-t border-line p-3">
      <div className="px-3 pb-2">
        <p className="text-sm font-semibold text-ink">{user.name}</p>
        <p className="text-xs text-muted">{user.roles}</p>
      </div>
      <Link href="/account" className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink hover:bg-surface">
        <UserRound className="size-4" aria-hidden />
        {labels.account}
      </Link>
      <ThemeToggle label={labels.theme} />
      <SignOutForm label={labels.signOut} />
    </div>
  );

  const brand = (
    <Link href="/" className="flex items-center gap-3 px-6 py-5">
      <Image src="/brand/mmgc-mark-64.png" alt="" width={32} height={32} />
      <span className="font-serif text-lg text-ink">MMGC-360</span>
    </Link>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">
        {labels.skip}
      </a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-sunken lg:flex">
        {brand}
        {navList}
        {footer}
      </aside>

      {drawer && (
        <div
          ref={drawerRef}
          id="mobile-drawer"
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={labels.menuTitle}
          onKeyDown={trapTab}
        >
          <div className="absolute inset-0 bg-ink/40" onClick={() => setDrawer(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-sunken shadow-xl">
            <div className="flex items-center justify-between pr-3">
              {brand}
              <button type="button" onClick={() => setDrawer(false)} aria-label={labels.closeMenu} className="rounded-lg p-2 hover:bg-surface">
                <X className="size-5" aria-hidden />
              </button>
            </div>
            {navList}
            {footer}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-canvas/95 px-4 py-3 backdrop-blur lg:px-8">
          <button
            ref={menuBtnRef}
            type="button"
            className="rounded-lg p-2 hover:bg-sunken lg:hidden"
            aria-label={labels.menu}
            aria-expanded={drawer}
            aria-controls="mobile-drawer"
            onClick={() => setDrawer(true)}
          >
            <Menu className="size-5" aria-hidden />
          </button>
          {/* Search text is handed to /search in sessionStorage and searched by POST: never in a URL (spec §2.8). */}
          <form method="post" role="search" className="max-w-xl flex-1" onSubmit={onGlobalSearch}>
            <label className="sr-only" htmlFor="global-search">{labels.searchLabel}</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                ref={searchRef}
                id="global-search"
                name="q"
                type="search"
                enterKeyHint="search"
                placeholder={labels.search}
                className="h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-sm text-ink placeholder:text-muted"
              />
            </div>
          </form>
        </header>
        <main id="main" className="flex-1 px-4 py-6 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
