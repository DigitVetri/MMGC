# Stage 1C — Web App: Design System, Sign-in, Shell, Lists & Admin Screens — Implementation Plan

> **Superseded in part (1 Dec 2026, product owner):** the running `#` column (F1) described below was removed from every list; the back/side-panel behaviour (F2) stays. See `docs/decisions-2026-11-28-later-stages.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the MMGC-360 web app on top of the 1B services. It covers:
- the Sovereign Light design system with a dark mode
- sign-in with PIN and 2FA
- forced PIN change and 2FA setup
- the app shell with permission-filtered navigation and `/` search
- the "My actions" home page
- the dense list and side-panel pattern, which fixes client feedback F1/F2
- admin screens: staff, branches and concerns, settings, schemes, gold rates, audit log
- search

Everything is driven by Playwright end-to-end tests.

**Architecture:**
- **Framework:** Next.js 16 App Router, with React server components for data and small client components for interaction.
- **Mutations:** server actions call the 1B services through `runAction`, which turns `DomainError`s into form state.
- **Auth gate:** `requireUser()` in server components and actions. There is no middleware.
- **Text:** every user-facing string lives in `apps/web/messages/en.json` (next-intl), so Tamil can be added later.
- **Shared UI:** components that don't depend on any framework live in `@mmgc/ui`.

**Tech Stack:** Next.js 16, React 19, Tailwind CSS 4, next-intl 4, @tanstack/react-table 8, lucide-react, qrcode, Playwright, @testing-library/react + jsdom (for `@mmgc/ui` unit tests).

**Prerequisite:** Stages 1A and 1B are complete and their tests are green.

## Global Constraints

Same as 1A/1B. In addition:

**Text and language**
- No hard-coded user-facing text in components. Use `useTranslations` / `getTranslations` with keys from `messages/en.json`.

**Look and feel**
- Sovereign Light design tokens (Task 12):
  - Primary action: navy `#1E3A5F`
  - Accent: blue `#2F6FBF`
  - Gold: `#B8892B`
  - Canvas: ivory `#F7F5F0`
- Every screen has light and dark mode.
- All numbers use tabular figures.

**Browser behaviour**
- Never use browser `alert`/`confirm`/`prompt`. Use two-step buttons or in-page confirmation.

**Layout and accessibility**
- Phones (<640 px): tables render as cards and touch targets are at least 44 px.
- Desktop: the customer/staff detail opens in a side panel.

**Lists**
- Every list shows a running `#` for the current view (F1).
- The panel and the sort state live in the URL (`?open=`, `?sort=`).
- Opening the panel pushes a history entry, so Back closes it without losing the list position (F2).

**Server code**
- Server-only modules import `'server-only'`.
- Read env vars lazily (never at import time) so `next build` works without a database.

---

## File map (this part)

```
packages/ui/       package.json tsconfig.json vitest.config.ts
  src/index.ts cn.ts button.tsx input.tsx field.tsx card.tsx badge.tsx page-header.tsx
  src/money.tsx empty-state.tsx alert.tsx table-meta.ts data-table.tsx side-panel.tsx
  src/*.test.tsx
apps/web/          package.json tsconfig.json next.config.ts postcss.config.mjs vitest.config.ts playwright.config.ts
  messages/en.json
  public/brand/    mmgc-mark-{64,192,512}.png  mmgc-logo.png
  src/i18n/request.ts
  src/lib/action-state.ts           ActionState type + IDLE (client-safe)
  src/lib/sort.ts                   ?sort= <-> SortingState
  src/server/env.ts db.ts request.ts session.ts action.ts
  src/components/app-shell.tsx theme-toggle.tsx use-list-panel.ts submit-button.tsx confirm-button.tsx
  src/nav.ts  src/nav.test.ts
  src/app/layout.tsx globals.css manifest.ts api/health/route.ts
  src/app/(auth)/login/{page,login-form,actions}.tsx|ts
  src/app/(auth)/login/2fa/{page,mfa-form}.tsx
  src/app/(auth)/account/{actions.ts, pin/page.tsx, pin/pin-form.tsx, 2fa/page.tsx, 2fa/totp-setup.tsx}
  src/app/(app)/layout.tsx page.tsx
  src/app/(app)/search/page.tsx
  src/app/(app)/admin/staff/{page,staff-list,staff-forms,actions}.tsx|ts
  src/app/(app)/admin/org/{page,org-forms,actions}.tsx|ts
  src/app/(app)/admin/settings/{page,settings-forms,actions}.tsx|ts
  src/app/(app)/admin/schemes/{page,scheme-list,scheme-form,actions}.tsx|ts
  src/app/(app)/admin/gold-rates/{page,rate-forms,actions}.tsx|ts
  src/app/(app)/admin/audit/page.tsx
  e2e/env.ts fixtures.ts reset-db.ts helpers.ts
  e2e/auth.spec.ts staff.spec.ts settings.spec.ts gold-rates.spec.ts
packages/modules/platform/src/seed-dev.ts      (dev bootstrap: first MD)
```

---

### Task 12: `@mmgc/ui` primitives, Next.js app scaffold, design tokens, i18n, health check

**Files:**
- Create: everything under `packages/ui/` except `data-table.tsx` and `side-panel.tsx` (those are Task 14)
- Create:
  - `apps/web/package.json`
  - `apps/web/tsconfig.json`
  - `apps/web/next.config.ts`
  - `apps/web/postcss.config.mjs`
  - `apps/web/vitest.config.ts`
  - `apps/web/messages/en.json`
  - `apps/web/src/i18n/request.ts`
  - `apps/web/src/app/{layout.tsx,globals.css,manifest.ts,api/health/route.ts}`
  - `apps/web/src/server/{env.ts,db.ts}`
  - `apps/web/public/brand/*`
- Test: `packages/ui/src/money.test.tsx`

**Interfaces:**
- Produces (`@mmgc/ui`):
  - `cn(...classes)`
  - `Button` (props: `variant?: 'primary'|'secondary'|'danger'|'ghost'`, `size?: 'sm'|'md'`)
  - `buttonClass(variant?, size?, extra?)`
  - `Input`, `Textarea`, `Select`
  - `Field({ label, htmlFor, error?, hint?, children })`
  - `Card`, `CardHeader({ title, actions? })`, `CardBody`
  - `Badge({ tone })`
  - `PageHeader({ title, subtitle?, actions? })`
  - `Money({ paise: bigint|string, short?, display? })`
  - `EmptyState({ title, body? })`
  - `Alert({ tone: 'ok'|'danger'|'warn'|'info' })`
- Produces (`apps/web`):
  - `getDb(): Db`
  - `env(name): string`
  - `isSecureCookie(): boolean`
  - `GET /api/health` → `{ ok, db }`

- [ ] **Step 1: Create the `@mmgc/ui` package**

`packages/ui/package.json`:
```json
{
  "name": "@mmgc/ui",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit -p tsconfig.json" },
  "peerDependencies": { "react": "^19" }
}
```

Run:
```bash
pnpm --filter @mmgc/ui add clsx @tanstack/react-table@^8 @mmgc/domain@workspace:*
pnpm --filter @mmgc/ui add -D react@^19 react-dom@^19 @types/react @types/react-dom @testing-library/react jsdom
```

`packages/ui/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "jsx": "react-jsx" }, "include": ["src"] }
```

`packages/ui/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';

export default defineProject({
  esbuild: { jsx: 'automatic' },
  test: { name: 'ui', environment: 'jsdom' },
});
```

`packages/ui/src/cn.ts`:
```ts
import { clsx, type ClassValue } from 'clsx';

export const cn = (...classes: ClassValue[]) => clsx(classes);
```

`packages/ui/src/button.tsx`:
```tsx
import type { ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md';

const base =
  'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:cursor-not-allowed disabled:opacity-50';
const variants: Record<ButtonVariant, string> = {
  primary: 'bg-navy text-on-navy hover:bg-navy/90',
  secondary: 'border border-line bg-surface text-ink hover:bg-sunken',
  danger: 'bg-danger text-white hover:bg-danger/90',
  ghost: 'text-ink hover:bg-sunken',
};
const sizes: Record<ButtonSize, string> = {
  sm: 'h-9 px-3 text-sm sm:h-8',
  md: 'h-11 px-4 text-sm sm:h-10',
};

export function buttonClass(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', extra?: string) {
  return cn(base, variants[variant], sizes[size], extra);
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button type={type} className={buttonClass(variant, size, className)} {...props} />;
}
```

`packages/ui/src/input.tsx`:
```tsx
import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from './cn';

const field =
  'block w-full rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-muted ' +
  'focus:border-accent focus:outline-2 focus:outline-accent/30 aria-[invalid=true]:border-danger disabled:opacity-60';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(field, 'h-11 text-sm sm:h-10', className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(field, 'min-h-24 py-2 text-sm', className)} {...props} />;
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(field, 'h-11 pr-8 text-sm sm:h-10', className)} {...props}>
      {children}
    </select>
  );
}
```

`packages/ui/src/field.tsx`:
```tsx
import type { ReactNode } from 'react';
import { cn } from './cn';

export function Field({
  label,
  htmlFor,
  error,
  hint,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={htmlFor} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-muted">{hint}</p>}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
```

`packages/ui/src/card.tsx`:
```tsx
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export function Card({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cn('rounded-xl border border-line bg-surface', className)} {...props} />;
}

export function CardHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
      <h2 className="font-serif text-lg text-ink">{title}</h2>
      {actions}
    </div>
  );
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-4', className)} {...props} />;
}
```

`packages/ui/src/badge.tsx`:
```tsx
import type { ReactNode } from 'react';
import { cn } from './cn';

export type BadgeTone = 'neutral' | 'navy' | 'gold' | 'ok' | 'warn' | 'danger';
const tones: Record<BadgeTone, string> = {
  neutral: 'bg-sunken text-muted',
  navy: 'bg-navy-soft text-navy',
  gold: 'bg-gold-soft text-gold-ink',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn-ink',
  danger: 'bg-danger-soft text-danger',
};

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>
      {children}
    </span>
  );
}
```

`packages/ui/src/page-header.tsx`:
```tsx
import type { ReactNode } from 'react';

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-serif text-2xl text-ink sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
```

`packages/ui/src/money.tsx`:
```tsx
import { formatINR, formatINRShort, type PaiseDisplay } from '@mmgc/domain';
import { cn } from './cn';

/** Shows paise as rupees. `short` gives ₹64.83 Cr with the full amount on hover. */
export function Money({
  paise,
  short = false,
  display = 'auto',
  className,
}: {
  paise: bigint | string;
  short?: boolean;
  display?: PaiseDisplay;
  className?: string;
}) {
  const value = typeof paise === 'bigint' ? paise : BigInt(paise);
  return (
    <span
      className={cn('tabular-nums', className)}
      title={short ? formatINR(value, { paise: 'always' }) : undefined}
    >
      {short ? formatINRShort(value) : formatINR(value, { paise: display })}
    </span>
  );
}
```

`packages/ui/src/empty-state.tsx`:
```tsx
export function EmptyState({ title, body }: { title: string; body?: string }) {
  return (
    <div className="px-4 py-10 text-center">
      <p className="font-medium text-ink">{title}</p>
      {body && <p className="mt-1 text-sm text-muted">{body}</p>}
    </div>
  );
}
```

`packages/ui/src/alert.tsx`:
```tsx
import type { ReactNode } from 'react';
import { cn } from './cn';

const tones = {
  ok: 'border-ok/30 bg-ok-soft text-ok',
  danger: 'border-danger/30 bg-danger-soft text-danger',
  warn: 'border-warn/40 bg-warn-soft text-warn-ink',
  info: 'border-accent/30 bg-navy-soft text-navy',
} as const;

export function Alert({ tone = 'info', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-lg border px-3 py-2 text-sm', tones[tone])}
    >
      {children}
    </div>
  );
}
```

`packages/ui/src/index.ts`:
```ts
export * from './cn';
export * from './button';
export * from './input';
export * from './field';
export * from './card';
export * from './badge';
export * from './page-header';
export * from './money';
export * from './empty-state';
export * from './alert';
```

- [ ] **Step 2: Write and run the `Money` test**

`packages/ui/src/money.test.tsx`:
```tsx
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Money } from './money';

describe('Money', () => {
  it('formats paise as rupees with Indian grouping', () => {
    const { container } = render(<Money paise={12345678n} />);
    expect(container.textContent).toBe('₹1,23,456.78');
  });
  it('accepts paise as a string', () => {
    const { container } = render(<Money paise="5901000" />);
    expect(container.textContent).toBe('₹59,010');
  });
  it('short form keeps the full amount in the title', () => {
    const { container } = render(<Money paise={64830000000n} short />);
    expect(container.textContent).toBe('₹64.83 Cr');
    expect(container.querySelector('span')?.getAttribute('title')).toBe('₹64,83,00,00,000.00');
  });
});
```

Run: `pnpm vitest run --project ui`
Expected: PASS.

- [ ] **Step 3: Create the web app package**

`apps/web/package.json`:
```json
{
  "name": "@mmgc/web",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "next dev --port 3200",
    "build": "next build",
    "start": "next start --port 3200",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "test:e2e": "tsx e2e/reset-db.ts && playwright test"
  }
}
```

Run:
```bash
pnpm --filter @mmgc/web add next@^16 react@^19 react-dom@^19 next-intl@^4 zod@^4 qrcode lucide-react clsx server-only \
  @tanstack/react-table@^8 @mmgc/domain@workspace:* @mmgc/db@workspace:* @mmgc/platform@workspace:* \
  @mmgc/lending@workspace:* @mmgc/ui@workspace:*
pnpm --filter @mmgc/web add -D tailwindcss@^4 @tailwindcss/postcss@^4 @types/react @types/react-dom @types/qrcode \
  @playwright/test @axe-core/playwright tsx otplib@~12.0.1 pg @types/pg
```

`apps/web/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["next-env.d.ts", "src", "e2e", "playwright.config.ts", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

`apps/web/next.config.ts`:
```ts
import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(process.cwd(), '../..'),
  transpilePackages: ['@mmgc/domain', '@mmgc/db', '@mmgc/platform', '@mmgc/lending', '@mmgc/ui'],
  serverExternalPackages: ['@node-rs/argon2', 'pg'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
```

`apps/web/postcss.config.mjs`:
```js
export default { plugins: { '@tailwindcss/postcss': {} } };
```

`apps/web/vitest.config.ts`:
```ts
import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

export default defineProject({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { name: 'web', environment: 'node', include: ['src/**/*.test.ts'] },
});
```

- [ ] **Step 4: Design tokens (Sovereign Light + dark)**

`apps/web/src/app/globals.css`:
```css
@import 'tailwindcss';
@source '../../../../packages/ui/src';

@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --font-sans: var(--font-inter), ui-sans-serif, system-ui, sans-serif;
  --font-serif: var(--font-serif-display), Georgia, 'Times New Roman', serif;

  --color-canvas: #f7f5f0;
  --color-surface: #ffffff;
  --color-sunken: #efece4;
  --color-line: #e6e1d6;
  --color-ink: #1b1f24;
  --color-muted: #5f6672;
  --color-navy: #1e3a5f;
  --color-on-navy: #ffffff;
  --color-navy-soft: #dce5f0;
  --color-accent: #2f6fbf;
  --color-gold: #b8892b;
  --color-gold-soft: #fbf1d9;
  --color-gold-ink: #7a5a14;
  --color-ok: #2f7d55;
  --color-ok-soft: #e3f2ea;
  --color-warn: #e0a82e;
  --color-warn-soft: #fcf1d8;
  --color-warn-ink: #7a5508;
  --color-danger: #b83227;
  --color-danger-soft: #fbe3e0;
}

.dark {
  --color-canvas: #0f1216;
  --color-surface: #161a20;
  --color-sunken: #1c2129;
  --color-line: #2a313b;
  --color-ink: #e8eaed;
  --color-muted: #9aa3af;
  --color-navy: #8fb3e0;
  --color-on-navy: #0f1216;
  --color-navy-soft: #1f2c3d;
  --color-accent: #6fa2e6;
  --color-gold: #d9ae55;
  --color-gold-soft: #2e2617;
  --color-gold-ink: #e8c77f;
  --color-ok: #5cc08a;
  --color-ok-soft: #15291f;
  --color-warn-soft: #2e2512;
  --color-warn-ink: #f0c869;
  --color-danger: #f0776b;
  --color-danger-soft: #3a1c1a;
  color-scheme: dark;
}

html {
  font-feature-settings: 'tnum' 1;
}

/* Phones: data tables become cards. Each <td> carries data-label. */
@media (max-width: 639px) {
  [data-cards] thead {
    display: none;
  }
  [data-cards] tbody tr {
    display: block;
    border-top: 1px solid var(--color-line);
    padding: 0.5rem 0.25rem;
  }
  [data-cards] tbody td {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.35rem 0.75rem;
    text-align: right;
  }
  [data-cards] tbody td[data-label]::before {
    content: attr(data-label);
    color: var(--color-muted);
    font-size: 0.75rem;
    text-align: left;
  }
}
```

- [ ] **Step 5: Messages (complete for Stage 1)**

`apps/web/messages/en.json`:
```json
{
  "common": {
    "save": "Save", "saving": "Saving…", "cancel": "Cancel", "close": "Close", "yes": "Yes", "no": "No",
    "active": "Active", "inactive": "Inactive", "edit": "Edit", "add": "Add", "remove": "Remove",
    "saved": "Saved.", "optional": "optional", "confirm": "Confirm", "unexpectedError": "Something went wrong. Please try again. If it keeps happening, tell IT.",
    "panelPrev": "Previous", "panelNext": "Next", "panelExpand": "Open full page", "panelPosition": "{index} of {total}",
    "number": "#", "system": "System"
  },
  "nav": {
    "sectionWork": "Work", "sectionManage": "Manage", "myActions": "My actions", "search": "Search",
    "goldRates": "Gold rate", "staff": "Staff", "org": "Branches & concerns", "schemes": "Schemes",
    "settings": "Settings", "audit": "Audit log", "menu": "Open menu", "closeMenu": "Close menu",
    "signOut": "Sign out", "theme": "Dark mode", "account": "My account", "skipToContent": "Skip to content", "main": "Main"
  },
  "roles": {
    "MD": "Managing Director", "OH": "Operational Head", "OPERATIONS": "Operations / Counter", "APPRAISER": "Appraiser",
    "LOCKER": "Locker Custodian", "BANKER": "Banker / Pledge", "ACCOUNTS": "Accounts", "COMPLIANCE": "Compliance",
    "COLLECTION": "Collection", "INVESTMENT": "Investment", "MARKETING": "Marketing", "HR_ADMIN": "HR & Admin",
    "IT_ADMIN": "IT Admin", "FIELD_RUNNER": "Field Runner"
  },
  "departments": {
    "LEADERSHIP": "Leadership", "ACCOUNTS": "Accounts", "OPERATIONS": "Operations", "IT": "IT", "BANKER": "Banker",
    "COMPLIANCE": "Compliance", "COLLECTION": "Collection", "HR_ADMIN": "HR and Admin", "LOCKER": "Locker",
    "INVESTMENT": "Investment", "MARKETING": "Marketing", "APPRAISAL": "Appraisal"
  },
  "loanTypes": { "GOLD": "Gold", "UNSECURED": "Unsecured", "BIKE": "Bike", "CAR": "Car" },
  "auth": {
    "heroTitle": "Every gram and every rupee, under control.",
    "heroBody": "MMGC-360 runs gold loans, custody, collection and accounts on one secure platform.",
    "heroFoot": "Max O Max Gold Consulting · Unlock the power of gold",
    "welcome": "Welcome back", "signInHint": "Sign in with your mobile number and PIN.",
    "mobile": "Mobile number", "pin": "PIN", "signIn": "Sign in", "signingIn": "Signing in…",
    "forgotPin": "Forgot your PIN? Ask IT or your manager to reset it.",
    "invalid": "That mobile number and PIN do not match. Check both and try again.",
    "locked": "Too many wrong attempts. Your account is locked until {time}. Ask IT if you need help sooner.",
    "lockedShort": "Too many wrong codes. Your account is locked for 15 minutes.",
    "mfaTitle": "2-step verification", "mfaHint": "Hi {name}. Open your authenticator app and enter the 6-digit code for MMGC-360.",
    "code": "6-digit code", "verify": "Verify", "badCode": "That code is not right. Use the newest code in the app and check your phone's time.",
    "otherAccount": "Sign in as someone else", "orUsePasskey": "or",
    "passkeySignIn": "Sign in with fingerprint / Face ID", "passkeyFailed": "Fingerprint / Face ID sign-in did not work. Use your PIN."
  },
  "account": {
    "pinTitle": "Set your own PIN", "pinStarterHint": "You are using a starter PIN. Choose your own 6-digit PIN to continue.",
    "pinHint": "Change the PIN you use to sign in.", "currentPin": "Current PIN", "starterPin": "Starter PIN",
    "newPin": "New PIN", "confirmPin": "Type the new PIN again",
    "pinRules": "6 digits. Not the same digit six times and not a sequence like 123456.",
    "pinMismatch": "The two new PINs do not match.", "changePin": "Change PIN",
    "totpTitle": "Turn on 2-step verification",
    "totpIntro": "Your role needs a second check at sign-in. You will need a free authenticator app such as Google Authenticator or Microsoft Authenticator.",
    "totpStep1": "1. Tap the button to show your QR code.", "totpStep2": "2. In the app, add an account and scan the code (or type the key).",
    "totpStep3": "3. Enter the 6-digit code the app shows.", "codeLabel": "6-digit code from the app", "showQr": "Show QR code",
    "qrAlt": "QR code to add MMGC-360 to your authenticator app", "secretLabel": "Key (if you cannot scan)",
    "turnOn": "Turn on", "totpAlreadyOn": "2-step verification is already on for your account.", "goHome": "Go to My actions",
    "profileTitle": "My account", "twoStep": "2-step verification", "twoStepOn": "On", "twoStepOff": "Off",
    "passkeysTitle": "Fingerprint / Face ID", "passkeysIntro": "Sign in on this phone or computer with your fingerprint or face instead of typing your PIN.",
    "addPasskey": "Add this device", "deviceName": "Device name", "devicePlaceholder": "e.g. Meena's phone",
    "passkeyAdded": "This device can now sign you in.", "removePasskey": "Remove", "passkeyRemoved": "Device removed.",
    "noPasskeys": "No devices added yet.", "lastUsed": "Last used {when}", "neverUsed": "Never used",
    "passkeyUnsupported": "This browser cannot use fingerprint / Face ID sign-in."
  },
  "home": {
    "title": "My actions", "subtitle": "Good to see you, {name}.", "actionsTitle": "Waiting for you",
    "nothingTitle": "Nothing needs you right now.", "nothingBody": "New work will appear here, oldest first.",
    "goldRateWaiting": "Approve today's gold rate · {purity}", "proposedBy": "Proposed by {name} · {when}",
    "ratesTitle": "Today's gold rate", "rateNotSet": "Not set yet", "perGram": "per gram",
    "pinChanged": "Your new PIN is saved.", "totpOn": "2-step verification is on."
  },
  "search": {
    "placeholder": "Search name, mobile, CID, loan no, packet…  ( / )", "label": "Search",
    "title": "Search", "resultsFor": "Results for “{q}”", "staffGroup": "Staff",
    "noResults": "No matches. Try part of a name or at least 3 digits of a mobile number.", "typeMore": "Type at least 2 letters."
  },
  "staff": {
    "title": "Staff", "subtitle": "{count, plural, one {# person} other {# people}}", "add": "Add staff",
    "name": "Name", "mobile": "Mobile", "roles": "Roles", "department": "Department", "branch": "Branch", "status": "Status",
    "empty": "No staff match these filters.", "statusInactive": "Inactive", "statusLocked": "Locked",
    "statusStarterPin": "Starter PIN", "status2fa": "2-step on", "isHead": "Head of department",
    "privilegedHint": "Only an MD can give the MD, OH or IT Admin role.", "create": "Create staff member",
    "starterPinNotice": "Give this starter PIN to {name} in person: {pin}", "starterPinOnce": "It is shown only once. They must choose their own PIN when they first sign in.",
    "openStaff": "Open their record", "details": "Details", "saveDetails": "Save details", "rolesTitle": "Roles",
    "saveRoles": "Save roles", "security": "Sign-in and security", "resetPin": "Reset PIN",
    "resetPinConfirm": "Yes, reset their PIN", "reset2fa": "Reset 2-step verification", "reset2faConfirm": "Yes, reset 2-step",
    "reset2faDone": "2-step verification reset. They will set it up again at next sign-in.",
    "deactivate": "Deactivate", "deactivateConfirm": "Yes, deactivate now", "activate": "Activate",
    "deactivated": "Deactivated. They are signed out everywhere.", "activated": "Activated.",
    "showInactive": "Show inactive", "filter": "Filter", "searchStaff": "Name or mobile",
    "selfNote": "This is your own account. Use My account to change your PIN.", "rolesSaved": "Roles saved. They will be signed out so the change applies."
  },
  "org": {
    "title": "Branches & concerns", "subtitle": "Branches are places. Concerns are the companies loans are booked under (AP, GRC, MAX).",
    "branches": "Branches", "concerns": "Concerns", "code": "Code", "name": "Name", "address": "Address",
    "addBranch": "Add branch", "addConcern": "Add concern", "codeHintBranch": "2–10 letters or digits, e.g. HO", "codeHintConcern": "2–6 letters, e.g. GRC",
    "active": "Active", "empty": "None yet."
  },
  "settings": {
    "title": "Settings", "subtitle": "Business rules for MMGC. Only MDs can change them. Every change is versioned and audited.",
    "reason": "Reason for this change", "reasonHint": "Optional, but helps later", "saved": "Saved as a new version.",
    "lastChanged": "Version {version} · changed by {name} on {date}", "usingDefault": "Using the default value",
    "company": { "title": "Company", "desc": "Shown on receipts and messages.", "name": "Short name", "legalName": "Legal name", "address": "Address", "phone": "Phone", "gstin": "GSTIN" },
    "ltv": { "title": "Loan-to-value risk bands", "desc": "Gold loans are grouped by how close the loan is to the gold's value.", "safeBelow": "Safe below (%)", "watchBelow": "Watch below (%)", "highBelow": "High below (%) — Critical above", "preview": "Safe < {safe} · Watch {safe}–{watch} · High {watch}–{high} · Critical {high}+" },
    "approval": { "title": "Approval limits", "desc": "Loans up to this amount can be approved by the OH. Larger ones need an MD.", "ohMax": "OH can approve up to (₹)" },
    "cash": { "title": "Cash limits", "desc": "Cash transactions at or above these amounts are blocked. Confirm with MMGC's chartered accountant.", "receiptBlockAt": "Block a cash receipt of (₹) or more", "loanCashBlockAt": "Block a cash loan or repayment of (₹) or more" },
    "purities": { "title": "Gold purities", "desc": "Purities used for gold rates and schemes.", "ppt": "Purity (parts per 1000)", "label": "Label", "add": "Add purity" },
    "series": { "title": "Loan number series", "desc": "How new loan numbers are made for each concern and loan type.", "concern": "Concern", "loanType": "Loan type", "prefix": "Prefix", "nextNumber": "Next number", "padding": "Digits", "add": "Add series", "example": "Next: {example}", "empty": "No series yet." },
    "templates": { "title": "WhatsApp reminder", "desc": "The message staff send from the WhatsApp button.", "reminder": "Reminder message", "placeholders": "You can use: {list}", "preview": "Preview" },
    "sla": { "title": "Time limits", "desc": "How long work can wait before the system reminds and escalates.", "approvalOh": "OH approval (hours)", "approvalMd": "MD approval (hours)", "takeoverOpen": "Takeover money at risk (hours)", "packetInTransit": "Gold packet in transit (hours)" }
  },
  "schemes": {
    "title": "Schemes", "subtitle": "Interest and lending rules. Changing a scheme creates a new version; existing loans keep theirs.",
    "add": "Add scheme", "code": "Code", "name": "Name", "concern": "Concern", "loanType": "Loan type", "interest": "Interest",
    "maxLtv": "Max LTV", "version": "Version", "status": "Status", "empty": "No schemes yet.",
    "perMonth": "{rate} / month", "perYear": "{rate} / year", "method": "Interest method",
    "methodMONTHLY": "Monthly rate", "methodDAILY": "Daily (annual rate)", "rate": "Interest rate (%)",
    "rateHintMONTHLY": "Per month, e.g. 3 for 3% a month", "rateHintDAILY": "Per year, charged daily, e.g. 18",
    "monthCounting": "How a month is counted", "CALENDAR": "Calendar month", "DAYS_30": "Every 30 days",
    "partMonth": "Part of a month", "ROUND_UP": "Charge a full month", "PRO_RATA": "Charge only the days",
    "minimumDays": "Minimum days charged", "graceDays": "Grace days after due date", "penalRate": "Penal interest (%)",
    "penalBasis": "Penal interest is charged on", "OVERDUE_INTEREST": "Overdue interest", "OUTSTANDING_PRINCIPAL": "Outstanding principal",
    "rounding": "Rounding", "PAISA": "To the paisa", "RUPEE": "To the nearest rupee", "RUPEE_UP": "Up to the next rupee",
    "tenureMonths": "Tenure (months)", "maxLtvPct": "Maximum loan-to-value (%)", "ratePerGram": "Rate per gram (₹)",
    "ratePerGramHint": "Leave blank for purities this scheme does not lend on.", "emiMethod": "EMI method", "FLAT": "Flat", "REDUCING": "Reducing balance",
    "create": "Create scheme", "newVersion": "Save as version {next}", "versions": "Versions",
    "versionLine": "v{version} · {name} · {date}", "activate": "Activate", "deactivate": "Deactivate", "current": "Current rules"
  },
  "goldRates": {
    "title": "Gold rate", "subtitle": "One person proposes the daily rate; a different MD approves it. Every rate is kept.",
    "today": "Current approved rates", "propose": "Propose a rate", "rateDate": "Rate date", "purity": "Purity",
    "rate": "Rate per gram (₹)", "note": "Note", "submit": "Propose rate", "proposed": "Proposed. A different MD must approve it.",
    "change": "Change from current rate: {pct}", "bigChange": "This is a big change. Please check the figure before an MD approves it.",
    "pending": "Waiting for approval", "noPending": "Nothing waiting.", "approve": "Approve", "reject": "Reject",
    "rejectNote": "Reason (optional)", "history": "Last 30 days", "PROPOSED": "Waiting", "APPROVED": "Approved", "REJECTED": "Rejected",
    "proposedBy": "Proposed by", "decidedBy": "Decided by", "yourProposal": "Your proposal — another MD must approve",
    "notSet": "Not set", "effectiveFrom": "from {date}", "status": "Status", "noHistory": "No rates in the last 30 days."
  },
  "audit": {
    "title": "Audit log", "subtitle": "Every important action, who did it and when. It cannot be edited.",
    "chainOk": "Audit chain checked: no tampering found.", "chainBroken": "Warning: the audit record was altered at entry #{seq}. Tell the MDs immediately.",
    "entityType": "Record type", "action": "Action starts with", "filter": "Filter", "when": "When", "who": "Who",
    "what": "Action", "entity": "Record", "reason": "Reason", "details": "Details", "before": "Before", "after": "After",
    "older": "Older entries", "empty": "No entries match."
  }
}
```

- [ ] **Step 6: i18n, server helpers, root layout, manifest, health check**

`apps/web/src/i18n/request.ts`:
```ts
import { getRequestConfig } from 'next-intl/server';

export default getRequestConfig(async () => {
  const locale = 'en';
  return {
    locale,
    timeZone: 'Asia/Kolkata',
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
```

`apps/web/src/server/env.ts`:
```ts
import 'server-only';

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return v;
}

export const isSecureCookie = () => process.env.SESSION_COOKIE_SECURE === 'true';
```

`apps/web/src/server/db.ts`:
```ts
import 'server-only';
import { createDb, type Db } from '@mmgc/db';
import { env } from './env';

const g = globalThis as unknown as { __mmgcDb?: ReturnType<typeof createDb> };

/** One pool per server process (survives dev hot reloads). */
export function getDb(): Db {
  g.__mmgcDb ??= createDb(env('DATABASE_URL'));
  return g.__mmgcDb.db;
}
```

`apps/web/src/app/layout.tsx`:
```tsx
import type { Metadata, Viewport } from 'next';
import { Inter, Source_Serif_4 } from 'next/font/google';
import { cookies } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Source_Serif_4({ subsets: ['latin'], variable: '--font-serif-display', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'MMGC-360', template: '%s · MMGC-360' },
  description: 'Gold finance ERP for Max O Max Gold Consulting',
  icons: { icon: '/brand/mmgc-mark-64.png', apple: '/brand/mmgc-mark-192.png' },
};

export const viewport: Viewport = { themeColor: '#1E3A5F', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get('theme')?.value === 'dark' ? 'dark' : 'light';
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${inter.variable} ${serif.variable} ${theme}`} suppressHydrationWarning>
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
```

`apps/web/src/app/manifest.ts`:
```ts
import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'MMGC-360',
    short_name: 'MMGC-360',
    description: 'Gold finance ERP for Max O Max Gold Consulting',
    start_url: '/',
    display: 'standalone',
    background_color: '#F7F5F0',
    theme_color: '#1E3A5F',
    icons: [
      { src: '/brand/mmgc-mark-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/mmgc-mark-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
```

`apps/web/src/app/api/health/route.ts`:
```ts
import { NextResponse } from 'next/server';
import { sql } from '@mmgc/db';
import { getDb } from '@/server/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await getDb().execute(sql`SELECT 1`);
    return NextResponse.json({ ok: true, db: 'up' });
  } catch {
    return NextResponse.json({ ok: false, db: 'down' }, { status: 503 });
  }
}
```

Temporary placeholder page (Task 13 replaces it), `apps/web/src/app/page.tsx`:
```tsx
export default function Placeholder() {
  return <main className="p-8 font-serif text-2xl">MMGC-360</main>;
}
```

- [ ] **Step 7: Brand assets from the MMGC logo files**

Run from the repo root (the logo PNGs have transparent backgrounds):
```bash
mkdir -p apps/web/public/brand && python3 - <<'EOF'
from PIL import Image
def square(src, sizes, prefix):
    im = Image.open(src).convert('RGBA'); im = im.crop(im.getchannel('A').getbbox())
    side = max(im.size); pad = int(side * 0.08); canvas = Image.new('RGBA', (side + 2*pad, side + 2*pad), (0,0,0,0))
    canvas.paste(im, ((canvas.width - im.width)//2, (canvas.height - im.height)//2), im)
    for s in sizes: canvas.resize((s, s), Image.LANCZOS).save(f'apps/web/public/brand/{prefix}-{s}.png', optimize=True)
square('assets/brand/logo-mark-large.png', [64, 192, 512], 'mmgc-mark')
im = Image.open('assets/brand/logo-horizontal-black.png').convert('RGBA'); im = im.crop(im.getchannel('A').getbbox())
h = 120; im.resize((round(im.width * h / im.height), h), Image.LANCZOS).save('apps/web/public/brand/mmgc-logo.png', optimize=True)
print('brand assets written')
EOF
ls -la apps/web/public/brand
```
Expected: `mmgc-mark-64.png`, `mmgc-mark-192.png`, `mmgc-mark-512.png`, `mmgc-logo.png`.

- [ ] **Step 8: Build and check health**

Run:
```bash
cp -n .env.example .env   # then set APP_ENCRYPTION_KEY (see comment in the file)
pnpm --filter @mmgc/db migrate
pnpm --filter @mmgc/web build
(cd apps/web && set -a && . ../../.env && set +a && pnpm exec next start --port 3000 &) ; sleep 5
curl -s localhost:3000/api/health; echo
kill %1 2>/dev/null || pkill -f "next start --port 3000"
```
Expected: the build succeeds and health prints `{"ok":true,"db":"up"}`.

Note: Next.js loads `.env` only from `apps/web`. For local dev, add a symlink: `ln -s ../../.env apps/web/.env` (it is gitignored by `.env`).

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "feat(web): Next.js app scaffold, Sovereign Light tokens, UI primitives, i18n, health check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Sessions in the app, sign-in, 2FA, forced PIN change, app shell, home, E2E harness

**Files:**
- Create:
  - `apps/web/src/server/{request.ts,session.ts,action.ts}`
  - `apps/web/src/lib/action-state.ts`
  - `apps/web/src/nav.ts`
  - `apps/web/src/components/{app-shell.tsx,theme-toggle.tsx,submit-button.tsx}`
  - `apps/web/src/app/(auth)/login/{page.tsx,login-form.tsx,actions.ts}`
  - `apps/web/src/app/(auth)/login/2fa/{page.tsx,mfa-form.tsx}`
  - `apps/web/src/app/(auth)/account/{actions.ts,pin/page.tsx,pin/pin-form.tsx,2fa/page.tsx,2fa/totp-setup.tsx}`
  - `apps/web/src/app/(app)/{layout.tsx,page.tsx}`
  - `apps/web/playwright.config.ts`
  - `apps/web/e2e/{env.ts,fixtures.ts,reset-db.ts,helpers.ts,auth.spec.ts}`
  - `packages/modules/platform/src/seed-dev.ts`
- Delete: `apps/web/src/app/page.tsx` (placeholder)
- Modify: `packages/modules/platform/package.json` (add a `seed` script)
- Test: `apps/web/src/nav.test.ts`, `apps/web/e2e/auth.spec.ts`

**Interfaces:**
- Consumes: `loginWithPin`, `verifySessionMfa`, `getSessionContext`, `actorFromSession`, `revokeSession`, `changePin`, `beginTotpEnrollment`, `confirmTotpEnrollment`, `can`, `AUTH`, `DomainError`, `ValidationError` (platform); `pendingGoldRatesFor`, `currentGoldRates` (lending); `getSetting`.
- Note (changed during Stage 1B review): `changePin` refuses unless the session is live and, when 2-step is enabled, 2-step-verified. So the sign-in order is: 2-step code (if enrolled) → starter-PIN change → 2-step setup (if the role needs it).
- Produces:
  - `type ActionState<T>` and `IDLE` (`@/lib/action-state`)
  - `runAction(fn)`, `str`, `strs`, `bool`, `json` (`@/server/action`)
  - `getCurrentUser()`
  - `requireUser({ permission?, allowPending? }): Promise<SessionContext & { actor: Actor }>`
  - `setSessionCookie(token)`, `clearSessionCookie()`, `currentToken()`
  - `getRequestInfo(): Promise<{ ip: string|null; userAgent: string|null }>`
  - `NAV`, `navFor(roles)`, `type IconName`
  - `SubmitButton({ children, pendingText?, variant? })`
  - **E2E:**
    - `E2E` fixture users
    - `login(page, mobile, pin)`
    - `loginAs(page, user)` (handles TOTP when the user has a secret)
    - `totpCode(secret)`

- [ ] **Step 1: Nav unit test (fails first)**

`apps/web/src/nav.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { navFor } from './nav';

const keys = (roles: Parameters<typeof navFor>[0]) => navFor(roles).map((i) => i.key);

describe('navFor', () => {
  it('a collector sees only work items', () => {
    expect(keys(['COLLECTION'])).toEqual(['myActions', 'search']);
  });
  it('an MD sees business settings and gold rates', () => {
    expect(keys(['MD'])).toEqual(['myActions', 'search', 'goldRates', 'staff', 'org', 'schemes', 'settings', 'audit']);
  });
  it('IT Admin manages staff and branches but not business rules', () => {
    expect(keys(['IT_ADMIN'])).toEqual(['myActions', 'search', 'staff', 'org', 'audit']);
  });
});
```

Run: `pnpm vitest run --project web`
Expected: FAIL (`./nav` missing).

- [ ] **Step 2: Implement nav, action-state, server helpers**

`apps/web/src/nav.ts`:
```ts
import { can, type Permission, type Role } from '@mmgc/platform';

export type IconName = 'inbox' | 'search' | 'coins' | 'users' | 'building' | 'percent' | 'settings' | 'scroll';

export interface NavItem {
  href: string;
  key: string;
  icon: IconName;
  section: 'work' | 'manage';
  permission?: Permission;
}

export const NAV: NavItem[] = [
  { href: '/', key: 'myActions', icon: 'inbox', section: 'work' },
  { href: '/search', key: 'search', icon: 'search', section: 'work' },
  { href: '/admin/gold-rates', key: 'goldRates', icon: 'coins', section: 'manage', permission: 'goldRate.propose' },
  { href: '/admin/staff', key: 'staff', icon: 'users', section: 'manage', permission: 'admin.staff.manage' },
  { href: '/admin/org', key: 'org', icon: 'building', section: 'manage', permission: 'admin.org.manage' },
  { href: '/admin/schemes', key: 'schemes', icon: 'percent', section: 'manage', permission: 'schemes.manage' },
  { href: '/admin/settings', key: 'settings', icon: 'settings', section: 'manage', permission: 'settings.manage' },
  { href: '/admin/audit', key: 'audit', icon: 'scroll', section: 'manage', permission: 'audit.view' },
];

export const navFor = (roles: readonly Role[]) => NAV.filter((i) => !i.permission || can(roles, i.permission));
```

`apps/web/src/lib/action-state.ts`:
```ts
export type ActionState<T = unknown> =
  | { status: 'idle' }
  | { status: 'ok'; message?: string; data?: T }
  | { status: 'error'; message: string; fieldErrors?: Record<string, string> };

export const IDLE = { status: 'idle' } as const satisfies ActionState<never>;
```

`apps/web/src/server/request.ts`:
```ts
import 'server-only';
import { headers } from 'next/headers';

export async function getRequestInfo(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || null;
  return { ip, userAgent: h.get('user-agent') };
}
```

`apps/web/src/server/session.ts`:
```ts
import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import {
  AUTH, actorFromSession, can, getSessionContext, type Actor, type Permission, type SessionContext,
} from '@mmgc/platform';
import { getDb } from './db';
import { isSecureCookie } from './env';

export const SESSION_COOKIE = 'mmgc_session';

export const getCurrentUser = cache(async (): Promise<SessionContext | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getSessionContext(getDb(), token);
});

/**
 * Gate for every protected page and action. Unless allowPending, it sends the
 * user to finish pending steps first, in this order:
 *   1. 2-step code, if 2-step is already set up (a PIN alone must never be enough
 *      to change anything — including the PIN itself);
 *   2. replace a starter PIN;
 *   3. set up 2-step, if the role needs it and it is not set up yet.
 * A missing permission shows 404.
 */
export async function requireUser(
  opts: { permission?: Permission; allowPending?: boolean } = {},
): Promise<SessionContext & { actor: Actor }> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!opts.allowPending) {
    if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
    if (user.staff.pinIsStarter) redirect('/account/pin');
    if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
  }
  if (opts.permission && !can(user.roles, opts.permission)) notFound();
  return { ...user, actor: actorFromSession(user) };
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookie(),
    path: '/',
    maxAge: AUTH.sessionAbsoluteHours * 3600,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function currentToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}
```

`apps/web/src/server/action.ts`:
```ts
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DomainError, ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';

/** Runs a mutation and turns known errors into form state. Redirects pass through. */
export async function runAction<T = unknown>(
  fn: () => Promise<{ message?: string; data?: T } | void>,
): Promise<ActionState<T>> {
  try {
    const r = await fn();
    return { status: 'ok', ...(r ?? {}) };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ValidationError) return { status: 'error', message: e.message, fieldErrors: e.fieldErrors };
    if (e instanceof DomainError) return { status: 'error', message: e.message };
    console.error('[action] unexpected error', e);
    const t = await getTranslations('common');
    return { status: 'error', message: t('unexpectedError') };
  }
}

export const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};
export const strs = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === 'string');
export const bool = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === 'true';

export function json(fd: FormData, k: string): unknown {
  try {
    return JSON.parse(str(fd, k));
  } catch {
    throw new ValidationError('The form could not be read. Reload the page and try again.');
  }
}
```

Run: `pnpm vitest run --project web`
Expected: PASS.

- [ ] **Step 3: Shared client components**

`apps/web/src/components/submit-button.tsx`:
```tsx
'use client';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

export function SubmitButton({
  children,
  pendingText,
  variant = 'primary',
  className,
}: {
  children: React.ReactNode;
  pendingText?: string;
  variant?: ButtonVariant;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending} className={className} aria-busy={pending}>
      {pending && pendingText ? pendingText : children}
    </Button>
  );
}
```

`apps/web/src/components/theme-toggle.tsx`:
```tsx
'use client';
import { Moon, Sun } from 'lucide-react';

export function ThemeToggle({ label }: { label: string }) {
  const toggle = () => {
    const dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    document.cookie = `theme=${dark ? 'dark' : 'light'}; path=/; max-age=31536000; samesite=lax`;
  };
  return (
    <button type="button" onClick={toggle} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink hover:bg-surface">
      <Moon className="size-4 dark:hidden" aria-hidden />
      <Sun className="hidden size-4 dark:block" aria-hidden />
      {label}
    </button>
  );
}
```

`apps/web/src/components/app-shell.tsx`:
```tsx
'use client';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Building2, Coins, Inbox, LogOut, Menu, Percent, ScrollText, Search, Settings, UserRound, Users, X,
} from 'lucide-react';
import { cn } from '@mmgc/ui';
import type { IconName } from '@/nav';
import { logoutAction } from '@/app/(auth)/login/actions';
import { ThemeToggle } from './theme-toggle';

const ICONS = {
  inbox: Inbox, search: Search, coins: Coins, users: Users, building: Building2,
  percent: Percent, settings: Settings, scroll: ScrollText,
} satisfies Record<IconName, unknown>;

export interface ShellNavItem {
  href: string;
  label: string;
  icon: IconName;
  section: 'work' | 'manage';
}

export interface ShellLabels {
  work: string;
  manage: string;
  search: string;
  searchLabel: string;
  menu: string;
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
  const [drawer, setDrawer] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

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

  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  const navList = (
    <nav aria-label={labels.main} className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
      {(['work', 'manage'] as const).map((section) => {
        const items = nav.filter((i) => i.section === section);
        if (items.length === 0) return null;
        return (
          <div key={section}>
            <p className="px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-muted">
              {section === 'work' ? labels.work : labels.manage}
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
      <form action={logoutAction}>
        <button type="submit" className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink hover:bg-surface">
          <LogOut className="size-4" aria-hidden />
          {labels.signOut}
        </button>
      </form>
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
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true">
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
          <button type="button" className="rounded-lg p-2 hover:bg-sunken lg:hidden" aria-label={labels.menu} onClick={() => setDrawer(true)}>
            <Menu className="size-5" aria-hidden />
          </button>
          <form action="/search" role="search" className="max-w-xl flex-1">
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
```

- [ ] **Step 4: Login, 2FA and logout**

`apps/web/src/app/(auth)/login/actions.ts`:
```ts
'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { loginWithPin, revokeSession, verifySessionMfa } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { str } from '@/server/action';
import { getDb } from '@/server/db';
import { getRequestInfo } from '@/server/request';
import { clearSessionCookie, currentToken, requireUser, setSessionCookie } from '@/server/session';

const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

const safeNext = (n: string) => (n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/login') ? n : '/');

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const t = await getTranslations('auth');
  const { ip, userAgent } = await getRequestInfo();
  const r = await loginWithPin(getDb(), { mobile: str(fd, 'mobile'), pin: str(fd, 'pin'), ip, userAgent });
  if (!r.ok) {
    return {
      status: 'error',
      message: r.reason === 'LOCKED' ? t('locked', { time: timeFmt.format(r.lockedUntil) }) : t('invalid'),
    };
  }
  await setSessionCookie(r.token);
  if (r.mfaEnrolled) redirect('/login/2fa'); // 2-step first, even before a starter-PIN change
  if (r.mustChangePin) redirect('/account/pin');
  if (r.mfaRequired) redirect('/account/2fa');
  redirect(safeNext(str(fd, 'next')));
}

export async function verifyMfaAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const t = await getTranslations('auth');
  const user = await requireUser({ allowPending: true });
  const { ip } = await getRequestInfo();
  const r = await verifySessionMfa(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip });
  if (r === 'OK') redirect('/');
  if (r === 'LOCKED') {
    const token = await currentToken();
    if (token) await revokeSession(getDb(), token);
    await clearSessionCookie();
    return { status: 'error', message: t('lockedShort') };
  }
  return { status: 'error', message: t('badCode') };
}

export async function logoutAction(): Promise<void> {
  const token = await currentToken();
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
  redirect('/login');
}
```

`apps/web/src/app/(auth)/login/login-form.tsx`:
```tsx
'use client';
import { useActionState, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { loginAction } from './actions';

const LAST_MOBILE = 'mmgc:lastMobile';

export function LoginForm({ next }: { next: string }) {
  const t = useTranslations('auth');
  const [state, action] = useActionState(loginAction, IDLE);
  const mobileRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const last = localStorage.getItem(LAST_MOBILE);
    if (last && mobileRef.current && !mobileRef.current.value) {
      mobileRef.current.value = last;
      pinRef.current?.focus();
    }
  }, []);

  return (
    <form
      action={(fd) => {
        localStorage.setItem(LAST_MOBILE, String(fd.get('mobile') ?? ''));
        action(fd);
      }}
      className="space-y-4"
    >
      <input type="hidden" name="next" value={next} />
      <Field label={t('mobile')} htmlFor="mobile">
        <Input ref={mobileRef} id="mobile" name="mobile" inputMode="tel" autoComplete="username" required />
      </Field>
      <Field label={t('pin')} htmlFor="pin">
        <Input
          ref={pinRef}
          id="pin"
          name="pin"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          maxLength={6}
          required
        />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton className="w-full" pendingText={t('signingIn')}>
        {t('signIn')}
      </SubmitButton>
      <p className="text-center text-xs text-muted">{t('forgotPin')}</p>
    </form>
  );
}
```

`apps/web/src/app/(auth)/login/page.tsx`:
```tsx
import Image from 'next/image';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/server/session';
import { LoginForm } from './login-form';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const user = await getCurrentUser();
  if (user && !user.staff.pinIsStarter && (!user.mfaRequired || user.mfaVerified)) redirect('/');
  const { next } = await searchParams;
  const t = await getTranslations('auth');
  return (
    <main className="grid min-h-dvh lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-navy p-10 text-on-navy lg:flex">
        <div className="flex items-center gap-3">
          <Image src="/brand/mmgc-mark-192.png" alt="" width={44} height={44} priority />
          <span className="font-serif text-xl">MMGC-360</span>
        </div>
        <div className="max-w-md space-y-4">
          <h1 className="font-serif text-4xl leading-tight">{t('heroTitle')}</h1>
          <p className="opacity-80">{t('heroBody')}</p>
        </div>
        <p className="text-sm opacity-70">{t('heroFoot')}</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex items-center gap-3 lg:hidden">
            <Image src="/brand/mmgc-mark-192.png" alt="" width={40} height={40} priority />
            <span className="font-serif text-xl">MMGC-360</span>
          </div>
          <div>
            <h2 className="font-serif text-2xl">{t('welcome')}</h2>
            <p className="text-sm text-muted">{t('signInHint')}</p>
          </div>
          <LoginForm next={next ?? ''} />
        </div>
      </section>
    </main>
  );
}
```

`apps/web/src/app/(auth)/login/2fa/mfa-form.tsx`:
```tsx
'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { logoutAction, verifyMfaAction } from '../actions';

export function MfaForm() {
  const t = useTranslations('auth');
  const [state, action] = useActionState(verifyMfaAction, IDLE);
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <Field label={t('code')} htmlFor="code">
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required autoFocus />
        </Field>
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        <SubmitButton className="w-full">{t('verify')}</SubmitButton>
      </form>
      <form action={logoutAction}>
        <button type="submit" className="w-full text-center text-sm text-accent underline-offset-4 hover:underline">
          {t('otherAccount')}
        </button>
      </form>
    </div>
  );
}
```

`apps/web/src/app/(auth)/login/2fa/page.tsx`:
```tsx
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireUser } from '@/server/session';
import { MfaForm } from './mfa-form';

export default async function MfaPage() {
  const user = await requireUser({ allowPending: true });
  if (!user.staff.totpEnabled) redirect(user.staff.pinIsStarter ? '/account/pin' : '/account/2fa');
  if (user.mfaVerified) redirect('/');
  const t = await getTranslations('auth');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('mfaTitle')}</h1>
          <p className="text-sm text-muted">{t('mfaHint', { name: user.staff.name })}</p>
        </div>
        <MfaForm />
      </div>
    </main>
  );
}
```

- [ ] **Step 5: Forced PIN change and 2FA setup**

`apps/web/src/app/(auth)/account/actions.ts`:
```ts
'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import QRCode from 'qrcode';
import { beginTotpEnrollment, changePin, confirmTotpEnrollment } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { getRequestInfo } from '@/server/request';
import { requireUser } from '@/server/session';

export async function changePinAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ allowPending: true });
  const t = await getTranslations('account');
  if (str(fd, 'newPin') !== str(fd, 'confirmPin')) {
    return { status: 'error', message: t('pinMismatch'), fieldErrors: { confirmPin: t('pinMismatch') } };
  }
  const { ip } = await getRequestInfo();
  const res = await runAction(() =>
    changePin(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, oldPin: str(fd, 'oldPin'), newPin: str(fd, 'newPin'), ip }),
  );
  if (res.status === 'error') return res;
  if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
  redirect('/?notice=pinChanged');
}

export async function beginTotpAction(): Promise<ActionState<{ qr: string; secret: string }>> {
  const user = await requireUser({ allowPending: true });
  return runAction(async () => {
    const { secret, uri } = await beginTotpEnrollment(getDb(), user.staff.id);
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return { data: { qr, secret } };
  });
}

export async function confirmTotpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ allowPending: true });
  const res = await runAction(() =>
    confirmTotpEnrollment(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip: (await getRequestInfo()).ip }),
  );
  if (res.status === 'error') return res;
  redirect('/?notice=totpOn');
}
```

`apps/web/src/app/(auth)/account/pin/pin-form.tsx`:
```tsx
'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { changePinAction } from '../actions';

export function PinForm({ starter }: { starter: boolean }) {
  const t = useTranslations('account');
  const [state, action] = useActionState(changePinAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const pinProps = { type: 'password', inputMode: 'numeric', maxLength: 6, required: true } as const;
  return (
    <form action={action} className="space-y-4">
      <Field label={starter ? t('starterPin') : t('currentPin')} htmlFor="oldPin" error={fe.oldPin}>
        <Input id="oldPin" name="oldPin" autoComplete="current-password" aria-invalid={!!fe.oldPin} {...pinProps} />
      </Field>
      <Field label={t('newPin')} htmlFor="newPin" error={fe.newPin} hint={t('pinRules')}>
        <Input id="newPin" name="newPin" autoComplete="new-password" aria-invalid={!!fe.newPin} {...pinProps} />
      </Field>
      <Field label={t('confirmPin')} htmlFor="confirmPin" error={fe.confirmPin}>
        <Input id="confirmPin" name="confirmPin" autoComplete="new-password" aria-invalid={!!fe.confirmPin} {...pinProps} />
      </Field>
      {state.status === 'error' && !Object.keys(fe).length && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton className="w-full">{t('changePin')}</SubmitButton>
    </form>
  );
}
```

`apps/web/src/app/(auth)/account/pin/page.tsx`:
```tsx
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireUser } from '@/server/session';
import { PinForm } from './pin-form';

export default async function PinPage() {
  const user = await requireUser({ allowPending: true });
  if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
  const t = await getTranslations('account');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('pinTitle')}</h1>
          <p className="text-sm text-muted">{user.staff.pinIsStarter ? t('pinStarterHint') : t('pinHint')}</p>
        </div>
        <PinForm starter={user.staff.pinIsStarter} />
      </div>
    </main>
  );
}
```

`apps/web/src/app/(auth)/account/2fa/totp-setup.tsx`:
```tsx
'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { beginTotpAction, confirmTotpAction } from '../actions';

export function TotpSetup() {
  const t = useTranslations('account');
  const [begin, beginAction] = useActionState(beginTotpAction, IDLE);
  const [confirm, confirmAction] = useActionState(confirmTotpAction, IDLE);
  const data = begin.status === 'ok' ? begin.data : undefined;
  return (
    <div className="space-y-5">
      <ol className="space-y-1 text-sm text-ink">
        <li>{t('totpStep1')}</li>
        <li>{t('totpStep2')}</li>
        <li>{t('totpStep3')}</li>
      </ol>
      {!data && (
        <form action={beginAction}>
          <SubmitButton className="w-full">{t('showQr')}</SubmitButton>
        </form>
      )}
      {begin.status === 'error' && <Alert tone="danger">{begin.message}</Alert>}
      {data && (
        <>
          <div className="flex flex-col items-center gap-3 rounded-xl border border-line bg-surface p-4">
            <img src={data.qr} alt={t('qrAlt')} width={200} height={200} className="rounded bg-white p-2" />
            <div className="text-center">
              <p className="text-xs text-muted">{t('secretLabel')}</p>
              <code data-testid="totp-secret" className="break-all font-mono text-sm tracking-wider">
                {data.secret}
              </code>
            </div>
          </div>
          <form action={confirmAction} className="space-y-4">
            <Field label={t('codeLabel')} htmlFor="code">
              <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
            </Field>
            {confirm.status === 'error' && <Alert tone="danger">{confirm.message}</Alert>}
            <SubmitButton className="w-full">{t('turnOn')}</SubmitButton>
          </form>
        </>
      )}
    </div>
  );
}
```

`apps/web/src/app/(auth)/account/2fa/page.tsx`:
```tsx
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Alert, buttonClass } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { TotpSetup } from './totp-setup';

export default async function TotpPage() {
  const user = await requireUser({ allowPending: true });
  if (user.staff.pinIsStarter) redirect('/account/pin');
  const t = await getTranslations('account');
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <div>
          <h1 className="font-serif text-2xl">{t('totpTitle')}</h1>
          <p className="text-sm text-muted">{t('totpIntro')}</p>
        </div>
        {user.staff.totpEnabled ? (
          <div className="space-y-4">
            <Alert tone="ok">{t('totpAlreadyOn')}</Alert>
            <Link href="/" className={buttonClass('primary', 'md', 'w-full')}>{t('goHome')}</Link>
          </div>
        ) : (
          <TotpSetup />
        )}
      </div>
    </main>
  );
}
```

- [ ] **Step 6: App layout and home (My actions)**

Delete `apps/web/src/app/page.tsx` (the placeholder).

`apps/web/src/app/(app)/layout.tsx`:
```tsx
import { getTranslations } from 'next-intl/server';
import { AppShell } from '@/components/app-shell';
import { navFor } from '@/nav';
import { requireUser } from '@/server/session';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const t = await getTranslations();
  const nav = navFor(user.roles).map((i) => ({ href: i.href, label: t(`nav.${i.key}`), icon: i.icon, section: i.section }));
  return (
    <AppShell
      user={{ name: user.staff.name, roles: user.roles.map((r) => t(`roles.${r}`)).join(', ') }}
      nav={nav}
      labels={{
        work: t('nav.sectionWork'), manage: t('nav.sectionManage'), search: t('search.placeholder'),
        searchLabel: t('search.label'), menu: t('nav.menu'), closeMenu: t('nav.closeMenu'), signOut: t('nav.signOut'),
        theme: t('nav.theme'), account: t('nav.account'), skip: t('nav.skipToContent'), main: t('nav.main'),
      }}
    >
      {children}
    </AppShell>
  );
}
```

`apps/web/src/app/(app)/page.tsx`:
```tsx
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Alert, Card, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { todayIST } from '@mmgc/domain';
import { currentGoldRates, pendingGoldRatesFor } from '@mmgc/lending';
import { getSetting } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function HomePage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const user = await requireUser();
  const t = await getTranslations('home');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const db = getDb();
  const [pending, rates, purities, { notice }] = await Promise.all([
    pendingGoldRatesFor(db, user.actor),
    currentGoldRates(db, todayIST()),
    getSetting(db, 'gold.purities'),
    searchParams,
  ]);
  const labelFor = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle', { name: user.staff.name })} />
      {notice === 'pinChanged' && <Alert tone="ok">{t('pinChanged')}</Alert>}
      {notice === 'totpOn' && <Alert tone="ok">{t('totpOn')}</Alert>}

      <Card>
        <CardHeader title={t('actionsTitle')} />
        {pending.length === 0 ? (
          <EmptyState title={t('nothingTitle')} body={t('nothingBody')} />
        ) : (
          <ul className="divide-y divide-line">
            {pending.map((p) => (
              <li key={p.id}>
                <Link href="/admin/gold-rates" className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-sunken">
                  <div>
                    <p className="font-medium">{t('goldRateWaiting', { purity: labelFor(p.purity) })}</p>
                    <p className="text-sm text-muted">
                      {t('proposedBy', { name: p.proposedByName ?? tc('system'), when: format.relativeTime(p.proposedAt) })}
                    </p>
                  </div>
                  <Money paise={p.ratePaisePerGram} className="font-semibold" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title={t('ratesTitle')} />
        <ul className="grid gap-px bg-line sm:grid-cols-3">
          {purities.map((p) => {
            const r = rates.find((x) => x.purity === p.ppt);
            return (
              <li key={p.ppt} className="bg-surface px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-muted">{p.label}</p>
                {r ? (
                  <p className="text-xl font-semibold text-ink">
                    <Money paise={r.ratePaisePerGram} /> <span className="text-sm font-normal text-muted">{t('perGram')}</span>
                  </p>
                ) : (
                  <p className="text-sm text-muted">{t('rateNotSet')}</p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
```

- [ ] **Step 7: Dev seed (first MD) and E2E harness**

`packages/modules/platform/src/seed-dev.ts`:
```ts
/**
 * Bootstraps an empty database: Head Office branch, AP/GRC/MAX concerns and the
 * first MD with a random starter PIN (printed once).
 * Usage: SEED_MD_MOBILE=98xxxxxxxx SEED_MD_NAME="Name" pnpm db:seed
 */
import { branches, concerns, count, createDb, staff, staffRoles } from '@mmgc/db';
import { normalizeMobile } from '@mmgc/domain';
import { generateStarterPin, hashPin } from './auth/pin';
import { recordAudit } from './audit';

const url = process.env.DATABASE_URL;
const mobile = normalizeMobile(process.env.SEED_MD_MOBILE ?? '');
if (!url) throw new Error('DATABASE_URL is not set');
if (!mobile) throw new Error('Set SEED_MD_MOBILE to the first MD’s 10-digit mobile number');

const { db, pool } = createDb(url, { max: 1 });
try {
  const [{ n }] = (await db.select({ n: count() }).from(staff)) as [{ n: number }];
  if (n > 0) {
    console.log('Staff already exist — nothing to seed.');
  } else {
    const [ho] = await db.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).onConflictDoNothing().returning();
    await db.insert(concerns).values([
      { code: 'AP', name: 'AP' },
      { code: 'GRC', name: 'GRC' },
      { code: 'MAX', name: 'MAX' },
    ]).onConflictDoNothing();
    const pin = generateStarterPin();
    const [md] = await db.insert(staff).values({
      name: process.env.SEED_MD_NAME ?? 'Managing Director', mobile, pinHash: await hashPin(pin), pinIsStarter: true,
      branchId: ho!.id, department: 'LEADERSHIP', isDepartmentHead: true,
    }).returning();
    await db.insert(staffRoles).values({ staffId: md!.id, role: 'MD' });
    await recordAudit(db, { actorStaffId: null, action: 'seed.bootstrap', entityType: 'staff', entityId: md!.id });
    console.log(`First MD created. Mobile ${mobile}, starter PIN ${pin} (shown once — change it at first sign-in).`);
  }
} finally {
  await pool.end();
}
```

In `packages/modules/platform/package.json` add the script `"seed": "tsx src/seed-dev.ts"`, then run `pnpm --filter @mmgc/platform add -D tsx`.

`apps/web/e2e/env.ts`:
```ts
export const E2E_PORT = 3210;
export const E2E_DB = 'mmgc_e2e';
export const ADMIN_URL = process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres';
export const E2E_DATABASE_URL = (() => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${E2E_DB}`;
  return u.toString();
})();
/** Test-only key, never used outside E2E. */
export const E2E_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
export const E2E_SERVER_ENV = {
  DATABASE_URL: E2E_DATABASE_URL,
  APP_ENCRYPTION_KEY: E2E_ENCRYPTION_KEY,
  APP_ORIGIN: `http://localhost:${E2E_PORT}`,
  WEBAUTHN_RP_ID: 'localhost',
  SESSION_COOKIE_SECURE: 'false',
};
```

`apps/web/e2e/fixtures.ts`:
```ts
import type { Role } from '@mmgc/domain';

export interface E2EUser {
  name: string;
  mobile: string;
  pin: string;
  roles: Role[];
  totpSecret?: string;
  starter?: boolean;
}

/** Test-only accounts seeded into the throwaway mmgc_e2e database. */
export const E2E = {
  md1: { name: 'Meena MD', mobile: '9000000001', pin: '482915', roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' },
  md2: { name: 'Karthik MD', mobile: '9000000002', pin: '482915', roles: ['MD'], totpSecret: 'KRSXG5CTMVRXEZLU' },
  it: { name: 'Imran IT', mobile: '9000000003', pin: '482915', roles: ['IT_ADMIN'] },
  collector: { name: 'Dheepak Collector', mobile: '9000000004', pin: '731846', roles: ['COLLECTION'], starter: true },
  newMd: { name: 'Nila MD', mobile: '9000000005', pin: '482915', roles: ['MD'] },
} satisfies Record<string, E2EUser>;
```

`apps/web/e2e/reset-db.ts`:
```ts
import pg from 'pg';
import { branches, concerns, createDb, staff, staffRoles } from '@mmgc/db';
import { migrateDatabase } from '@mmgc/db/migrate';
import { ADMIN_URL, E2E_DATABASE_URL, E2E_DB, E2E_ENCRYPTION_KEY } from './env';
import { E2E } from './fixtures';

process.env.APP_ENCRYPTION_KEY = E2E_ENCRYPTION_KEY;
const { encryptSecret, hashPin } = await import('@mmgc/platform');

const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${E2E_DB}`);
await admin.end();

await migrateDatabase(E2E_DATABASE_URL);

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
const [ho] = await db.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).returning();
await db.insert(concerns).values([{ code: 'AP', name: 'AP' }, { code: 'GRC', name: 'GRC' }, { code: 'MAX', name: 'MAX' }]);
for (const u of Object.values(E2E)) {
  const [s] = await db.insert(staff).values({
    name: u.name,
    mobile: u.mobile,
    pinHash: await hashPin(u.pin),
    pinIsStarter: 'starter' in u ? u.starter : false,
    branchId: ho!.id,
    department: u.roles.includes('MD') ? 'LEADERSHIP' : u.roles.includes('IT_ADMIN') ? 'IT' : 'COLLECTION',
    totpSecretEnc: 'totpSecret' in u ? encryptSecret(u.totpSecret) : null,
    totpEnabledAt: 'totpSecret' in u ? new Date() : null,
  }).returning();
  await db.insert(staffRoles).values(u.roles.map((role) => ({ staffId: s!.id, role })));
}
await pool.end();
console.log('E2E database ready.');
```

`apps/web/e2e/helpers.ts`:
```ts
import { expect, type Page } from '@playwright/test';
import { authenticator } from 'otplib';
import type { E2EUser } from './fixtures';

const lastStep = new Map<string, number>();

/** A fresh TOTP code. Waits for the next 30 s window if this secret's current code was already used. */
export async function totpCode(secret: string): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if ((lastStep.get(secret) ?? -1) >= step) {
    await new Promise((r) => setTimeout(r, (step + 1) * 30_000 - Date.now() + 250));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep.set(secret, step);
  return authenticator.generate(secret);
}

export async function login(page: Page, mobile: string, pin: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function loginAs(page: Page, user: E2EUser): Promise<void> {
  await login(page, user.mobile, user.pin);
  if (user.totpSecret) {
    await page.waitForURL('**/login/2fa');
    await page.getByLabel('6-digit code').fill(await totpCode(user.totpSecret));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.pathname.startsWith('/account/'));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

export async function logout(page: Page): Promise<void> {
  const signOut = page.getByRole('button', { name: 'Sign out' });
  if (!(await signOut.isVisible())) await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
}
```

`apps/web/playwright.config.ts`:
```ts
import { defineConfig, devices } from '@playwright/test';
import { E2E_PORT, E2E_SERVER_ENV } from './e2e/env';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${E2E_PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `pnpm build && pnpm exec next start --port ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: E2E_SERVER_ENV,
  },
});
```

- [ ] **Step 8: Write the auth E2E spec**

`apps/web/e2e/auth.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { login, loginAs, logout, totpCode } from './helpers';

test('a wrong PIN shows a clear error', async ({ page }) => {
  await login(page, E2E.it.mobile, '111112');
  await expect(page.getByRole('alert')).toContainText('do not match');
});

test('a starter PIN must be changed before anything else', async ({ page }) => {
  await login(page, E2E.collector.mobile, E2E.collector.pin);
  await page.waitForURL('**/account/pin');
  await page.goto('/');
  await page.waitForURL('**/account/pin');
  await page.getByLabel('Starter PIN').fill(E2E.collector.pin);
  await page.getByLabel('New PIN').fill('123456');
  await page.getByLabel('Type the new PIN again').fill('123456');
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await expect(page.getByText('sequence')).toBeVisible();
  await page.getByLabel('Starter PIN').fill(E2E.collector.pin);
  await page.getByLabel('New PIN').fill('583926');
  await page.getByLabel('Type the new PIN again').fill('583926');
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await page.waitForURL('**/?notice=pinChanged');
  await expect(page.getByText('Your new PIN is saved.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
});

test('an MD signs in with 2-step verification and sees admin menus', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();
  for (const name of ['Gold rate', 'Staff', 'Settings', 'Audit log']) {
    await expect(page.getByRole('link', { name })).toBeVisible();
  }
});

test('an MD without 2-step verification must set it up first', async ({ page }) => {
  await login(page, E2E.newMd.mobile, E2E.newMd.pin);
  await page.waitForURL('**/account/2fa');
  await page.getByRole('button', { name: 'Show QR code' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await page.getByLabel('6-digit code from the app').fill(await totpCode(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.waitForURL('**/?notice=totpOn');
  await expect(page.getByText('2-step verification is on.')).toBeVisible();
});

test('signing out ends the session', async ({ page }) => {
  await loginAs(page, E2E.it);
  await logout(page);
  await page.goto('/');
  await page.waitForURL('**/login');
});
```

- [ ] **Step 9: Run E2E**

Run:
```bash
docker compose up -d postgres
pnpm --filter @mmgc/web exec playwright install chromium
pnpm test:e2e
```
Expected: 5 passed.

- [ ] **Step 10: Commit**

```bash
git add -A
git commit -m "feat(web): sign-in with PIN and 2FA, forced PIN change, app shell, My actions, E2E harness

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Dense data table and side panel (client feedback F1/F2)

**Files:**
- Create:
  - `packages/ui/src/table-meta.ts`
  - `packages/ui/src/data-table.tsx`
  - `packages/ui/src/side-panel.tsx`
  - `apps/web/src/lib/sort.ts`
  - `apps/web/src/components/use-list-panel.ts`
  - `apps/web/src/components/confirm-button.tsx`
- Modify: `packages/ui/src/index.ts`
- Test:
  - `packages/ui/src/data-table.test.tsx`
  - `packages/ui/src/side-panel.test.tsx`
  - `apps/web/src/lib/sort.test.ts`

**Interfaces:**
- Produces (`@mmgc/ui`):
  - `DataTable<T>(props)` with props:
    - `{ columns: ColumnDef<T, any>[]; data: T[]; getRowId: (r: T) => string; caption: string; emptyText: string; numberLabel?: string; activeRowId?: string | null; sorting?: SortingState; onSortingChange?: (s: SortingState) => void; onRowOpen?: (id: string) => void; onOrderChange?: (ids: string[]) => void }`
    - It renders a running number column and `data-label` cells for phone cards.
  - `SidePanel(props)` with props:
    - `{ open: boolean; title: string; subtitle?: string; onClose(): void; onPrev?(): void; onNext?(): void; position?: { index: number; total: number }; expandHref?: string; labels: { close; prev; next; expand; position: (i, total) => string }; children }`
  - Column `meta`: `{ label?: string; align?: 'right' }`
- Produces (web):
  - `parseSort(s: string | null): SortingState`
  - `formatSort(s: SortingState): string | null`
  - `useListPanel()` → `{ openId, open(id), replaceOpen(id), close(), sorting, setSorting(s), hrefWith(updates) }`
  - `ConfirmButton({ label, confirmLabel, variant?, name?, value? })`: two-step submit button (no browser `confirm`)

- [ ] **Step 1: Write the failing tests**

`packages/ui/src/data-table.test.tsx`:
```tsx
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import { useState } from 'react';
import type { SortingState } from '@tanstack/react-table';
import { DataTable } from './data-table';

type Row = { id: string; name: string; ltv: number };
const data: Row[] = [
  { id: 'a', name: 'Andavar', ltv: 131 },
  { id: 'b', name: 'Mission Sports', ltv: 141 },
  { id: 'c', name: 'Natarajan', ltv: 133 },
];
const columns: ColumnDef<Row, unknown>[] = [
  { id: 'name', accessorKey: 'name', header: 'Name', meta: { label: 'Name' } },
  { id: 'ltv', accessorKey: 'ltv', header: 'LTV', meta: { label: 'LTV', align: 'right' } },
];

function Harness(props: { onOpen?: (id: string) => void; onOrder?: (ids: string[]) => void; active?: string }) {
  const [sorting, setSorting] = useState<SortingState>([]);
  return (
    <DataTable
      columns={columns} data={data} getRowId={(r) => r.id} caption="Loans" emptyText="None"
      sorting={sorting} onSortingChange={setSorting} onRowOpen={props.onOpen} onOrderChange={props.onOrder}
      activeRowId={props.active}
    />
  );
}

const firstCells = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));

describe('DataTable', () => {
  it('numbers rows 1..n in the current order, even after sorting (F1)', () => {
    const onOrder = vi.fn();
    render(<Harness onOrder={onOrder} />);
    expect(firstCells().map((c) => c[0])).toEqual(['1', '2', '3']);
    // TanStack sorts number columns highest-first on the first click.
    fireEvent.click(screen.getByRole('button', { name: /LTV/ }));
    expect(firstCells().map((c) => [c[0], c[1]])).toEqual([['1', 'Mission Sports'], ['2', 'Natarajan'], ['3', 'Andavar']]);
    expect(onOrder).toHaveBeenLastCalledWith(['b', 'c', 'a']);
  });
  it('opens a row on click and on Enter, and marks the active row', () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} active="c" />);
    const rows = screen.getAllByRole('row').slice(1);
    fireEvent.click(rows[1]!);
    fireEvent.keyDown(rows[0]!, { key: 'Enter' });
    expect(onOpen.mock.calls.map((c) => c[0])).toEqual(['b', 'a']);
    expect(rows[2]!.getAttribute('data-active')).toBe('true');
  });
  it('labels cells for the phone card layout and shows the empty state', () => {
    const { container, rerender } = render(<Harness />);
    expect(container.querySelector('td[data-label="LTV"]')).not.toBeNull();
    rerender(<DataTable columns={columns} data={[]} getRowId={(r) => r.id} caption="Loans" emptyText="None here" />);
    expect(screen.getByText('None here')).toBeTruthy();
  });
});
```

`packages/ui/src/side-panel.test.tsx`:
```tsx
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SidePanel } from './side-panel';

const labels = { close: 'Close', prev: 'Previous', next: 'Next', expand: 'Open full page', position: (i: number, t: number) => `${i} of ${t}` };

describe('SidePanel', () => {
  it('closes on Escape and moves with arrow keys (F2)', () => {
    const onClose = vi.fn(), onPrev = vi.fn(), onNext = vi.fn();
    render(
      <SidePanel open title="Srinivasan Guarantor" onClose={onClose} onPrev={onPrev} onNext={onNext} position={{ index: 6, total: 1845 }} labels={labels}>
        <input aria-label="note" />
      </SidePanel>,
    );
    expect(screen.getByRole('dialog', { name: 'Srinivasan Guarantor' })).toBeTruthy();
    expect(screen.getByText('7 of 1845')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect([onNext.mock.calls.length, onPrev.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1, 1]);
  });
  it('ignores arrow keys while typing in a field', () => {
    const onNext = vi.fn();
    render(<SidePanel open title="X" onClose={() => {}} onNext={onNext} labels={labels}><input aria-label="note" /></SidePanel>);
    fireEvent.keyDown(screen.getByLabelText('note'), { key: 'ArrowDown' });
    expect(onNext).not.toHaveBeenCalled();
  });
  it('renders nothing when closed', () => {
    render(<SidePanel open={false} title="X" onClose={() => {}} labels={labels}>x</SidePanel>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
```

`apps/web/src/lib/sort.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { formatSort, parseSort } from './sort';

describe('sort param', () => {
  it('round-trips', () => {
    expect(parseSort('ltv.desc')).toEqual([{ id: 'ltv', desc: true }]);
    expect(parseSort('name.asc')).toEqual([{ id: 'name', desc: false }]);
    expect(formatSort([{ id: 'ltv', desc: true }])).toBe('ltv.desc');
    expect(formatSort([])).toBeNull();
  });
  it('ignores junk', () => {
    expect(parseSort(null)).toEqual([]);
    expect(parseSort('bad')).toEqual([]);
    expect(parseSort('x.sideways')).toEqual([]);
  });
});
```

Run: `pnpm vitest run --project ui --project web`
Expected: FAIL.

- [ ] **Step 2: Implement**

`packages/ui/src/table-meta.ts`:
```ts
import type { RowData } from '@tanstack/react-table';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Label used on phone cards (and as aria text). */
    label?: string;
    align?: 'right';
  }
}

export {};
```

`packages/ui/src/data-table.tsx`:
```tsx
'use client';
import { useEffect, useMemo } from 'react';
import {
  flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState,
} from '@tanstack/react-table';
import './table-meta';
import { cn } from './cn';

export interface DataTableProps<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<T, any>[];
  data: T[];
  getRowId: (row: T) => string;
  caption: string;
  emptyText: string;
  numberLabel?: string;
  activeRowId?: string | null;
  sorting?: SortingState;
  onSortingChange?: (s: SortingState) => void;
  onRowOpen?: (id: string) => void;
  onOrderChange?: (ids: string[]) => void;
}

export function DataTable<T>({
  columns, data, getRowId, caption, emptyText, numberLabel = '#', activeRowId, sorting, onSortingChange, onRowOpen, onOrderChange,
}: DataTableProps<T>) {
  const table = useReactTable({
    data,
    columns,
    getRowId: (r) => getRowId(r),
    state: { sorting: sorting ?? [] },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting ?? []) : updater;
      onSortingChange?.(next);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: true,
  });
  const rows = table.getRowModel().rows;
  const orderKey = rows.map((r) => r.id).join('|');
  const orderedIds = useMemo(() => (orderKey ? orderKey.split('|') : []), [orderKey]);

  useEffect(() => {
    onOrderChange?.(orderedIds);
  }, [orderedIds, onOrderChange]);

  useEffect(() => {
    if (!activeRowId) return;
    const el = document.querySelector(`[data-row-id="${CSS.escape(activeRowId)}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeRowId]);

  const colCount = columns.length + 1;
  return (
    <div className="overflow-auto rounded-xl border border-line bg-surface sm:max-h-[calc(100dvh-13rem)]">
      <table data-cards className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-10 bg-sunken text-left text-xs uppercase tracking-wide text-muted">
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              <th scope="col" className="w-12 px-3 py-2.5 text-right font-semibold">{numberLabel}</th>
              {hg.headers.map((h) => {
                const dir = h.column.getIsSorted();
                const right = h.column.columnDef.meta?.align === 'right';
                const content = flexRender(h.column.columnDef.header, h.getContext());
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                    className={cn('px-3 py-2.5 font-semibold', right && 'text-right')}
                  >
                    {h.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={h.column.getToggleSortingHandler()}
                        className={cn('inline-flex items-center gap-1 uppercase hover:text-ink', right && 'flex-row-reverse')}
                      >
                        {content}
                        <span aria-hidden className="text-[0.6rem]">{dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}</span>
                      </button>
                    ) : (
                      content
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-10 text-center text-muted">{emptyText}</td>
            </tr>
          ) : (
            rows.map((row, i) => (
              <tr
                key={row.id}
                data-row-id={row.id}
                data-active={row.id === activeRowId ? 'true' : undefined}
                tabIndex={onRowOpen ? 0 : undefined}
                onClick={onRowOpen ? () => onRowOpen(row.id) : undefined}
                onKeyDown={onRowOpen ? (e) => { if (e.key === 'Enter') onRowOpen(row.id); } : undefined}
                className={cn(
                  'border-t border-line data-[active=true]:bg-navy-soft',
                  onRowOpen && 'cursor-pointer hover:bg-sunken focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                )}
              >
                <td data-label={numberLabel} className="px-3 py-2 text-right tabular-nums text-muted">{i + 1}</td>
                {row.getVisibleCells().map((c) => (
                  <td
                    key={c.id}
                    data-label={c.column.columnDef.meta?.label}
                    className={cn('px-3 py-2 align-top', c.column.columnDef.meta?.align === 'right' && 'text-right tabular-nums')}
                  >
                    {flexRender(c.column.columnDef.cell, c.getContext())}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
```

`packages/ui/src/side-panel.tsx`:
```tsx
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
  open, title, subtitle, onClose, onPrev, onNext, position, expandHref, labels, children,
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
  children: ReactNode;
}) {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Move focus to the heading only when the panel opens or shows a different record,
  // not on every re-render (e.g. after a save inside the panel).
  useEffect(() => {
    if (open) headingRef.current?.focus();
  }, [open, title]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (!isTyping(e.target) && e.key === 'ArrowDown' && onNext) { e.preventDefault(); onNext(); }
      else if (!isTyping(e.target) && e.key === 'ArrowUp' && onPrev) { e.preventDefault(); onPrev(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, onNext, onPrev]);

  if (!open) return null;
  const btn = 'rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-sunken disabled:opacity-40';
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
          {expandHref && <a className={cn(btn, 'hidden sm:inline')} href={expandHref}>{labels.expand}</a>}
          <button type="button" className={btn} onClick={onClose} aria-label={labels.close}>✕</button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">{children}</div>
    </div>
  );
}
```

Append to `packages/ui/src/index.ts`:
```ts
export * from './table-meta';
export * from './data-table';
export * from './side-panel';
```

`apps/web/src/lib/sort.ts`:
```ts
import type { SortingState } from '@tanstack/react-table';

export function parseSort(s: string | null | undefined): SortingState {
  const m = /^([\w-]+)\.(asc|desc)$/.exec(s ?? '');
  return m ? [{ id: m[1]!, desc: m[2] === 'desc' }] : [];
}

export function formatSort(s: SortingState): string | null {
  const first = s[0];
  return first ? `${first.id}.${first.desc ? 'desc' : 'asc'}` : null;
}
```

`apps/web/src/components/use-list-panel.ts`:
```ts
'use client';
import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SortingState } from '@tanstack/react-table';
import { formatSort, parseSort } from '@/lib/sort';

/**
 * List + side-panel state in the URL.
 * - open(id) pushes a history entry, so Back closes the panel (F2).
 * - replaceOpen(id) is used for ↑/↓ so history is not flooded.
 * - Navigation never scrolls the list.
 */
export function useListPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paramString = params.toString();

  const hrefWith = useCallback(
    (updates: Record<string, string | null>) => {
      const p = new URLSearchParams(paramString);
      for (const [k, v] of Object.entries(updates)) {
        if (v === null) p.delete(k);
        else p.set(k, v);
      }
      const qs = p.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [paramString, pathname],
  );

  const sorting = useMemo(() => parseSort(params.get('sort')), [params]);

  return {
    openId: params.get('open'),
    sorting,
    hrefWith,
    open: (id: string) => router.push(hrefWith({ open: id }), { scroll: false }),
    replaceOpen: (id: string) => router.replace(hrefWith({ open: id }), { scroll: false }),
    close: () => router.push(hrefWith({ open: null }), { scroll: false }),
    setSorting: (s: SortingState) => router.replace(hrefWith({ sort: formatSort(s) }), { scroll: false }),
  };
}
```

`apps/web/src/components/confirm-button.tsx`:
```tsx
'use client';
import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonVariant } from '@mmgc/ui';

/** Two-step submit: first click arms, second click submits. Replaces browser confirm(). */
export function ConfirmButton({
  label, confirmLabel, cancelLabel, variant = 'danger',
}: {
  label: string;
  confirmLabel: string;
  cancelLabel: string;
  variant?: ButtonVariant;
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
      <Button type="submit" variant={variant} disabled={pending}>{confirmLabel}</Button>
      <Button variant="ghost" onClick={() => setArmed(false)}>{cancelLabel}</Button>
    </span>
  );
}
```

- [ ] **Step 3: Run the tests to verify they pass**

Run: `pnpm vitest run --project ui --project web`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat(ui): dense data table with running numbers and side panel with keyboard navigation

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: Staff administration and branches & concerns screens

**Files:**
- Create:
  - `apps/web/src/app/(app)/admin/staff/{page.tsx,staff-list.tsx,staff-forms.tsx,actions.ts}`
  - `apps/web/src/app/(app)/admin/org/{page.tsx,org-forms.tsx,actions.ts}`
- Test: `apps/web/e2e/staff.spec.ts`

**Interfaces:**
- Consumes: `listStaff`, `getStaff`, `createStaff`, `updateStaff`, `setStaffRoles`, `setStaffActive`, `resetStaffPin`, `resetStaffTotp`, `isPrivilegedRole`, `listBranches`, `createBranch`, `updateBranch`, `listConcerns`, `createConcern`, `updateConcern`, `NotFoundError`, `ROLES`, `DEPARTMENTS`; `DataTable`, `SidePanel`, `useListPanel`, `ConfirmButton`, `runAction`.
- Produces: routes `/admin/staff` (list, `?open=<id>|new`, `?q=`, `?inactive=1`, `?sort=`) and `/admin/org`.

- [ ] **Step 1: Write the failing E2E spec**

`apps/web/e2e/staff.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { login, loginAs, logout } from './helpers';

test('IT Admin adds a collector; the starter PIN works once', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Staff' }).click();
  await page.getByRole('link', { name: 'Add staff' }).click();
  const panel = page.getByRole('dialog', { name: 'Add staff' });
  await panel.getByLabel('Name').fill('Anand Kumar');
  await panel.getByLabel('Mobile').fill('9843100001');
  await panel.getByLabel('Department').selectOption('COLLECTION');
  await panel.getByRole('checkbox', { name: 'Collection' }).check();
  await expect(panel.getByRole('checkbox', { name: 'Managing Director' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Create staff member' }).click();
  const notice = panel.getByText(/Give this starter PIN to Anand Kumar in person: \d{6}/);
  await expect(notice).toBeVisible();
  const pin = (await notice.textContent())!.match(/(\d{6})/)![1]!;
  await logout(page);
  await login(page, '9843100001', pin);
  await page.waitForURL('**/account/pin');
});

test('the list keeps its place: running numbers, panel, back, arrow keys (F1, F2)', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/staff?sort=name.desc');
  const rows = page.locator('tbody tr');
  await expect(rows.first().locator('td').first()).toHaveText('1');
  await rows.nth(1).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=/);
  const firstTitle = await panel.getByRole('heading').textContent();
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('heading')).not.toHaveText(firstTitle!);
  await expect(rows.nth(2)).toHaveAttribute('data-active', 'true');
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/sort=name\.desc/);
});

test('an IT Admin cannot change their own roles or reset an MD', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.goto('/admin/staff?q=Imran');
  await page.locator('tbody tr').first().click();
  await expect(page.getByText('This is your own account.')).toBeVisible();
  await page.goto('/admin/staff?q=Meena');
  await page.locator('tbody tr').first().click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Reset PIN' }).click();
  await panel.getByRole('button', { name: 'Yes, reset their PIN' }).click();
  await expect(panel.getByRole('alert')).toContainText('Only an MD');
});

test('branches and concerns', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Branches & concerns' }).click();
  await page.getByLabel('Code').first().fill('cbe2');
  await page.getByLabel('Name').first().fill('Coimbatore Gandhipuram');
  await page.getByRole('button', { name: 'Add branch' }).click();
  await expect(page.getByRole('cell', { name: 'CBE2' })).toBeVisible();
});
```

Run: `pnpm test:e2e -- staff.spec.ts`
Expected: FAIL (routes missing → 404).

- [ ] **Step 2: Staff server actions**

`apps/web/src/app/(app)/admin/staff/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  createStaff, resetStaffPin, resetStaffTotp, setStaffActive, setStaffRoles, updateStaff,
} from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, runAction, str, strs } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'admin.staff.manage' });
const details = (fd: FormData) => ({
  name: str(fd, 'name'),
  branchId: str(fd, 'branchId'),
  department: str(fd, 'department'),
  isDepartmentHead: bool(fd, 'isDepartmentHead'),
});

export async function createStaffAction(_p: ActionState, fd: FormData): Promise<ActionState<{ staffId: string; starterPin: string; name: string }>> {
  const user = await gate();
  return runAction(async () => {
    const r = await createStaff(getDb(), user.actor, { ...details(fd), mobile: str(fd, 'mobile'), roles: strs(fd, 'roles') });
    revalidatePath('/admin/staff');
    return { data: { ...r, name: str(fd, 'name') } };
  });
}

export async function updateStaffAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('common');
  return runAction(async () => {
    await updateStaff(getDb(), user.actor, str(fd, 'staffId'), details(fd));
    revalidatePath('/admin/staff');
    return { message: t('saved') };
  });
}

export async function setRolesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  return runAction(async () => {
    await setStaffRoles(getDb(), user.actor, str(fd, 'staffId'), strs(fd, 'roles'));
    revalidatePath('/admin/staff');
    return { message: t('rolesSaved') };
  });
}

export async function setActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  const active = str(fd, 'active') === 'true';
  return runAction(async () => {
    await setStaffActive(getDb(), user.actor, str(fd, 'staffId'), active);
    revalidatePath('/admin/staff');
    return { message: active ? t('activated') : t('deactivated') };
  });
}

export async function resetPinAction(_p: ActionState, fd: FormData): Promise<ActionState<{ starterPin: string }>> {
  const user = await gate();
  return runAction(async () => {
    const r = await resetStaffPin(getDb(), user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { data: r };
  });
}

export async function resetTotpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  return runAction(async () => {
    await resetStaffTotp(getDb(), user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { message: t('reset2faDone') };
  });
}
```

- [ ] **Step 3: Staff forms (client)**

`apps/web/src/app/(app)/admin/staff/staff-forms.tsx`:
```tsx
'use client';
import Link from 'next/link';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { DEPARTMENTS, ROLES, type Department, type Role } from '@mmgc/domain';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { IDLE, type ActionState } from '@/lib/action-state';
import {
  createStaffAction, resetPinAction, resetTotpAction, setActiveAction, setRolesAction, updateStaffAction,
} from './actions';

const PRIVILEGED: Role[] = ['MD', 'OH', 'IT_ADMIN'];

export interface BranchOption { id: string; name: string }
export interface StaffDetailData {
  id: string;
  name: string;
  mobile: string;
  branchId: string;
  department: Department;
  isDepartmentHead: boolean;
  active: boolean;
  roles: Role[];
}

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

function DetailFields({ branches, defaults, fieldErrors }: { branches: BranchOption[]; defaults?: Partial<StaffDetailData>; fieldErrors: Record<string, string> }) {
  const t = useTranslations();
  return (
    <>
      <Field label={t('staff.name')} htmlFor="name" error={fieldErrors.name}>
        <Input id="name" name="name" defaultValue={defaults?.name} required aria-invalid={!!fieldErrors.name} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('staff.branch')} htmlFor="branchId" error={fieldErrors.branchId}>
          <Select id="branchId" name="branchId" defaultValue={defaults?.branchId ?? branches[0]?.id}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label={t('staff.department')} htmlFor="department" error={fieldErrors.department}>
          <Select id="department" name="department" defaultValue={defaults?.department ?? 'OPERATIONS'}>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{t(`departments.${d}`)}</option>)}
          </Select>
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isDepartmentHead" defaultChecked={defaults?.isDepartmentHead} className="size-4" />
        {t('staff.isHead')}
      </label>
    </>
  );
}

function RoleChecks({ selected, canGrantPrivileged, error }: { selected: Role[]; canGrantPrivileged: boolean; error?: string }) {
  const t = useTranslations();
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('staff.roles')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {ROLES.map((r) => {
          const locked = PRIVILEGED.includes(r) && !canGrantPrivileged;
          return (
            <label key={r} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="roles" value={r} defaultChecked={selected.includes(r)} disabled={locked} className="size-4" />
              {t(`roles.${r}`)}
            </label>
          );
        })}
      </div>
      {!canGrantPrivileged && <p className="text-xs text-muted">{t('staff.privilegedHint')}</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </fieldset>
  );
}

export function CreateStaffForm({ branches, canGrantPrivileged }: { branches: BranchOption[]; canGrantPrivileged: boolean }) {
  const t = useTranslations();
  const [state, action] = useActionState(createStaffAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (state.status === 'ok' && state.data) {
    return (
      <div className="space-y-4">
        <Alert tone="ok">{t('staff.starterPinNotice', { name: state.data.name, pin: state.data.starterPin })}</Alert>
        <p className="text-sm text-muted">{t('staff.starterPinOnce')}</p>
        <Link className="text-sm text-accent underline" href={`/admin/staff?open=${state.data.staffId}`} scroll={false}>
          {t('staff.openStaff')}
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <DetailFields branches={branches} fieldErrors={fe} />
      <Field label={t('staff.mobile')} htmlFor="mobile" error={fe.mobile}>
        <Input id="mobile" name="mobile" inputMode="tel" required aria-invalid={!!fe.mobile} />
      </Field>
      <RoleChecks selected={[]} canGrantPrivileged={canGrantPrivileged} error={fe.roles} />
      {state.status === 'error' && !Object.keys(fe).length && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton>{t('staff.create')}</SubmitButton>
    </form>
  );
}

export function StaffDetail({
  staff, branches, canGrantPrivileged, isSelf,
}: { staff: StaffDetailData; branches: BranchOption[]; canGrantPrivileged: boolean; isSelf: boolean }) {
  const t = useTranslations();
  const [upd, updAction] = useActionState(updateStaffAction, IDLE);
  const [roles, rolesAction] = useActionState(setRolesAction, IDLE);
  const [pin, pinAction] = useActionState(resetPinAction, IDLE);
  const [totp, totpAction] = useActionState(resetTotpAction, IDLE);
  const [act, actAction] = useActionState(setActiveAction, IDLE);
  const hidden = <input type="hidden" name="staffId" value={staff.id} />;
  const fe = upd.status === 'error' ? upd.fieldErrors ?? {} : {};

  return (
    <div className="space-y-8">
      <p className="text-sm text-muted tabular-nums">{staff.mobile}</p>
      {isSelf && <Alert tone="info">{t('staff.selfNote')}</Alert>}

      {!isSelf && (
        <section className="space-y-4">
          <h3 className="font-serif text-lg">{t('staff.details')}</h3>
          <form action={updAction} className="space-y-4">
            {hidden}
            <DetailFields branches={branches} defaults={staff} fieldErrors={fe} />
            <Result state={upd} />
            <SubmitButton variant="secondary">{t('staff.saveDetails')}</SubmitButton>
          </form>
        </section>
      )}

      {!isSelf && (
        <section className="space-y-4">
          <h3 className="font-serif text-lg">{t('staff.rolesTitle')}</h3>
          <form action={rolesAction} className="space-y-4">
            {hidden}
            <RoleChecks selected={staff.roles} canGrantPrivileged={canGrantPrivileged} />
            <Result state={roles} />
            <SubmitButton variant="secondary">{t('staff.saveRoles')}</SubmitButton>
          </form>
        </section>
      )}

      {!isSelf && (
        <section className="space-y-3">
          <h3 className="font-serif text-lg">{t('staff.security')}</h3>
          <form action={pinAction} className="space-y-2">
            {hidden}
            <ConfirmButton label={t('staff.resetPin')} confirmLabel={t('staff.resetPinConfirm')} cancelLabel={t('common.cancel')} />
            {pin.status === 'ok' && pin.data && (
              <Alert tone="ok">{t('staff.starterPinNotice', { name: staff.name, pin: pin.data.starterPin })}</Alert>
            )}
            {pin.status === 'error' && <Alert tone="danger">{pin.message}</Alert>}
          </form>
          <form action={totpAction} className="space-y-2">
            {hidden}
            <ConfirmButton label={t('staff.reset2fa')} confirmLabel={t('staff.reset2faConfirm')} cancelLabel={t('common.cancel')} />
            <Result state={totp} />
          </form>
          <form action={actAction} className="space-y-2">
            {hidden}
            <input type="hidden" name="active" value={staff.active ? 'false' : 'true'} />
            {staff.active ? (
              <ConfirmButton label={t('staff.deactivate')} confirmLabel={t('staff.deactivateConfirm')} cancelLabel={t('common.cancel')} />
            ) : (
              <SubmitButton variant="secondary">{t('staff.activate')}</SubmitButton>
            )}
            <Result state={act} />
          </form>
        </section>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Staff list (client) and page (server)**

`apps/web/src/app/(app)/admin/staff/staff-list.tsx`:
```tsx
'use client';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { Department, Role } from '@mmgc/domain';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface StaffListRow {
  id: string;
  name: string;
  mobile: string;
  branchName: string;
  department: Department;
  roles: Role[];
  active: boolean;
  locked: boolean;
  pinIsStarter: boolean;
  totpEnabled: boolean;
}

export function StaffList({ rows, panelTitle, children }: { rows: StaffListRow[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<StaffListRow, unknown>[]>(() => [
    {
      id: 'name', accessorKey: 'name', header: t('staff.name'), meta: { label: t('staff.name') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.name}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.mobile}</p>
        </div>
      ),
    },
    {
      id: 'roles', header: t('staff.roles'), enableSorting: false, meta: { label: t('staff.roles') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          {row.original.roles.map((r) => <Badge key={r} tone="navy">{t(`roles.${r}`)}</Badge>)}
        </div>
      ),
    },
    { id: 'department', accessorFn: (r) => t(`departments.${r.department}`), header: t('staff.department'), meta: { label: t('staff.department') } },
    { id: 'branch', accessorKey: 'branchName', header: t('staff.branch'), meta: { label: t('staff.branch') } },
    {
      id: 'status', header: t('staff.status'), enableSorting: false, meta: { label: t('staff.status') },
      cell: ({ row: { original: s } }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          {!s.active && <Badge tone="neutral">{t('staff.statusInactive')}</Badge>}
          {s.locked && <Badge tone="danger">{t('staff.statusLocked')}</Badge>}
          {s.pinIsStarter && <Badge tone="warn">{t('staff.statusStarterPin')}</Badge>}
          {s.totpEnabled && <Badge tone="ok">{t('staff.status2fa')}</Badge>}
        </div>
      ),
    },
  ], [t]);

  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={t('staff.title')}
        emptyText={t('staff.empty')}
        numberLabel={t('common.number')}
        activeRowId={panel.openId}
        sorting={panel.sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={panel.open}
        onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!panel.openId}
        title={panelTitle}
        onClose={panel.close}
        onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined}
        onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}
```

`apps/web/src/app/(app)/admin/staff/page.tsx`:
```tsx
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, getStaff, listBranches, listStaff, type StaffRow } from '@mmgc/platform';
import { Input, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateStaffForm, StaffDetail } from './staff-forms';
import { StaffList } from './staff-list';

type SP = Promise<{ q?: string; inactive?: string; open?: string; sort?: string }>;

export default async function StaffPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'admin.staff.manage' });
  const sp = await searchParams;
  const t = await getTranslations('staff');
  const db = getDb();
  const [rows, branches] = await Promise.all([
    listStaff(db, { q: sp.q, includeInactive: sp.inactive === '1' }),
    listBranches(db, { activeOnly: true }),
  ]);
  let selected: StaffRow | null = null;
  if (sp.open && sp.open !== 'new') {
    try {
      selected = await getStaff(db, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
  }
  const isMd = user.roles.includes('MD');
  const branchOptions = branches.map((b) => ({ id: b.id, name: b.name }));

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { count: rows.length })}
        actions={<Link href="/admin/staff?open=new" scroll={false} className={buttonClass()}>{t('add')}</Link>}
      />
      <form className="flex flex-wrap items-center gap-3" role="search">
        <label className="sr-only" htmlFor="staff-q">{t('searchStaff')}</label>
        <Input id="staff-q" name="q" defaultValue={sp.q} placeholder={t('searchStaff')} className="max-w-xs" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="inactive" value="1" defaultChecked={sp.inactive === '1'} className="size-4" />
          {t('showInactive')}
        </label>
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('filter')}</button>
      </form>
      <StaffList
        rows={rows.map((r) => ({
          id: r.id, name: r.name, mobile: r.mobile, branchName: r.branchName, department: r.department, roles: r.roles,
          active: r.active, locked: r.locked, pinIsStarter: r.pinIsStarter, totpEnabled: r.totpEnabled,
        }))}
        panelTitle={sp.open === 'new' ? t('add') : selected?.name ?? ''}
      >
        {sp.open === 'new' ? (
          <CreateStaffForm branches={branchOptions} canGrantPrivileged={isMd} />
        ) : selected ? (
          <StaffDetail
            key={selected.id}
            staff={{
              id: selected.id, name: selected.name, mobile: selected.mobile, branchId: selected.branchId,
              department: selected.department, isDepartmentHead: selected.isDepartmentHead, active: selected.active, roles: selected.roles,
            }}
            branches={branchOptions}
            canGrantPrivileged={isMd}
            isSelf={selected.id === user.staff.id}
          />
        ) : null}
      </StaffList>
    </div>
  );
}
```

- [ ] **Step 5: Branches & concerns**

`apps/web/src/app/(app)/admin/org/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { createBranch, createConcern, updateBranch, updateConcern } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'admin.org.manage' });

async function done(): Promise<{ message: string }> {
  revalidatePath('/admin/org');
  return { message: (await getTranslations('common'))('saved') };
}

export async function createBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await createBranch(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name'), address: str(fd, 'address') });
    return done();
  });
}

export async function updateBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await updateBranch(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), address: str(fd, 'address'), active: bool(fd, 'active') });
    return done();
  });
}

export async function createConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await createConcern(getDb(), u.actor, { code: str(fd, 'code'), name: str(fd, 'name') });
    return done();
  });
}

export async function updateConcernAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await updateConcern(getDb(), u.actor, str(fd, 'id'), { name: str(fd, 'name'), active: bool(fd, 'active') });
    return done();
  });
}
```

`apps/web/src/app/(app)/admin/org/org-forms.tsx`:
```tsx
'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE, type ActionState } from '@/lib/action-state';
import { createBranchAction, createConcernAction, updateBranchAction, updateConcernAction } from './actions';

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

export function CreateBranchForm() {
  const t = useTranslations('org');
  const [state, action] = useActionState(createBranchAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="b-code" hint={t('codeHintBranch')} error={fe.code}>
        <Input id="b-code" name="code" required />
      </Field>
      <Field label={t('name')} htmlFor="b-name" error={fe.name}>
        <Input id="b-name" name="name" required />
      </Field>
      <Field label={t('address')} htmlFor="b-address">
        <Input id="b-address" name="address" />
      </Field>
      <SubmitButton>{t('addBranch')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditBranchForm({ branch }: { branch: { id: string; name: string; address: string; active: boolean } }) {
  const t = useTranslations();
  const [state, action] = useActionState(updateBranchAction, IDLE);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
      <input type="hidden" name="id" value={branch.id} />
      <Field label={t('org.name')} htmlFor={`bn-${branch.id}`}><Input id={`bn-${branch.id}`} name="name" defaultValue={branch.name} /></Field>
      <Field label={t('org.address')} htmlFor={`ba-${branch.id}`}><Input id={`ba-${branch.id}`} name="address" defaultValue={branch.address} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={branch.active} className="size-4" />{t('org.active')}</label>
      <SubmitButton variant="secondary">{t('common.save')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state} /></div>
    </form>
  );
}

export function CreateConcernForm() {
  const t = useTranslations('org');
  const [state, action] = useActionState(createConcernAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[8rem_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="c-code" hint={t('codeHintConcern')} error={fe.code}><Input id="c-code" name="code" required /></Field>
      <Field label={t('name')} htmlFor="c-name" error={fe.name}><Input id="c-name" name="name" required /></Field>
      <SubmitButton>{t('addConcern')}</SubmitButton>
      <div className="sm:col-span-3"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditConcernForm({ concern }: { concern: { id: string; name: string; active: boolean } }) {
  const t = useTranslations();
  const [state, action] = useActionState(updateConcernAction, IDLE);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
      <input type="hidden" name="id" value={concern.id} />
      <Field label={t('org.name')} htmlFor={`cn-${concern.id}`}><Input id={`cn-${concern.id}`} name="name" defaultValue={concern.name} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={concern.active} className="size-4" />{t('org.active')}</label>
      <SubmitButton variant="secondary">{t('common.save')}</SubmitButton>
      <div className="sm:col-span-3"><Result state={state} /></div>
    </form>
  );
}
```

`apps/web/src/app/(app)/admin/org/page.tsx`:
```tsx
import { getTranslations } from 'next-intl/server';
import { listBranches, listConcerns } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateBranchForm, CreateConcernForm, EditBranchForm, EditConcernForm } from './org-forms';

export default async function OrgPage() {
  await requireUser({ permission: 'admin.org.manage' });
  const t = await getTranslations();
  const db = getDb();
  const [branches, concerns] = await Promise.all([listBranches(db), listConcerns(db)]);
  const status = (active: boolean) => (active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge>{t('common.inactive')}</Badge>);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('org.title')} subtitle={t('org.subtitle')} />
      <Card>
        <CardHeader title={t('org.branches')} />
        <CardBody className="space-y-4">
          <CreateBranchForm />
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th className="py-2">{t('org.code')}</th><th>{t('org.name')}</th><th>{t('org.address')}</th><th /></tr>
            </thead>
            <tbody>
              {branches.map((b) => (
                <tr key={b.id} className="border-t border-line align-top">
                  <td className="py-2 font-mono">{b.code}</td>
                  <td className="py-2">{b.name}</td>
                  <td className="py-2 text-muted">{b.address}</td>
                  <td className="py-2 text-right">
                    <details>
                      <summary className="cursor-pointer text-accent">{status(b.active)} {t('common.edit')}</summary>
                      <div className="pt-3 text-left"><EditBranchForm branch={b} /></div>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('org.concerns')} />
        <CardBody className="space-y-4">
          <CreateConcernForm />
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th className="py-2">{t('org.code')}</th><th>{t('org.name')}</th><th /></tr>
            </thead>
            <tbody>
              {concerns.map((c) => (
                <tr key={c.id} className="border-t border-line align-top">
                  <td className="py-2 font-mono">{c.code}</td>
                  <td className="py-2">{c.name}</td>
                  <td className="py-2 text-right">
                    <details>
                      <summary className="cursor-pointer text-accent">{status(c.active)} {t('common.edit')}</summary>
                      <div className="pt-3 text-left"><EditConcernForm concern={c} /></div>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
```

- [ ] **Step 6: Run E2E and commit**

Run: `pnpm test:e2e`
Expected: auth + staff specs pass.

```bash
git add -A
git commit -m "feat(web): staff administration with side panel, branches and concerns

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: Settings, schemes, gold rates, audit log and search screens

**Files:**
- Create:
  - `apps/web/src/app/(app)/admin/settings/{page.tsx,settings-forms.tsx,actions.ts}`
  - `apps/web/src/app/(app)/admin/schemes/{page.tsx,scheme-list.tsx,scheme-form.tsx,actions.ts}`
  - `apps/web/src/app/(app)/admin/gold-rates/{page.tsx,rate-forms.tsx,actions.ts}`
  - `apps/web/src/app/(app)/admin/audit/page.tsx`
  - `apps/web/src/app/(app)/search/page.tsx`
- Test:
  - `apps/web/e2e/settings.spec.ts`
  - `apps/web/e2e/gold-rates.spec.ts`

**Interfaces:**
- Consumes:
  - **platform:** `listSettings`, `updateSetting`, `SETTING_KEYS`, `TEMPLATE_PLACEHOLDERS`, `listConcerns`, `listAudit`, `verifyAuditChain`, `listStaff`, `can`
  - **lending:** `listSchemes`, `getScheme`, `createScheme`, `addSchemeVersion`, `setSchemeActive`, `proposeGoldRate`, `decideGoldRate`, `currentGoldRates`, `listGoldRates`, `pendingGoldRatesFor`
  - **domain:** `parseRupees`, `parsePercentToBps`, `formatBps`, `formatINR`, `todayIST`, `addDays`
- Produces: routes `/admin/settings`, `/admin/schemes` (`?open=<id>|new`), `/admin/gold-rates`, `/admin/audit` (`?type=&action=&before=`), `/search?q=`.

- [ ] **Step 1: Write the failing E2E specs**

`apps/web/e2e/settings.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

test('an MD changes LTV bands; it is versioned and audited', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Loan-to-value risk bands' }) });
  await card.getByLabel('Safe below (%)').fill('85');
  await card.getByLabel('Watch below (%)').fill('95');
  await card.getByLabel('High below (%) — Critical above').fill('110');
  await card.getByLabel('Reason for this change').fill('Align with proposal');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved as a new version.')).toBeVisible();
  await expect(card.getByText(/Version 1 · changed by Meena MD/)).toBeVisible();

  await card.getByLabel('Watch below (%)').fill('80');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('alert')).toContainText('Safe < Watch < High');

  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText('Audit chain checked: no tampering found.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'settings.updated' }).first()).toBeVisible();
});

test('an MD creates a 3% monthly gold scheme and adds a new version', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes?open=new');
  const panel = page.getByRole('dialog', { name: 'Add scheme' });
  await panel.getByLabel('Code').fill('GRC-3M');
  await panel.getByLabel('Name').fill('GRC 3% monthly');
  await panel.getByLabel('Concern').selectOption({ label: 'GRC' });
  await panel.getByLabel('Interest rate (%)').fill('3');
  await panel.getByLabel('Minimum days charged').fill('15');
  await panel.getByLabel('Grace days after due date').fill('7');
  await panel.getByLabel('Maximum loan-to-value (%)').fill('75');
  await panel.getByLabel('916 · 22K').fill('6,500');
  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await expect(page.getByRole('cell', { name: 'GRC-3M' })).toBeVisible();
  await page.getByRole('cell', { name: 'GRC-3M' }).click();
  const detail = page.getByRole('dialog', { name: 'GRC 3% monthly' });
  await detail.getByLabel('Interest rate (%)').fill('2.75');
  await detail.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(detail.getByText(/^v2 · Meena MD/)).toBeVisible();
});
```

`apps/web/e2e/gold-rates.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

test('one MD proposes, another MD approves; the proposer cannot approve', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Gold rate' }).click();
  await page.getByLabel('Purity').selectOption('916');
  await page.getByLabel('Rate per gram (₹)').fill('7,240');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Proposed. A different MD must approve it.')).toBeVisible();
  await expect(page.getByText('Your proposal — another MD must approve')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.md2);
  await expect(page.getByText('Approve today\'s gold rate · 916 · 22K')).toBeVisible();
  await page.getByText('Approve today\'s gold rate · 916 · 22K').click();
  await page.getByRole('button', { name: 'Approve' }).first().click();
  await expect(page.getByText('Nothing waiting.')).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('₹7,240')).toBeVisible();
});

test('search finds staff by name and mobile digits', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.keyboard.press('/');
  await page.keyboard.type('Dheepak');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: /Dheepak Collector/ })).toBeVisible();
  await page.goto('/search?q=000000004');
  await expect(page.getByRole('link', { name: /Dheepak Collector/ })).toBeVisible();
});
```

Run: `pnpm test:e2e -- settings.spec.ts gold-rates.spec.ts`
Expected: FAIL (routes missing).

- [ ] **Step 2: Settings — actions, forms, page**

`apps/web/src/app/(app)/admin/settings/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { SETTING_KEYS, updateSetting, type SettingKey } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export async function updateSettingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ permission: 'settings.manage' });
  const key = str(fd, 'key');
  if (!(SETTING_KEYS as string[]).includes(key)) return { status: 'error', message: 'Unknown setting.' };
  const t = await getTranslations('settings');
  return runAction(async () => {
    await updateSetting(getDb(), user.actor, key as SettingKey, json(fd, 'value'), str(fd, 'reason'));
    revalidatePath('/admin/settings');
    return { message: t('saved') };
  });
}
```

`apps/web/src/app/(app)/admin/settings/settings-forms.tsx`:
```tsx
'use client';
import { useActionState, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { LOAN_TYPES, formatBps, formatINR, parsePercentToBps, parseRupees } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { IDLE } from '@/lib/action-state';
import { updateSettingAction } from './actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const int = (fd: FormData, k: string) => Number.parseInt(s(fd, k), 10);
const paise = (fd: FormData, k: string) => parseRupees(s(fd, k)).toString();
const rupees = (p: string) => formatINR(BigInt(p), { symbol: false });

/**
 * Uses onSubmit (not the form `action` prop) so React does not auto-reset the
 * fields: on an error the user's input stays. `key={meta.version}` remounts the
 * form after a successful save so it shows the newly saved values.
 */
function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SettingMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
  const [state, action, pending] = useActionState(updateSettingAction, IDLE);
  const [clientError, setClientError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
      setClientError(null);
      startTransition(() => action(fd));
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    }
  };
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  return (
    <form key={meta.version} onSubmit={submit} className="space-y-4">
      {children}
      <Field label={t('reason')} htmlFor={`${settingKey}-reason`}>
        <Input id={`${settingKey}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : t('usingDefault')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

export function CompanyForm({ value, meta }: { value: { name: string; legalName: string; address: string; phone: string; gstin: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.company');
  return (
    <Shell settingKey="company" meta={meta} build={(fd) => ({ name: s(fd, 'name'), legalName: s(fd, 'legalName'), address: s(fd, 'address'), phone: s(fd, 'phone'), gstin: s(fd, 'gstin') })}>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['name', 'legalName', 'address', 'phone', 'gstin'] as const).map((k) => (
          <Field key={k} label={t(k)} htmlFor={`company-${k}`}><Input id={`company-${k}`} name={k} defaultValue={value[k]} /></Field>
        ))}
      </div>
    </Shell>
  );
}

export function LtvBandsForm({ value, meta }: { value: { safeBelowBps: number; watchBelowBps: number; highBelowBps: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.ltv');
  const pct = (b: number) => formatBps(b).replace('%', '');
  return (
    <Shell settingKey="ltv.bands" meta={meta} build={(fd) => ({ safeBelowBps: parsePercentToBps(s(fd, 'safe')), watchBelowBps: parsePercentToBps(s(fd, 'watch')), highBelowBps: parsePercentToBps(s(fd, 'high')) })}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('safeBelow')} htmlFor="ltv-safe"><Input id="ltv-safe" name="safe" inputMode="decimal" defaultValue={pct(value.safeBelowBps)} /></Field>
        <Field label={t('watchBelow')} htmlFor="ltv-watch"><Input id="ltv-watch" name="watch" inputMode="decimal" defaultValue={pct(value.watchBelowBps)} /></Field>
        <Field label={t('highBelow')} htmlFor="ltv-high"><Input id="ltv-high" name="high" inputMode="decimal" defaultValue={pct(value.highBelowBps)} /></Field>
      </div>
      <p className="text-xs text-muted">{t('preview', { safe: formatBps(value.safeBelowBps), watch: formatBps(value.watchBelowBps), high: formatBps(value.highBelowBps) })}</p>
    </Shell>
  );
}

export function ApprovalLimitsForm({ value, meta }: { value: { ohMaxPaise: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.approval');
  return (
    <Shell settingKey="approval.limits" meta={meta} build={(fd) => ({ ohMaxPaise: paise(fd, 'ohMax') })}>
      <Field label={t('ohMax')} htmlFor="ap-oh"><Input id="ap-oh" name="ohMax" inputMode="decimal" defaultValue={rupees(value.ohMaxPaise)} className="max-w-xs" /></Field>
    </Shell>
  );
}

export function CashLimitsForm({ value, meta }: { value: { receiptBlockAtPaise: string; loanCashBlockAtPaise: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.cash');
  return (
    <Shell settingKey="cash.limits" meta={meta} build={(fd) => ({ receiptBlockAtPaise: paise(fd, 'receipt'), loanCashBlockAtPaise: paise(fd, 'loan') })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('receiptBlockAt')} htmlFor="cash-r"><Input id="cash-r" name="receipt" inputMode="decimal" defaultValue={rupees(value.receiptBlockAtPaise)} /></Field>
        <Field label={t('loanCashBlockAt')} htmlFor="cash-l"><Input id="cash-l" name="loan" inputMode="decimal" defaultValue={rupees(value.loanCashBlockAtPaise)} /></Field>
      </div>
    </Shell>
  );
}

export function PuritiesForm({ value, meta }: { value: { ppt: number; label: string }[]; meta: SettingMeta }) {
  const t = useTranslations('settings.purities');
  const tc = useTranslations('common');
  const [rows, setRows] = useState(value.map((v, i) => ({ ...v, key: i })));
  return (
    <Shell settingKey="gold.purities" meta={meta} build={(fd) => rows.map((r) => ({ ppt: int(fd, `ppt-${r.key}`), label: s(fd, `label-${r.key}`) }))}>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[8rem_1fr_auto] items-end gap-3">
            <Field label={t('ppt')} htmlFor={`ppt-${r.key}`}><Input id={`ppt-${r.key}`} name={`ppt-${r.key}`} inputMode="numeric" defaultValue={r.ppt} /></Field>
            <Field label={t('label')} htmlFor={`label-${r.key}`}><Input id={`label-${r.key}`} name={`label-${r.key}`} defaultValue={r.label} /></Field>
            <Button variant="ghost" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { ppt: 0, label: '', key: Date.now() }])}>{t('add')}</Button>
      </div>
    </Shell>
  );
}

interface SeriesRow { concernCode: string; loanType: (typeof LOAN_TYPES)[number]; prefix: string; nextNumber: number; padding: number }

export function LoanSeriesForm({ value, meta, concernCodes }: { value: SeriesRow[]; meta: SettingMeta; concernCodes: string[] }) {
  const t = useTranslations('settings.series');
  const tl = useTranslations('loanTypes');
  const tc = useTranslations('common');
  const [rows, setRows] = useState(value.map((v, i) => ({ ...v, key: i })));
  return (
    <Shell
      settingKey="loan.series"
      meta={meta}
      build={(fd) => rows.map((r) => ({
        concernCode: s(fd, `c-${r.key}`), loanType: s(fd, `t-${r.key}`), prefix: s(fd, `p-${r.key}`).toUpperCase(),
        nextNumber: int(fd, `n-${r.key}`), padding: int(fd, `d-${r.key}`),
      }))}
    >
      <div className="space-y-3">
        {rows.length === 0 && <p className="text-sm text-muted">{t('empty')}</p>}
        {rows.map((r) => (
          <div key={r.key} className="grid gap-3 sm:grid-cols-[7rem_8rem_7rem_8rem_5rem_auto] sm:items-end">
            <Field label={t('concern')} htmlFor={`c-${r.key}`}>
              <Select id={`c-${r.key}`} name={`c-${r.key}`} defaultValue={r.concernCode}>{concernCodes.map((c) => <option key={c}>{c}</option>)}</Select>
            </Field>
            <Field label={t('loanType')} htmlFor={`t-${r.key}`}>
              <Select id={`t-${r.key}`} name={`t-${r.key}`} defaultValue={r.loanType}>{LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}</Select>
            </Field>
            <Field label={t('prefix')} htmlFor={`p-${r.key}`}><Input id={`p-${r.key}`} name={`p-${r.key}`} defaultValue={r.prefix} /></Field>
            <Field label={t('nextNumber')} htmlFor={`n-${r.key}`}><Input id={`n-${r.key}`} name={`n-${r.key}`} inputMode="numeric" defaultValue={r.nextNumber} /></Field>
            <Field label={t('padding')} htmlFor={`d-${r.key}`}><Input id={`d-${r.key}`} name={`d-${r.key}`} inputMode="numeric" defaultValue={r.padding} /></Field>
            <Button variant="ghost" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setRows([...rows, { concernCode: concernCodes[0] ?? '', loanType: 'GOLD', prefix: '', nextNumber: 1, padding: 0, key: Date.now() }])}
        >
          {t('add')}
        </Button>
      </div>
    </Shell>
  );
}

const SAMPLE = { name: 'Srinivasan', staff: 'Dheepak', company: ' from MMGC', type: 'gold', loan: 'GRC 5261', due: '18,900', months: ' (34 months interest)' };

export function TemplatesForm({ value, meta, placeholders }: { value: { reminder: string }; meta: SettingMeta; placeholders: readonly string[] }) {
  const t = useTranslations('settings.templates');
  const [text, setText] = useState(value.reminder);
  const preview = text.replace(/\{(\w+)\}/g, (m, k: string) => (k in SAMPLE ? SAMPLE[k as keyof typeof SAMPLE] : m));
  return (
    <Shell settingKey="whatsapp.templates" meta={meta} build={() => ({ reminder: text })}>
      <Field label={t('reminder')} htmlFor="tpl-reminder" hint={t('placeholders', { list: placeholders.map((p) => `{${p}}`).join(' ') })}>
        <Textarea id="tpl-reminder" value={text} onChange={(e) => setText(e.target.value)} rows={4} />
      </Field>
      <div className="rounded-lg bg-sunken p-3 text-sm">
        <p className="mb-1 text-xs uppercase tracking-wide text-muted">{t('preview')}</p>
        <p>{preview}</p>
      </div>
    </Shell>
  );
}

export function SlaForm({ value, meta }: { value: { approvalOh: number; approvalMd: number; takeoverOpen: number; packetInTransit: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.sla');
  const keys = ['approvalOh', 'approvalMd', 'takeoverOpen', 'packetInTransit'] as const;
  return (
    <Shell settingKey="sla.hours" meta={meta} build={(fd) => Object.fromEntries(keys.map((k) => [k, int(fd, k)]))}>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={t(k)} htmlFor={`sla-${k}`}><Input id={`sla-${k}`} name={k} inputMode="numeric" defaultValue={value[k]} /></Field>
        ))}
      </div>
    </Shell>
  );
}
```

`apps/web/src/app/(app)/admin/settings/page.tsx`:
```tsx
import { getTranslations } from 'next-intl/server';
import { TEMPLATE_PLACEHOLDERS, listConcerns, listSettings, type SettingKey, type SettingValue } from '@mmgc/platform';
import { Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import {
  ApprovalLimitsForm, CashLimitsForm, CompanyForm, LoanSeriesForm, LtvBandsForm, PuritiesForm, SlaForm, TemplatesForm,
} from './settings-forms';

export default async function SettingsPage() {
  await requireUser({ permission: 'settings.manage' });
  const t = await getTranslations('settings');
  const db = getDb();
  const [list, concerns] = await Promise.all([listSettings(db), listConcerns(db, { activeOnly: true })]);
  const get = <K extends SettingKey>(key: K) => {
    const row = list.find((r) => r.key === key)!;
    return {
      value: row.value as SettingValue<K>,
      meta: { version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null },
    };
  };
  const section = (title: string, desc: string, form: React.ReactNode) => (
    <Card>
      <CardHeader title={title} />
      <CardBody className="space-y-4">
        <p className="text-sm text-muted">{desc}</p>
        {form}
      </CardBody>
    </Card>
  );
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {section(t('ltv.title'), t('ltv.desc'), <LtvBandsForm {...get('ltv.bands')} />)}
      {section(t('approval.title'), t('approval.desc'), <ApprovalLimitsForm {...get('approval.limits')} />)}
      {section(t('cash.title'), t('cash.desc'), <CashLimitsForm {...get('cash.limits')} />)}
      {section(t('purities.title'), t('purities.desc'), <PuritiesForm {...get('gold.purities')} />)}
      {section(t('series.title'), t('series.desc'), <LoanSeriesForm {...get('loan.series')} concernCodes={concerns.map((c) => c.code)} />)}
      {section(t('templates.title'), t('templates.desc'), <TemplatesForm {...get('whatsapp.templates')} placeholders={TEMPLATE_PLACEHOLDERS} />)}
      {section(t('sla.title'), t('sla.desc'), <SlaForm {...get('sla.hours')} />)}
      {section(t('company.title'), t('company.desc'), <CompanyForm {...get('company')} />)}
    </div>
  );
}
```

The `Card` component renders a `<section>`, which the settings E2E uses to scope each form.

- [ ] **Step 3: Schemes — actions, form, list, page**

`apps/web/src/app/(app)/admin/schemes/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addSchemeVersion, createScheme, setSchemeActive } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'schemes.manage' });

export async function createSchemeAction(_p: ActionState, fd: FormData): Promise<ActionState<{ schemeId: string }>> {
  const u = await gate();
  return runAction(async () => {
    const r = await createScheme(getDb(), u.actor, {
      code: str(fd, 'code'), name: str(fd, 'name'), concernId: str(fd, 'concernId'), loanType: str(fd, 'loanType'), config: json(fd, 'config'),
    });
    revalidatePath('/admin/schemes');
    return { data: { schemeId: r.schemeId } };
  });
}

export async function addSchemeVersionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  const t = await getTranslations('common');
  return runAction(async () => {
    await addSchemeVersion(getDb(), u.actor, str(fd, 'schemeId'), json(fd, 'config'));
    revalidatePath('/admin/schemes');
    return { message: t('saved') };
  });
}

export async function setSchemeActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await setSchemeActive(getDb(), u.actor, str(fd, 'schemeId'), str(fd, 'active') === 'true');
    revalidatePath('/admin/schemes');
  });
}
```

`apps/web/src/app/(app)/admin/schemes/scheme-form.tsx`:
```tsx
'use client';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState, useTransition, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import {
  EMI_METHODS, INTEREST_METHODS, LOAN_TYPES, MONTH_COUNTING, PART_MONTH, PENAL_BASIS, ROUNDING_MODES,
  formatBps, formatINR, parsePercentToBps, parseRupees, type LoanType, type SchemeConfig,
} from '@mmgc/domain';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { IDLE } from '@/lib/action-state';
import { addSchemeVersionAction, createSchemeAction } from './actions';

export interface SchemeFormProps {
  mode: 'create' | 'version';
  schemeId?: string;
  nextVersion?: number;
  loanType?: LoanType;
  config?: SchemeConfig;
  concerns: { id: string; code: string }[];
  purities: { ppt: number; label: string }[];
}

const pct = (bps: number | null | undefined) => (bps == null ? '' : formatBps(bps).replace('%', ''));

export function SchemeForm({ mode, schemeId, nextVersion, loanType: fixedType, config, concerns, purities }: SchemeFormProps) {
  const t = useTranslations('schemes');
  const tl = useTranslations('loanTypes');
  const router = useRouter();
  const [loanType, setLoanType] = useState<LoanType>(fixedType ?? 'GOLD');
  const [method, setMethod] = useState(config?.interestMethod ?? 'MONTHLY');
  const [clientError, setClientError] = useState<string | null>(null);
  const [created, createAction, createPending] = useActionState(createSchemeAction, IDLE);
  const [versioned, versionAction, versionPending] = useActionState(addSchemeVersionAction, IDLE);
  const [, startTransition] = useTransition();
  const state = mode === 'create' ? created : versioned;
  const pending = mode === 'create' ? createPending : versionPending;
  const gold = loanType === 'GOLD';

  useEffect(() => {
    if (created.status === 'ok' && created.data) router.replace(`/admin/schemes?open=${created.data.schemeId}`, { scroll: false });
  }, [created, router]);

  const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
  // onSubmit (not `action`) so React does not reset the fields when the server rejects them.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const cfg: SchemeConfig = {
        interestMethod: method,
        rateBps: parsePercentToBps(s(fd, 'rate')),
        monthCounting: s(fd, 'monthCounting') as SchemeConfig['monthCounting'],
        partMonth: s(fd, 'partMonth') as SchemeConfig['partMonth'],
        minimumDays: Number.parseInt(s(fd, 'minimumDays') || '0', 10),
        graceDays: Number.parseInt(s(fd, 'graceDays') || '0', 10),
        penalRateBps: parsePercentToBps(s(fd, 'penalRate') || '0'),
        penalBasis: s(fd, 'penalBasis') as SchemeConfig['penalBasis'],
        rounding: s(fd, 'rounding') as SchemeConfig['rounding'],
        tenureMonths: Number.parseInt(s(fd, 'tenureMonths') || '12', 10),
        maxLtvBps: gold ? parsePercentToBps(s(fd, 'maxLtv')) : null,
        ratePerGramPaise: gold
          ? Object.fromEntries(purities.filter((p) => s(fd, `rpg-${p.ppt}`)).map((p) => [String(p.ppt), parseRupees(s(fd, `rpg-${p.ppt}`)).toString()]))
          : {},
        emiMethod: gold ? null : (s(fd, 'emiMethod') as SchemeConfig['emiMethod']),
      };
      fd.set('config', JSON.stringify(cfg));
      fd.set('loanType', loanType);
      if (schemeId) fd.set('schemeId', schemeId);
      setClientError(null);
      startTransition(() => (mode === 'create' ? createAction : versionAction)(fd));
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    }
  };

  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const opt = <T extends string>(values: readonly T[]) => values.map((v) => <option key={v} value={v}>{t(v)}</option>);

  return (
    <form onSubmit={submit} className="space-y-4">
      {mode === 'create' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('code')} htmlFor="sc-code" error={fe.code}><Input id="sc-code" name="code" required /></Field>
          <Field label={t('name')} htmlFor="sc-name" error={fe.name}><Input id="sc-name" name="name" required /></Field>
          <Field label={t('concern')} htmlFor="sc-concern" error={fe.concernId}>
            <Select id="sc-concern" name="concernId">{concerns.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}</Select>
          </Field>
          <Field label={t('loanType')} htmlFor="sc-type">
            <Select id="sc-type" value={loanType} onChange={(e) => setLoanType(e.target.value as LoanType)}>
              {LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}
            </Select>
          </Field>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('method')} htmlFor="sc-method">
          <Select id="sc-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {INTEREST_METHODS.map((m) => <option key={m} value={m}>{t(`method${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('rate')} htmlFor="sc-rate" hint={t(`rateHint${method}`)} error={fe.rateBps}>
          <Input id="sc-rate" name="rate" inputMode="decimal" defaultValue={pct(config?.rateBps)} required />
        </Field>
        <Field label={t('monthCounting')} htmlFor="sc-mc"><Select id="sc-mc" name="monthCounting" defaultValue={config?.monthCounting ?? 'CALENDAR'}>{opt(MONTH_COUNTING)}</Select></Field>
        <Field label={t('partMonth')} htmlFor="sc-pm"><Select id="sc-pm" name="partMonth" defaultValue={config?.partMonth ?? 'ROUND_UP'}>{opt(PART_MONTH)}</Select></Field>
        <Field label={t('minimumDays')} htmlFor="sc-min" error={fe.minimumDays}><Input id="sc-min" name="minimumDays" inputMode="numeric" defaultValue={config?.minimumDays ?? 0} /></Field>
        <Field label={t('graceDays')} htmlFor="sc-grace" error={fe.graceDays}><Input id="sc-grace" name="graceDays" inputMode="numeric" defaultValue={config?.graceDays ?? 0} /></Field>
        <Field label={t('penalRate')} htmlFor="sc-penal"><Input id="sc-penal" name="penalRate" inputMode="decimal" defaultValue={pct(config?.penalRateBps ?? 0)} /></Field>
        <Field label={t('penalBasis')} htmlFor="sc-pb"><Select id="sc-pb" name="penalBasis" defaultValue={config?.penalBasis ?? 'OVERDUE_INTEREST'}>{opt(PENAL_BASIS)}</Select></Field>
        <Field label={t('rounding')} htmlFor="sc-round"><Select id="sc-round" name="rounding" defaultValue={config?.rounding ?? 'RUPEE'}>{opt(ROUNDING_MODES)}</Select></Field>
        <Field label={t('tenureMonths')} htmlFor="sc-tenure"><Input id="sc-tenure" name="tenureMonths" inputMode="numeric" defaultValue={config?.tenureMonths ?? 12} /></Field>
        {gold ? (
          <Field label={t('maxLtvPct')} htmlFor="sc-ltv" error={fe.maxLtvBps}><Input id="sc-ltv" name="maxLtv" inputMode="decimal" defaultValue={pct(config?.maxLtvBps)} /></Field>
        ) : (
          <Field label={t('emiMethod')} htmlFor="sc-emi" error={fe.emiMethod}><Select id="sc-emi" name="emiMethod" defaultValue={config?.emiMethod ?? 'FLAT'}>{opt(EMI_METHODS)}</Select></Field>
        )}
      </div>
      {gold && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('ratePerGram')}</legend>
          <p className="text-xs text-muted">{t('ratePerGramHint')}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {purities.map((p) => {
              const v = config?.ratePerGramPaise[String(p.ppt)];
              return (
                <Field key={p.ppt} label={p.label} htmlFor={`rpg-${p.ppt}`}>
                  <Input id={`rpg-${p.ppt}`} name={`rpg-${p.ppt}`} inputMode="decimal" defaultValue={v ? formatINR(BigInt(v), { symbol: false }) : ''} />
                </Field>
              );
            })}
          </div>
          {fe.ratePerGramPaise && <p role="alert" className="text-xs text-danger">{fe.ratePerGramPaise}</p>}
        </fieldset>
      )}
      {(clientError || (state.status === 'error' && !Object.keys(fe).length)) && (
        <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>
      )}
      {state.status === 'error' && Object.keys(fe).length > 0 && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {mode === 'create' ? t('create') : t('newVersion', { next: nextVersion ?? 2 })}
      </Button>
    </form>
  );
}
```

`apps/web/src/app/(app)/admin/schemes/scheme-list.tsx`:
```tsx
'use client';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatBps, type LoanType } from '@mmgc/domain';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface SchemeRow {
  id: string; code: string; name: string; concernCode: string; loanType: LoanType;
  interestMethod: 'MONTHLY' | 'DAILY'; rateBps: number; maxLtvBps: number | null; version: number; active: boolean;
}

export function SchemeList({ rows, panelTitle, children }: { rows: SchemeRow[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState(() => rows.map((r) => r.id));
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<SchemeRow, unknown>[]>(() => [
    { id: 'code', accessorKey: 'code', header: t('schemes.code'), meta: { label: t('schemes.code') }, cell: ({ getValue }) => <span className="font-mono">{String(getValue())}</span> },
    { id: 'name', accessorKey: 'name', header: t('schemes.name'), meta: { label: t('schemes.name') } },
    { id: 'concern', accessorKey: 'concernCode', header: t('schemes.concern'), meta: { label: t('schemes.concern') } },
    { id: 'type', accessorFn: (r) => t(`loanTypes.${r.loanType}`), header: t('schemes.loanType'), meta: { label: t('schemes.loanType') } },
    {
      id: 'interest', accessorKey: 'rateBps', header: t('schemes.interest'), meta: { label: t('schemes.interest'), align: 'right' },
      cell: ({ row: { original: r } }) => t(r.interestMethod === 'MONTHLY' ? 'schemes.perMonth' : 'schemes.perYear', { rate: formatBps(r.rateBps) }),
    },
    { id: 'ltv', accessorKey: 'maxLtvBps', header: t('schemes.maxLtv'), meta: { label: t('schemes.maxLtv'), align: 'right' }, cell: ({ row }) => (row.original.maxLtvBps ? formatBps(row.original.maxLtvBps) : '—') },
    { id: 'version', accessorKey: 'version', header: t('schemes.version'), meta: { label: t('schemes.version'), align: 'right' }, cell: ({ getValue }) => `v${getValue()}` },
    {
      id: 'status', accessorKey: 'active', header: t('schemes.status'), meta: { label: t('schemes.status') },
      cell: ({ row }) => (row.original.active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge>{t('common.inactive')}</Badge>),
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.id} caption={t('schemes.title')} emptyText={t('schemes.empty')}
        numberLabel={t('common.number')} activeRowId={panel.openId} sorting={panel.sorting} onSortingChange={panel.setSorting}
        onRowOpen={panel.open} onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!panel.openId} title={panelTitle} onClose={panel.close}
        onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined}
        onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}
```

`apps/web/src/app/(app)/admin/schemes/page.tsx`:
```tsx
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { NotFoundError, getSetting, listConcerns } from '@mmgc/platform';
import { getScheme, listSchemes } from '@mmgc/lending';
import type { SchemeConfig } from '@mmgc/domain';
import { PageHeader, buttonClass } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { setSchemeActiveAction } from './actions';
import { SchemeForm } from './scheme-form';
import { SchemeList } from './scheme-list';

type SP = Promise<{ open?: string; sort?: string }>;

export default async function SchemesPage({ searchParams }: { searchParams: SP }) {
  await requireUser({ permission: 'schemes.manage' });
  const sp = await searchParams;
  const t = await getTranslations('schemes');
  const format = await getFormatter();
  const db = getDb();
  const [schemes, concerns, purities] = await Promise.all([listSchemes(db), listConcerns(db, { activeOnly: true }), getSetting(db, 'gold.purities')]);
  let selected: Awaited<ReturnType<typeof getScheme>> | null = null;
  if (sp.open && sp.open !== 'new') {
    try { selected = await getScheme(db, sp.open); } catch (e) { if (!(e instanceof NotFoundError)) throw e; }
  }
  const concernOptions = concerns.map((c) => ({ id: c.id, code: c.code }));
  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<Link href="/admin/schemes?open=new" scroll={false} className={buttonClass()}>{t('add')}</Link>}
      />
      <SchemeList
        rows={schemes.map((s) => ({
          id: s.id, code: s.code, name: s.name, concernCode: s.concernCode, loanType: s.loanType,
          interestMethod: s.config.interestMethod, rateBps: s.config.rateBps, maxLtvBps: s.config.maxLtvBps, version: s.version, active: s.active,
        }))}
        panelTitle={sp.open === 'new' ? t('add') : selected?.name ?? ''}
      >
        {sp.open === 'new' ? (
          <SchemeForm mode="create" concerns={concernOptions} purities={purities} />
        ) : selected ? (
          <div className="space-y-8">
            <section className="space-y-3">
              <h3 className="font-serif text-lg">{t('current')}</h3>
              <SchemeForm
                key={`${selected.id}-${selected.version}`}
                mode="version" schemeId={selected.id} nextVersion={selected.version + 1} loanType={selected.loanType}
                config={selected.config} concerns={concernOptions} purities={purities}
              />
            </section>
            <section className="space-y-2">
              <h3 className="font-serif text-lg">{t('versions')}</h3>
              <ul className="space-y-1 text-sm">
                {selected.versions.map((v) => (
                  <li key={v.version} className="text-muted">
                    {t('versionLine', { version: v.version, name: v.createdByName ?? '—', date: format.dateTime(v.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                    {' · '}
                    {(v.config as SchemeConfig).rateBps / 100}%
                  </li>
                ))}
              </ul>
            </section>
            <form action={async (fd) => { 'use server'; await setSchemeActiveAction({ status: 'idle' }, fd); }}>
              <input type="hidden" name="schemeId" value={selected.id} />
              <input type="hidden" name="active" value={selected.active ? 'false' : 'true'} />
              <SubmitButton variant="secondary">{selected.active ? t('deactivate') : t('activate')}</SubmitButton>
            </form>
          </div>
        ) : null}
      </SchemeList>
    </div>
  );
}
```

- [ ] **Step 4: Gold rates — actions, forms, page**

`apps/web/src/app/(app)/admin/gold-rates/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { decideGoldRate, proposeGoldRate } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export async function proposeRateAction(_p: ActionState, fd: FormData): Promise<ActionState<{ changeBps: number | null }>> {
  const u = await requireUser({ permission: 'goldRate.propose' });
  const t = await getTranslations('goldRates');
  return runAction(async () => {
    let paise: bigint;
    try {
      paise = parseRupees(str(fd, 'rate'));
    } catch (e) {
      throw new ValidationError((e as Error).message, { ratePaisePerGram: (e as Error).message });
    }
    const r = await proposeGoldRate(getDb(), u.actor, {
      rateDate: str(fd, 'rateDate'), purity: str(fd, 'purity'), ratePaisePerGram: paise.toString(), note: str(fd, 'note') || undefined,
    });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
    return { message: t('proposed'), data: { changeBps: r.changeBps } };
  });
}

export async function decideRateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser({ permission: 'goldRate.approve' });
  return runAction(async () => {
    await decideGoldRate(getDb(), u.actor, str(fd, 'id'), { decision: str(fd, 'decision'), note: str(fd, 'note') || undefined });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
  });
}
```

`apps/web/src/app/(app)/admin/gold-rates/rate-forms.tsx`:
```tsx
'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { formatBps } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { decideRateAction, proposeRateAction } from './actions';

export function ProposeRateForm({ today, purities }: { today: string; purities: { ppt: number; label: string }[] }) {
  const t = useTranslations('goldRates');
  const [state, action] = useActionState(proposeRateAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const change = state.status === 'ok' ? state.data?.changeBps ?? null : null;
  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('rateDate')} htmlFor="gr-date" error={fe.rateDate}><Input id="gr-date" name="rateDate" type="date" defaultValue={today} required /></Field>
        <Field label={t('purity')} htmlFor="gr-purity" error={fe.purity}>
          <Select id="gr-purity" name="purity" defaultValue={purities[1]?.ppt ?? purities[0]?.ppt}>
            {purities.map((p) => <option key={p.ppt} value={p.ppt}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label={t('rate')} htmlFor="gr-rate" error={fe.ratePaisePerGram}><Input id="gr-rate" name="rate" inputMode="decimal" required /></Field>
      </div>
      <Field label={t('note')} htmlFor="gr-note"><Input id="gr-note" name="note" /></Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && (
        <div className="space-y-2">
          <Alert tone="ok">{state.message}</Alert>
          {change !== null && (
            <Alert tone={Math.abs(change) >= 300 ? 'warn' : 'info'}>
              {t('change', { pct: `${change > 0 ? '+' : ''}${formatBps(change)}` })}
              {Math.abs(change) >= 300 && <> {t('bigChange')}</>}
            </Alert>
          )}
        </div>
      )}
      <SubmitButton>{t('submit')}</SubmitButton>
    </form>
  );
}

export function DecideButtons({ id }: { id: string }) {
  const t = useTranslations('goldRates');
  const [state, action] = useActionState(decideRateAction, IDLE);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <Input name="note" placeholder={t('rejectNote')} aria-label={t('rejectNote')} className="max-w-48" />
      <Button type="submit" name="decision" value="APPROVE">{t('approve')}</Button>
      <Button type="submit" name="decision" value="REJECT" variant="secondary">{t('reject')}</Button>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
```

`apps/web/src/app/(app)/admin/gold-rates/page.tsx`:
```tsx
import { getFormatter, getTranslations } from 'next-intl/server';
import { addDays, todayIST } from '@mmgc/domain';
import { currentGoldRates, listGoldRates, pendingGoldRatesFor } from '@mmgc/lending';
import { can, getSetting } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideButtons, ProposeRateForm } from './rate-forms';

export default async function GoldRatesPage() {
  const user = await requireUser({ permission: 'goldRate.propose' });
  const t = await getTranslations('goldRates');
  const format = await getFormatter();
  const db = getDb();
  const today = todayIST();
  const [purities, current, pendingForMe, history] = await Promise.all([
    getSetting(db, 'gold.purities'),
    currentGoldRates(db, today),
    pendingGoldRatesFor(db, user.actor),
    listGoldRates(db, { from: addDays(today, -30), to: addDays(today, 1) }),
  ]);
  const label = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);
  const waiting = history.filter((r) => r.status === 'PROPOSED');
  const canApprove = can(user.roles, 'goldRate.approve');
  const tone = { PROPOSED: 'warn', APPROVED: 'ok', REJECTED: 'neutral' } as const;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Card>
        <CardHeader title={t('today')} />
        <ul className="grid gap-px bg-line sm:grid-cols-3">
          {purities.map((p) => {
            const r = current.find((c) => c.purity === p.ppt);
            return (
              <li key={p.ppt} className="bg-surface px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-muted">{p.label}</p>
                {r ? (
                  <>
                    <p className="text-xl font-semibold"><Money paise={r.ratePaisePerGram} /></p>
                    <p className="text-xs text-muted">{t('effectiveFrom', { date: format.dateTime(new Date(`${r.rateDate}T00:00:00+05:30`), { dateStyle: 'medium' }) })}</p>
                  </>
                ) : (
                  <p className="text-sm text-muted">{t('notSet')}</p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <CardHeader title={t('pending')} />
        {waiting.length === 0 ? (
          <EmptyState title={t('noPending')} />
        ) : (
          <ul className="divide-y divide-line">
            {waiting.map((r) => {
              const mine = r.proposedBy === user.staff.id;
              const approvable = canApprove && pendingForMe.some((p) => p.id === r.id);
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <p className="font-medium">{label(r.purity)} · <Money paise={r.ratePaisePerGram} /></p>
                    <p className="text-sm text-muted">
                      {r.rateDate} · {t('proposedBy')} {r.proposedByName ?? '—'} · {format.relativeTime(r.proposedAt)}
                    </p>
                    {mine && <p className="text-sm text-warn-ink">{t('yourProposal')}</p>}
                  </div>
                  {approvable && <DecideButtons id={r.id} />}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title={t('propose')} />
        <CardBody><ProposeRateForm today={today} purities={purities} /></CardBody>
      </Card>

      <Card>
        <CardHeader title={t('history')} />
        {history.length === 0 ? (
          <EmptyState title={t('noHistory')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-cards>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{t('rateDate')}</th><th className="px-3 py-2">{t('purity')}</th>
                  <th className="px-3 py-2 text-right">{t('rate')}</th><th className="px-3 py-2">{t('status')}</th>
                  <th className="px-3 py-2">{t('proposedBy')}</th><th className="px-3 py-2">{t('decidedBy')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td data-label={t('rateDate')} className="px-3 py-2 tabular-nums">{r.rateDate}</td>
                    <td data-label={t('purity')} className="px-3 py-2">{label(r.purity)}</td>
                    <td data-label={t('rate')} className="px-3 py-2 text-right"><Money paise={r.ratePaisePerGram} /></td>
                    <td data-label={t('status')} className="px-3 py-2"><Badge tone={tone[r.status]}>{t(r.status)}</Badge></td>
                    <td data-label={t('proposedBy')} className="px-3 py-2">{r.proposedByName ?? '—'}</td>
                    <td data-label={t('decidedBy')} className="px-3 py-2">{r.decidedByName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
```

- [ ] **Step 5: Audit log page**

`apps/web/src/app/(app)/admin/audit/page.tsx`:
```tsx
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listAudit, verifyAuditChain } from '@mmgc/platform';
import { Alert, Input, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

type SP = Promise<{ type?: string; action?: string; before?: string }>;

export default async function AuditPage({ searchParams }: { searchParams: SP }) {
  await requireUser({ permission: 'audit.view' });
  const sp = await searchParams;
  const t = await getTranslations('audit');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const db = getDb();
  const before = sp.before && /^\d+$/.test(sp.before) ? BigInt(sp.before) : undefined;
  const [rows, broken] = await Promise.all([
    listAudit(db, { entityType: sp.type || undefined, actionPrefix: sp.action || undefined, beforeSeq: before, limit: 100 }),
    verifyAuditChain(db),
  ]);
  const last = rows.at(-1);
  const olderHref = last
    ? `/admin/audit?${new URLSearchParams({ ...(sp.type ? { type: sp.type } : {}), ...(sp.action ? { action: sp.action } : {}), before: last.seq.toString() })}`
    : null;

  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {broken === null ? <Alert tone="ok">{t('chainOk')}</Alert> : <Alert tone="danger">{t('chainBroken', { seq: broken.toString() })}</Alert>}
      <form className="flex flex-wrap items-end gap-3">
        <label className="text-sm">{t('entityType')}<Input name="type" defaultValue={sp.type} className="mt-1 w-40" /></label>
        <label className="text-sm">{t('action')}<Input name="action" defaultValue={sp.action} className="mt-1 w-48" /></label>
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('filter')}</button>
      </form>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm" data-cards>
          <thead className="bg-sunken text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">#</th><th className="px-3 py-2">{t('when')}</th><th className="px-3 py-2">{t('who')}</th>
              <th className="px-3 py-2">{t('what')}</th><th className="px-3 py-2">{t('entity')}</th><th className="px-3 py-2">{t('reason')}</th>
              <th className="px-3 py-2">{t('details')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted">{t('empty')}</td></tr>}
            {rows.map((r) => (
              <tr key={r.seq.toString()} className="border-t border-line align-top">
                <td data-label="#" className="px-3 py-2 tabular-nums text-muted">{r.seq.toString()}</td>
                <td data-label={t('when')} className="px-3 py-2 whitespace-nowrap">{format.dateTime(r.at, { dateStyle: 'medium', timeStyle: 'medium' })}</td>
                <td data-label={t('who')} className="px-3 py-2">{r.actorName ?? tc('system')}</td>
                <td data-label={t('what')} className="px-3 py-2 font-mono text-xs">{r.action}</td>
                <td data-label={t('entity')} className="px-3 py-2 text-xs">{r.entityType}{r.entityId ? ` · ${r.entityId.slice(0, 8)}` : ''}</td>
                <td data-label={t('reason')} className="px-3 py-2">{r.reason ?? ''}</td>
                <td data-label={t('details')} className="px-3 py-2">
                  {(r.before != null || r.after != null) && (
                    <details>
                      <summary className="cursor-pointer text-accent">{t('details')}</summary>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <pre className="overflow-auto rounded bg-sunken p-2 text-xs"><strong>{t('before')}</strong>{'\n'}{JSON.stringify(r.before, null, 2)}</pre>
                        <pre className="overflow-auto rounded bg-sunken p-2 text-xs"><strong>{t('after')}</strong>{'\n'}{JSON.stringify(r.after, null, 2)}</pre>
                      </div>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {olderHref && rows.length === 100 && <Link href={olderHref} className={buttonClass('secondary', 'sm')}>{t('older')}</Link>}
    </div>
  );
}
```

- [ ] **Step 6: Search page**

`apps/web/src/app/(app)/search/page.tsx`:
```tsx
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { can, listStaff } from '@mmgc/platform';
import { Card, CardHeader, EmptyState, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser();
  const t = await getTranslations();
  const q = (await searchParams).q?.trim() ?? '';
  if (q.length < 2) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title={t('search.title')} />
        <EmptyState title={t('search.typeMore')} />
      </div>
    );
  }
  const staff = can(user.roles, 'search.staff') ? (await listStaff(getDb(), { q, includeInactive: true })).slice(0, 20) : [];
  const canOpen = can(user.roles, 'admin.staff.manage');
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('search.title')} subtitle={t('search.resultsFor', { q })} />
      {staff.length === 0 ? (
        <EmptyState title={t('search.noResults')} />
      ) : (
        <Card>
          <CardHeader title={t('search.staffGroup')} />
          <ul className="divide-y divide-line">
            {staff.map((s) => {
              const body = (
                <>
                  <span className="font-medium">{s.name}</span>
                  <span className="text-sm tabular-nums text-muted"> · {s.mobile} · {s.roles.map((r) => t(`roles.${r}`)).join(', ')}</span>
                </>
              );
              return (
                <li key={s.id}>
                  {canOpen ? (
                    <Link href={`/admin/staff?open=${s.id}`} className="block px-4 py-3 hover:bg-sunken">{body}</Link>
                  ) : (
                    <p className="px-4 py-3">{body}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
```

- [ ] **Step 7: Run everything and commit**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`
Expected: all green (auth, staff, settings, gold-rates specs).

```bash
git add -A
git commit -m "feat(web): settings, schemes, two-person gold rate, audit log and search screens

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review notes (1C)

**Spec coverage:**
- Sovereign Light with dark mode: Task 12
- Translation files (Tamil-ready): Task 12
- PIN + 2FA for key roles: Task 13
- "My actions" home and `/` search: Tasks 13/16
- Running `#` and URL state / back behaviour (F1/F2): Task 14
- Side panel with ↑/↓: Tasks 14–16
- Phone cards: Task 12 CSS + Task 14 `data-label`
- Admin settings for every rule: Task 16
- Versioned schemes with daily/monthly options: Task 16
- Two-person gold rate: Task 16
- Audit viewer with chain check: Task 16

Passkeys, worker, Docker, CI and the 6-viewport / accessibility suite are in 1D.
