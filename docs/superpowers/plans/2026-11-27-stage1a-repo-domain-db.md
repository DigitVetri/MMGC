# Stage 1A — Repository, Domain Maths, Database Core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create the MMGC-360 monorepo with the pure business-maths package, the PostgreSQL schema core (org, staff, sessions, append-only audit log with hash chain) and the role/permission model, all under test.

**Architecture:**
- **Workspace:** a pnpm workspace with source-only TypeScript packages and no build step; packages export `./src/*.ts`.
- **`@mmgc/domain`:** pure functions for money, percent, weight, LTV, mobile numbers and scheme config validation.
- **`@mmgc/db`:** owns the Drizzle schema, SQL migrations and test-database helpers.
- **`@mmgc/platform`:** owns roles, permissions and errors in this part.
- **Test databases:** DB tests run against real Postgres in Docker. Each test file gets its own database, cloned from a migrated template.

**Tech Stack:** Node 22, pnpm (workspace), TypeScript 5.9, Vitest 3.2, fast-check 4, Zod 4, Drizzle ORM 0.45 + drizzle-kit 0.31, node-postgres 8, PostgreSQL 17 (Docker), ESLint 9 + typescript-eslint.

**This is part 1 of 4 for Stage 1:**
- 1A: this document
- 1B: `2026-11-27-stage1b-auth-settings-services.md`
- 1C: `2026-11-27-stage1c-web-app.md`
- 1D: `2026-11-27-stage1d-passkeys-worker-ops.md`

Execute them in order.

## Global Constraints

These apply to every task in Stage 1 (1A–1D).

**Spec and references**
- Spec: `docs/superpowers/specs/2026-11-27-mmgc-360-design.md`. Roles: `docs/roles-and-modules.md`.

**Money, weight, rates, dates and time**
- Money is stored and computed as `bigint` **paise**. It is shown and entered as rupees and paise with Indian grouping (₹1,23,456.78). Never use JS `number` for money.
- Gold weight is stored as integer **milligrams** (JS `number`, must satisfy `Number.isSafeInteger`). It is shown in grams with 3 decimals.
- Rates are integer **basis points** (1 bp = 0.01 %): 3 % = `300`, 2.75 % = `275`.
- Purity is parts per thousand: `999`, `916`, `750`.
- Business dates are `YYYY-MM-DD` strings in Asia/Kolkata.
- Timestamps are `timestamptz` / JS `Date`.

**Database rules**
- Append-only tables (`audit_log`, `settings`, `scheme_versions`) must reject `UPDATE`/`DELETE`/`TRUNCATE` at the database level using the `forbid_mutation()` trigger function.
- All primary keys are `uuid` with `gen_random_uuid()`, except the audit log (`bigserial` + chain `seq`), sessions (sha256 token hash) and passkeys (credential id).

**Package boundaries**
- Package names:
  - `@mmgc/domain`
  - `@mmgc/db`
  - `@mmgc/platform`
  - `@mmgc/lending`
  - `@mmgc/ui`
  - `@mmgc/web`
  - `@mmgc/worker`
- Modules call each other only through each package's `src/index.ts` exports.
- Drizzle operators (`eq`, `and`, `sql`, …) are imported from `@mmgc/db`, which re-exports them. Never import `drizzle-orm` directly outside `packages/db`.

**User-facing text and secrets**
- User-facing error messages are plain English and tell the user what to do.
- Never log or audit a PIN, TOTP secret, session token or full Aadhaar number.

**Dependencies and versions**
- Pinned majors (the newer majors have breaking APIs):
  - `typescript@5.9`
  - `vitest@3.2`
  - `@tanstack/react-table@8`
  - `otplib@12`
  - `pg-boss@10`
  - `@simplewebauthn/server@13`
  - `@simplewebauthn/browser@13`
  - `eslint@9`
  - `eslint-plugin-react-hooks@5`
- `next@16`, `react@19`, `zod@4`, `drizzle-orm@0.45`, `drizzle-kit@0.31` and `tailwindcss@4` are used at their current versions.
- When unsure of a library API, read its bundled types or docs in `node_modules/<pkg>` before writing code. Do not guess.

**Workflow**
- Tests run from the repo root: `pnpm test` (all) or `pnpm vitest run --project <name>`.
- Commit after every task. End every commit message with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

**Local services**
- Local Postgres for dev/tests: `postgres://mmgc:mmgc@localhost:55432/<db>` (from `docker compose up -d postgres`).

---

## File map (this part)

```
package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.mjs,
.prettierrc, .editorconfig, .nvmrc, vitest.config.ts, vitest.shared.ts
docker-compose.yml, .env.example
packages/domain/   package.json tsconfig.json vitest.config.ts
  src/index.ts
  src/format.ts            Indian digit grouping (shared by money + weight)
  src/money.ts             paise parse/format/round
  src/percent.ts           basis points parse/format
  src/weight.ts            milligrams parse/format
  src/ltv.ts               LTV bands schema + band lookup
  src/mobile.ts            Indian mobile normalisation
  src/dates.ts             Asia/Kolkata business date helpers
  src/org.ts               ROLES, DEPARTMENTS, LOAN_TYPES constants
  src/scheme.ts            scheme config schema + per-loan-type validation
  src/*.test.ts
packages/db/       package.json tsconfig.json vitest.config.ts drizzle.config.ts
  drizzle/                 generated + custom SQL migrations (committed)
  src/index.ts             createDb, types, schema + operator re-exports
  src/client.ts            pool + drizzle instance
  src/errors.ts            pg error helpers (unique violation, etc.)
  src/migrate.ts           CLI: run migrations against DATABASE_URL
  src/schema/index.ts, org.ts, auth.ts, audit.ts
  src/testing/index.ts     createTestDb (clone of template)
  src/testing/global-setup.ts   builds migrated template DB once
  src/*.test.ts
packages/modules/platform/ package.json tsconfig.json vitest.config.ts
  src/index.ts
  src/errors.ts            DomainError family
  src/permissions.ts       roles, permissions matrix, two-person helper
  src/permissions.test.ts
```

---

### Task 1: Monorepo scaffold + money maths

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.editorconfig`, `.nvmrc`, `vitest.config.ts`, `vitest.shared.ts`
- Create: `packages/domain/package.json`, `packages/domain/tsconfig.json`, `packages/domain/vitest.config.ts`, `packages/domain/src/index.ts`, `packages/domain/src/format.ts`, `packages/domain/src/money.ts`
- Test: `packages/domain/src/money.test.ts`

**Interfaces:**
- Produces (`@mmgc/domain`):
  - `type Paise = bigint`
  - `class MoneyParseError extends Error`
  - `parseRupees(input: string): Paise`
  - `formatINR(value: Paise, opts?: { paise?: 'auto'|'always'|'never'; symbol?: boolean }): string`
  - `formatINRShort(value: Paise): string`
  - `type RoundingMode = 'PAISA'|'RUPEE'|'RUPEE_UP'`
  - `ROUNDING_MODES`
  - `divHalfUp(n: bigint, d: bigint): bigint`
  - `divCeil(n: bigint, d: bigint): bigint`
  - `divRound(n: bigint, d: bigint, mode: RoundingMode): Paise`
  - `percentOf(amount: Paise, rateBps: number, mode: RoundingMode): Paise`
  - `groupIndian(digits: string): string`

- [ ] **Step 1: Create root workspace files**

`package.json`:
```json
{
  "name": "mmgc-360",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@12.23.0",
  "engines": { "node": ">=22" },
  "scripts": {
    "dev": "pnpm --filter @mmgc/web dev",
    "build": "pnpm --filter @mmgc/web build",
    "typecheck": "pnpm -r --parallel typecheck",
    "lint": "eslint .",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "pnpm --filter @mmgc/web test:e2e",
    "services:up": "docker compose up -d postgres minio",
    "db:generate": "pnpm --filter @mmgc/db generate",
    "db:migrate": "pnpm --filter @mmgc/db migrate",
    "db:seed": "pnpm --filter @mmgc/platform seed"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - "apps/*"
  - "packages/domain"
  - "packages/db"
  - "packages/ui"
  - "packages/modules/*"
```

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "exactOptionalPropertyTypes": false,
    "isolatedModules": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
    "jsx": "preserve",
    "noEmit": true
  }
}
```

`.nvmrc`:
```
22
```

`.editorconfig`:
```
root = true
[*]
indent_style = space
indent_size = 2
end_of_line = lf
insert_final_newline = true
charset = utf-8
```

`.prettierrc`:
```json
{ "singleQuote": true, "semi": true, "printWidth": 110, "trailingComma": "all" }
```

`eslint.config.mjs`:
```js
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/.next/**', '**/dist/**', '**/coverage/**',
      '**/drizzle/**', '**/playwright-report/**', '**/test-results/**', '.superpowers/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-imports': ['error', {
        paths: [{ name: 'drizzle-orm', message: 'Import operators from @mmgc/db instead.' }],
      }],
    },
  },
  {
    files: ['packages/db/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
);
```

`vitest.shared.ts`:
```ts
import { fileURLToPath } from 'node:url';

export const TEST_ENV = {
  DATABASE_ADMIN_URL: process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres',
  // Test-only key: base64 of the ASCII string "0123456789abcdef0123456789abcdef".
  APP_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
};

export const DB_GLOBAL_SETUP = fileURLToPath(
  new URL('./packages/db/src/testing/global-setup.ts', import.meta.url),
);
```

`vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      'packages/modules/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
    ],
  },
});
```
(These are config-file globs. Packages that don't exist yet simply don't match, so no error.)

- [ ] **Step 2: Install root dev dependencies**

Run:
```bash
pnpm add -Dw typescript@~5.9.3 vitest@~3.2.7 fast-check@^4 eslint@^9 @eslint/js@^9 typescript-eslint eslint-plugin-react-hooks@^5 prettier @types/node@^22
```
Expected: `pnpm-lock.yaml` is created and no errors.

- [ ] **Step 3: Create the domain package skeleton**

`packages/domain/package.json`:
```json
{
  "name": "@mmgc/domain",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit -p tsconfig.json" }
}
```

`packages/domain/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "include": ["src"] }
```

`packages/domain/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';

export default defineProject({ test: { name: 'domain', environment: 'node' } });
```

Run: `pnpm --filter @mmgc/domain add zod@^4`

- [ ] **Step 4: Write the failing money tests**

`packages/domain/src/money.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MoneyParseError, divCeil, divHalfUp, divRound, formatINR, formatINRShort, parseRupees, percentOf,
} from './money';

describe('parseRupees', () => {
  it.each([
    ['25200', 2520000n],
    ['25,200.50', 2520050n],
    ['₹ 1,23,456.78', 12345678n],
    ['0.5', 50n],
    ['7', 700n],
    ['-10.25', -1025n],
  ])('parses %s', (input, expected) => {
    expect(parseRupees(input)).toBe(expected);
  });

  it.each(['', '   ', 'abc', '1.234', '1..2', '--5', '12a', '.5'])('rejects %j', (input) => {
    expect(() => parseRupees(input)).toThrow(MoneyParseError);
  });
});

describe('formatINR', () => {
  it('uses Indian digit grouping', () => {
    expect(formatINR(12345678n)).toBe('₹1,23,456.78');
    expect(formatINR(1847380200n)).toBe('₹1,84,73,802');
    expect(formatINR(99900n)).toBe('₹999');
    expect(formatINR(100000n)).toBe('₹1,000');
  });
  it('hides zero paise in auto mode, shows them in always mode', () => {
    expect(formatINR(2520000n)).toBe('₹25,200');
    expect(formatINR(2520000n, { paise: 'always' })).toBe('₹25,200.00');
  });
  it('rounds half-up in never mode', () => {
    expect(formatINR(2520050n, { paise: 'never' })).toBe('₹25,201');
    expect(formatINR(2520049n, { paise: 'never' })).toBe('₹25,200');
  });
  it('handles small, zero and negative values', () => {
    expect(formatINR(5n)).toBe('₹0.05');
    expect(formatINR(0n)).toBe('₹0');
    expect(formatINR(-1025n)).toBe('-₹10.25');
    expect(formatINR(2520050n, { symbol: false })).toBe('25,200.50');
  });
  it('round-trips with parseRupees for any amount', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }), (p) => {
        expect(parseRupees(formatINR(p, { paise: 'always' }))).toBe(p);
      }),
    );
  });
});

describe('formatINRShort', () => {
  it('uses Cr and L for large amounts', () => {
    expect(formatINRShort(64830000000n)).toBe('₹64.83 Cr');
    expect(formatINRShort(1250000000n)).toBe('₹1.25 Cr');
    expect(formatINRShort(125000000n)).toBe('₹12.50 L');
    expect(formatINRShort(5901000n)).toBe('₹59,010');
    expect(formatINRShort(-125000000n)).toBe('-₹12.50 L');
  });
});

describe('division and rounding', () => {
  it('divHalfUp and divCeil', () => {
    expect(divHalfUp(105n, 10n)).toBe(11n);
    expect(divHalfUp(104n, 10n)).toBe(10n);
    expect(divCeil(101n, 10n)).toBe(11n);
    expect(divCeil(100n, 10n)).toBe(10n);
  });
  it('divRound PAISA rounds half-up to the paisa', () => {
    expect(divRound(1050n, 100n, 'PAISA')).toBe(11n);
    expect(divRound(1049n, 100n, 'PAISA')).toBe(10n);
  });
  it('divRound RUPEE rounds half-up to the rupee', () => {
    expect(divRound(14950n, 1n, 'RUPEE')).toBe(15000n);
    expect(divRound(14949n, 1n, 'RUPEE')).toBe(14900n);
  });
  it('divRound RUPEE_UP rounds up to the next rupee', () => {
    expect(divRound(14901n, 1n, 'RUPEE_UP')).toBe(15000n);
    expect(divRound(15000n, 1n, 'RUPEE_UP')).toBe(15000n);
  });
  it('divRound is symmetric for negative values', () => {
    expect(divRound(-1050n, 100n, 'PAISA')).toBe(-11n);
  });
  it('rejects a non-positive divisor', () => {
    expect(() => divRound(1n, 0n, 'PAISA')).toThrow(RangeError);
  });
});

describe('percentOf', () => {
  it("matches MMGC's real loan: ₹2,81,000 at 3% a month for 7 months = ₹59,010", () => {
    const monthly = percentOf(28100000n, 300, 'PAISA');
    expect(monthly).toBe(843000n);
    expect(formatINR(monthly * 7n)).toBe('₹59,010');
  });
  it('2.75% of ₹4,68,000 = ₹12,870', () => {
    expect(percentOf(46800000n, 275, 'PAISA')).toBe(1287000n);
  });
});
```

- [ ] **Step 5: Run the tests to verify they fail**

Run: `pnpm vitest run --project domain`
Expected: FAIL, because `./money` does not exist.

- [ ] **Step 6: Implement `format.ts` and `money.ts`**

`packages/domain/src/format.ts`:
```ts
/** Groups a string of digits the Indian way: 12345678 -> 1,23,45,678. */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}
```

`packages/domain/src/money.ts`:
```ts
import { groupIndian } from './format';

/** Money is always a whole number of paise. ₹1 = 100n. */
export type Paise = bigint;
export type PaiseDisplay = 'auto' | 'always' | 'never';
export const ROUNDING_MODES = ['PAISA', 'RUPEE', 'RUPEE_UP'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

export class MoneyParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'MoneyParseError';
  }
}

const MONEY_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/** Parses what a person types ("25,200.50", "₹ 7") into paise. */
export function parseRupees(input: string): Paise {
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (cleaned === '') throw new MoneyParseError(input, 'Enter an amount');
  const m = MONEY_RE.exec(cleaned);
  if (!m) throw new MoneyParseError(input, 'Enter rupees like 25200 or 25,200.50');
  const sign = m[1];
  const rupees = m[2] ?? '0';
  const paise = (m[3] ?? '').padEnd(2, '0');
  const value = BigInt(rupees) * 100n + BigInt(paise === '' ? '0' : paise);
  return sign ? -value : value;
}

/** ₹1,23,456.78 — Indian grouping. */
export function formatINR(value: Paise, opts: { paise?: PaiseDisplay; symbol?: boolean } = {}): string {
  const { paise = 'auto', symbol = true } = opts;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  let rupees = abs / 100n;
  let p = abs % 100n;
  if (paise === 'never') {
    if (p >= 50n) rupees += 1n;
    p = 0n;
  }
  const showPaise = paise === 'always' || (paise === 'auto' && p !== 0n);
  const body = groupIndian(rupees.toString()) + (showPaise ? `.${p.toString().padStart(2, '0')}` : '');
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${body}`;
}

const CRORE: Paise = 100n * 10_000_000n;
const LAKH: Paise = 100n * 100_000n;

/** ₹64.83 Cr / ₹12.50 L / ₹59,010 — for dashboard tiles only. */
export function formatINRShort(value: Paise): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scaled = (unit: Paise, suffix: string) => {
    const hundredths = divHalfUp(abs * 100n, unit);
    return `${negative ? '-' : ''}₹${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')} ${suffix}`;
  };
  if (abs >= CRORE) return scaled(CRORE, 'Cr');
  if (abs >= LAKH) return scaled(LAKH, 'L');
  return formatINR(value, { paise: 'never' });
}

function assertPositiveDivisor(d: bigint): void {
  if (d <= 0n) throw new RangeError('Divisor must be positive');
}

/** n / d rounded half-up (n >= 0). */
export function divHalfUp(n: bigint, d: bigint): bigint {
  assertPositiveDivisor(d);
  if (n < 0n) return -divHalfUp(-n, d);
  return (n * 2n + d) / (2n * d);
}

/** n / d rounded up (n >= 0). */
export function divCeil(n: bigint, d: bigint): bigint {
  assertPositiveDivisor(d);
  if (n < 0n) return -divCeil(-n, d);
  return (n + d - 1n) / d;
}

/** Divides a paise numerator and rounds to the scheme's rounding unit. */
export function divRound(n: bigint, d: bigint, mode: RoundingMode): Paise {
  assertPositiveDivisor(d);
  switch (mode) {
    case 'PAISA':
      return divHalfUp(n, d);
    case 'RUPEE':
      return divHalfUp(n, d * 100n) * 100n;
    case 'RUPEE_UP':
      return divCeil(n, d * 100n) * 100n;
  }
}

/** amount × rate%, where rateBps is basis points (3% = 300). */
export function percentOf(amount: Paise, rateBps: number, mode: RoundingMode): Paise {
  if (!Number.isInteger(rateBps)) throw new RangeError('rateBps must be an integer');
  return divRound(amount * BigInt(rateBps), 10_000n, mode);
}
```

`packages/domain/src/index.ts`:
```ts
export * from './format';
export * from './money';
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `pnpm vitest run --project domain`
Expected: PASS (all money tests).

- [ ] **Step 8: Typecheck, lint and commit**

Run: `pnpm typecheck && pnpm lint`
Expected: no errors.

```bash
git add -A
git commit -m "feat(domain): monorepo scaffold and money maths in paise

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Percent, weight, mobile, dates, LTV, org constants, scheme config

**Files:**
- Create:
  - `packages/domain/src/percent.ts`
  - `packages/domain/src/weight.ts`
  - `packages/domain/src/mobile.ts`
  - `packages/domain/src/dates.ts`
  - `packages/domain/src/ltv.ts`
  - `packages/domain/src/org.ts`
  - `packages/domain/src/scheme.ts`
- Modify: `packages/domain/src/index.ts`
- Test:
  - `packages/domain/src/percent.test.ts`
  - `packages/domain/src/weight.test.ts`
  - `packages/domain/src/mobile.test.ts`
  - `packages/domain/src/dates.test.ts`
  - `packages/domain/src/ltv.test.ts`
  - `packages/domain/src/scheme.test.ts`

**Interfaces:**
- Consumes: `ROUNDING_MODES`, `divHalfUp`, `Paise`, `groupIndian` from Task 1.
- Produces:
  - **Percent:**
    - `parsePercentToBps(input: string): number`
    - `formatBps(bps: number): string`
    - `class PercentParseError`
  - **Weight:**
    - `type Milligrams = number`
    - `parseGrams(input: string): Milligrams`
    - `formatGrams(mg: Milligrams): string`
    - `class WeightParseError`
  - **Mobile:** `normalizeMobile(input: string): string | null`
  - **Dates:**
    - `todayIST(now?: Date): string`
    - `addDays(date: string, days: number): string`
    - `isIsoDate(s: string): boolean`
  - **LTV:**
    - `LTV_BANDS = ['SAFE','WATCH','HIGH','CRITICAL']`
    - `type LtvBand`
    - `ltvBandsSchema`
    - `type LtvBands = { safeBelowBps: number; watchBelowBps: number; highBelowBps: number }`
    - `computeLtvBps(outstanding: Paise, collateralValue: Paise): number | null`
    - `ltvBandFor(ltvBps: number, bands: LtvBands): LtvBand`
  - **Org constants:**
    - `ROLES` (14 values, see code), `type Role`
    - `DEPARTMENTS` (12 values), `type Department`
    - `LOAN_TYPES = ['GOLD','UNSECURED','BIKE','CAR']`, `type LoanType`
  - **Scheme config:**
    - `INTEREST_METHODS`, `MONTH_COUNTING`, `PART_MONTH`, `PENAL_BASIS`, `EMI_METHODS`
    - `schemeConfigSchema`
    - `type SchemeConfig`
    - `schemeConfigFor(loanType: LoanType)`: a Zod schema enforcing the per-type rules

- [ ] **Step 1: Write the failing tests**

`packages/domain/src/percent.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { PercentParseError, formatBps, parsePercentToBps } from './percent';

describe('percent', () => {
  it.each([['2.75', 275], ['3', 300], ['0.5', 50], ['18.25', 1825], [' 2.5 % ', 250]])('parses %s', (i, e) => {
    expect(parsePercentToBps(i)).toBe(e);
  });
  it.each(['', '-1', '12.345', 'abc', '1.2.3'])('rejects %j', (i) => {
    expect(() => parsePercentToBps(i)).toThrow(PercentParseError);
  });
  it('formats without trailing zeros', () => {
    expect(formatBps(275)).toBe('2.75%');
    expect(formatBps(300)).toBe('3%');
    expect(formatBps(250)).toBe('2.5%');
    expect(formatBps(5)).toBe('0.05%');
    expect(formatBps(14100)).toBe('141%');
  });
});
```

`packages/domain/src/weight.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { WeightParseError, formatGrams, parseGrams } from './weight';

describe('weight', () => {
  it.each([['12.345', 12345], ['12', 12000], ['0.1', 100], ['1,920.5', 1920500]])('parses %s g', (i, e) => {
    expect(parseGrams(i)).toBe(e);
  });
  it.each(['', '-1', '1.2345', 'x'])('rejects %j', (i) => {
    expect(() => parseGrams(i)).toThrow(WeightParseError);
  });
  it('formats with 3 decimals and grouping', () => {
    expect(formatGrams(4812000)).toBe('4,812.000 g');
    expect(formatGrams(29000)).toBe('29.000 g');
    expect(formatGrams(5)).toBe('0.005 g');
  });
  it('round-trips', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 10 ** 12 }), (mg) => {
      expect(parseGrams(formatGrams(mg).replace(' g', ''))).toBe(mg);
    }));
  });
});
```

`packages/domain/src/mobile.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { normalizeMobile } from './mobile';

describe('normalizeMobile', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['09876543210', '9876543210'],
    ['91-98765-43210', '9876543210'],
  ])('normalises %s', (i, e) => expect(normalizeMobile(i)).toBe(e));
  it.each(['12345', '5123456789', '98765432101', '', 'abcdefghij'])('rejects %j', (i) => {
    expect(normalizeMobile(i)).toBeNull();
  });
});
```

`packages/domain/src/dates.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { addDays, isIsoDate, todayIST } from './dates';

describe('dates', () => {
  it('todayIST uses Asia/Kolkata', () => {
    // 2026-11-27T20:00:00Z is 28 Nov 01:30 in India
    expect(todayIST(new Date('2026-11-27T20:00:00Z'))).toBe('2026-11-28');
    expect(todayIST(new Date('2026-11-27T10:00:00Z'))).toBe('2026-11-27');
  });
  it('addDays crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('isIsoDate', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('27/11/2026')).toBe(false);
  });
});
```

`packages/domain/src/ltv.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { computeLtvBps, ltvBandFor, ltvBandsSchema } from './ltv';

const bands = { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 };

describe('ltv', () => {
  it('computes LTV in basis points, half-up', () => {
    expect(computeLtvBps(14100n, 10000n)).toBe(14100);
    expect(computeLtvBps(2n, 3n)).toBe(6667);
    expect(computeLtvBps(100n, 0n)).toBeNull();
  });
  it('maps to bands like the Collections Desk (below 90 / 90-100 / 100-120 / 120+)', () => {
    expect(ltvBandFor(8999, bands)).toBe('SAFE');
    expect(ltvBandFor(9000, bands)).toBe('WATCH');
    expect(ltvBandFor(10000, bands)).toBe('HIGH');
    expect(ltvBandFor(11999, bands)).toBe('HIGH');
    expect(ltvBandFor(12000, bands)).toBe('CRITICAL');
  });
  it('requires increasing thresholds', () => {
    expect(ltvBandsSchema.safeParse(bands).success).toBe(true);
    expect(ltvBandsSchema.safeParse({ ...bands, watchBelowBps: 8000 }).success).toBe(false);
  });
});
```

`packages/domain/src/scheme.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { schemeConfigFor, type SchemeConfig } from './scheme';

const goldConfig: SchemeConfig = {
  interestMethod: 'MONTHLY',
  rateBps: 300,
  monthCounting: 'CALENDAR',
  partMonth: 'ROUND_UP',
  minimumDays: 15,
  graceDays: 7,
  penalRateBps: 200,
  penalBasis: 'OVERDUE_INTEREST',
  rounding: 'RUPEE',
  tenureMonths: 12,
  maxLtvBps: 7500,
  ratePerGramPaise: { '916': '650000', '999': '710000' },
  emiMethod: null,
};

describe('scheme config', () => {
  it('accepts a valid gold scheme', () => {
    expect(schemeConfigFor('GOLD').safeParse(goldConfig).success).toBe(true);
  });
  it('gold needs a rate per gram and a max LTV', () => {
    const r = schemeConfigFor('GOLD').safeParse({ ...goldConfig, ratePerGramPaise: {}, maxLtvBps: null });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('ratePerGramPaise');
    expect(paths).toContain('maxLtvBps');
  });
  it('non-gold needs an EMI method', () => {
    const bike = { ...goldConfig, ratePerGramPaise: {}, maxLtvBps: null, emiMethod: null };
    expect(schemeConfigFor('BIKE').safeParse(bike).success).toBe(false);
    expect(schemeConfigFor('BIKE').safeParse({ ...bike, emiMethod: 'FLAT' }).success).toBe(true);
  });
  it('rejects a zero rate and bad purity keys', () => {
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, rateBps: 0 }).success).toBe(false);
    expect(schemeConfigFor('GOLD').safeParse({ ...goldConfig, ratePerGramPaise: { '22K': '1' } }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run --project domain`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement**

`packages/domain/src/percent.ts`:
```ts
export class PercentParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'PercentParseError';
  }
}

const PCT_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

/** "2.75" -> 275 basis points. Up to 2 decimals, never negative. */
export function parsePercentToBps(input: string): number {
  const cleaned = input.replace(/[%\s]/g, '');
  const m = PCT_RE.exec(cleaned);
  if (!m) throw new PercentParseError(input, 'Enter a percentage like 3 or 2.75');
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? '').padEnd(2, '0') || '0');
  return whole * 100 + frac;
}

/** 275 -> "2.75%", 300 -> "3%". */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = Math.abs(bps % 100);
  if (frac === 0) return `${whole}%`;
  return `${whole}.${frac.toString().padStart(2, '0').replace(/0$/, '')}%`;
}
```

`packages/domain/src/weight.ts`:
```ts
import { groupIndian } from './format';

/** Gold weight is always a whole number of milligrams. */
export type Milligrams = number;

export class WeightParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'WeightParseError';
  }
}

const W_RE = /^(\d+)(?:\.(\d{1,3}))?$/;

/** "12.345" (grams) -> 12345 mg. */
export function parseGrams(input: string): Milligrams {
  const cleaned = input.replace(/[,\s]/g, '').replace(/g$/i, '');
  const m = W_RE.exec(cleaned);
  if (!m) throw new WeightParseError(input, 'Enter grams like 12.345 (up to 3 decimals)');
  const mg = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0') || '0');
  if (!Number.isSafeInteger(mg)) throw new WeightParseError(input, 'Weight is too large');
  return mg;
}

/** 4812000 -> "4,812.000 g". */
export function formatGrams(mg: Milligrams): string {
  if (!Number.isSafeInteger(mg) || mg < 0) throw new RangeError('Weight must be a non-negative whole number of mg');
  const grams = Math.trunc(mg / 1000);
  const rest = (mg % 1000).toString().padStart(3, '0');
  return `${groupIndian(grams.toString())}.${rest} g`;
}
```

`packages/domain/src/mobile.ts`:
```ts
/** Returns the 10-digit Indian mobile number, or null if it is not one. */
export function normalizeMobile(input: string): string | null {
  let digits = input.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}
```

`packages/domain/src/dates.ts`:
```ts
const IST = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** Today's business date in India, as YYYY-MM-DD. */
export function todayIST(now: Date = new Date()): string {
  return IST.format(now);
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, days: number): string {
  if (!isIsoDate(date)) throw new RangeError(`Not a date: ${date}`);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
```

`packages/domain/src/ltv.ts`:
```ts
import { z } from 'zod';
import { divHalfUp, type Paise } from './money';

export const LTV_BANDS = ['SAFE', 'WATCH', 'HIGH', 'CRITICAL'] as const;
export type LtvBand = (typeof LTV_BANDS)[number];

const bps = z.number().int().min(1).max(100_000);

export const ltvBandsSchema = z
  .object({ safeBelowBps: bps, watchBelowBps: bps, highBelowBps: bps })
  .refine((b) => b.safeBelowBps < b.watchBelowBps && b.watchBelowBps < b.highBelowBps, {
    message: 'Bands must increase: Safe < Watch < High',
  });
export type LtvBands = z.infer<typeof ltvBandsSchema>;

/** Outstanding ÷ collateral value, in basis points (141% = 14100). */
export function computeLtvBps(outstanding: Paise, collateralValue: Paise): number | null {
  if (collateralValue <= 0n) return null;
  return Number(divHalfUp(outstanding * 10_000n, collateralValue));
}

export function ltvBandFor(ltvBps: number, bands: LtvBands): LtvBand {
  if (ltvBps < bands.safeBelowBps) return 'SAFE';
  if (ltvBps < bands.watchBelowBps) return 'WATCH';
  if (ltvBps < bands.highBelowBps) return 'HIGH';
  return 'CRITICAL';
}
```

`packages/domain/src/org.ts`:
```ts
/** The 14 roles — see docs/roles-and-modules.md. */
export const ROLES = [
  'MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS',
  'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER',
] as const;
export type Role = (typeof ROLES)[number];

export const DEPARTMENTS = [
  'LEADERSHIP', 'ACCOUNTS', 'OPERATIONS', 'IT', 'BANKER', 'COMPLIANCE',
  'COLLECTION', 'HR_ADMIN', 'LOCKER', 'INVESTMENT', 'MARKETING', 'APPRAISAL',
] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const LOAN_TYPES = ['GOLD', 'UNSECURED', 'BIKE', 'CAR'] as const;
export type LoanType = (typeof LOAN_TYPES)[number];
```

`packages/domain/src/scheme.ts`:
```ts
import { z } from 'zod';
import { ROUNDING_MODES } from './money';
import type { LoanType } from './org';

export const INTEREST_METHODS = ['MONTHLY', 'DAILY'] as const;
export const MONTH_COUNTING = ['CALENDAR', 'DAYS_30'] as const;
export const PART_MONTH = ['ROUND_UP', 'PRO_RATA'] as const;
export const PENAL_BASIS = ['OVERDUE_INTEREST', 'OUTSTANDING_PRINCIPAL'] as const;
export const EMI_METHODS = ['FLAT', 'REDUCING'] as const;

const bps = z.number().int().min(0).max(100_000);
const paiseString = z.string().regex(/^\d+$/, 'Must be a whole number of paise');

/**
 * Every interest rule is a setting. rateBps is per month for MONTHLY schemes
 * and per year for DAILY schemes; penalRateBps uses the same period.
 */
export const schemeConfigSchema = z.object({
  interestMethod: z.enum(INTEREST_METHODS),
  rateBps: bps.refine((v) => v > 0, 'Interest rate must be more than 0'),
  monthCounting: z.enum(MONTH_COUNTING),
  partMonth: z.enum(PART_MONTH),
  minimumDays: z.number().int().min(0).max(366),
  graceDays: z.number().int().min(0).max(366),
  penalRateBps: bps,
  penalBasis: z.enum(PENAL_BASIS),
  rounding: z.enum(ROUNDING_MODES),
  tenureMonths: z.number().int().min(1).max(120),
  maxLtvBps: bps.max(10_000).nullable(),
  ratePerGramPaise: z.record(z.string().regex(/^\d{3}$/, 'Purity must be 3 digits like 916'), paiseString),
  emiMethod: z.enum(EMI_METHODS).nullable(),
});
export type SchemeConfig = z.infer<typeof schemeConfigSchema>;

/** Adds the rules that depend on the loan type. */
export function schemeConfigFor(loanType: LoanType) {
  return schemeConfigSchema.superRefine((c, ctx) => {
    if (loanType === 'GOLD') {
      if (Object.keys(c.ratePerGramPaise).length === 0) {
        ctx.addIssue({ code: 'custom', path: ['ratePerGramPaise'], message: 'Add a rate per gram for at least one purity' });
      }
      if (c.maxLtvBps === null || c.maxLtvBps === 0) {
        ctx.addIssue({ code: 'custom', path: ['maxLtvBps'], message: 'Set the maximum loan-to-value for gold' });
      }
    } else if (c.emiMethod === null) {
      ctx.addIssue({ code: 'custom', path: ['emiMethod'], message: 'Choose how the EMI is calculated' });
    }
  });
}
```

`packages/domain/src/index.ts`:
```ts
export * from './format';
export * from './money';
export * from './percent';
export * from './weight';
export * from './mobile';
export * from './dates';
export * from './ltv';
export * from './org';
export * from './scheme';
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run --project domain`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(domain): percent, weight, mobile, dates, LTV bands, org constants, scheme config

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Docker services + database package + test-DB harness

**Files:**
- Create:
  - `docker-compose.yml`
  - `.env.example`
  - `packages/db/package.json`
  - `packages/db/tsconfig.json`
  - `packages/db/vitest.config.ts`
  - `packages/db/drizzle.config.ts`
  - `packages/db/src/index.ts`
  - `packages/db/src/client.ts`
  - `packages/db/src/errors.ts`
  - `packages/db/src/migrate.ts`
  - `packages/db/src/schema/index.ts`
  - `packages/db/src/testing/index.ts`
  - `packages/db/src/testing/global-setup.ts`
  - `packages/db/drizzle/0000_extensions.sql` (custom migration)
- Test: `packages/db/src/client.test.ts`

**Interfaces:**
- Produces (`@mmgc/db`):
  - `createDb(url: string, opts?: { max?: number }): { db: Db; pool: pg.Pool }`
  - `type Db`, `type Tx`, `type DbOrTx = Db | Tx`
  - `isUniqueViolation(e: unknown): boolean`
  - re-exports `and, or, not, eq, ne, gt, gte, lt, lte, desc, asc, sql, inArray, isNull, isNotNull, ilike, count, max`
- Produces (`@mmgc/db/migrate`): `migrateDatabase(url: string): Promise<void>`, `MIGRATIONS_DIR`.
- Produces (`@mmgc/db/testing`):
  - `createTestDb(): Promise<TestDb>`
  - `interface TestDb { db: Db; pool: pg.Pool; url: string; drop(): Promise<void> }`
- SQL function `forbid_mutation()`: a trigger function that raises an exception. It is used by every append-only table.

- [ ] **Step 1: Docker services and env example**

`docker-compose.yml`:
```yaml
name: mmgc360
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: mmgc
      POSTGRES_PASSWORD: mmgc
      POSTGRES_DB: mmgc
      TZ: Asia/Kolkata
    ports: ["55432:5432"]
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mmgc -d mmgc"]
      interval: 5s
      timeout: 3s
      retries: 20
  minio:
    image: minio/minio:latest
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: mmgcminio
      MINIO_ROOT_PASSWORD: mmgcminio-dev-secret
    ports: ["59000:9000", "59001:9001"]
    volumes: [miniodata:/data]
volumes:
  pgdata:
  miniodata:
```

`.env.example`:
```bash
# Copy to .env and fill in. Never commit .env.
DATABASE_URL=postgres://mmgc:mmgc@localhost:55432/mmgc
DATABASE_ADMIN_URL=postgres://mmgc:mmgc@localhost:55432/postgres
# 32 random bytes, base64:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
APP_ENCRYPTION_KEY=
APP_ORIGIN=http://localhost:3200
WEBAUTHN_RP_ID=localhost
SESSION_COOKIE_SECURE=false
S3_ENDPOINT=http://localhost:59000
S3_REGION=ap-south-1
S3_ACCESS_KEY=mmgcminio
S3_SECRET_KEY=mmgcminio-dev-secret
S3_BUCKET_FILES=mmgc-files
S3_BUCKET_BACKUPS=mmgc-backups
```

Run: `docker compose up -d postgres && docker compose ps`
Expected: `postgres` is `healthy` after a few seconds.

- [ ] **Step 2: Create the db package**

`packages/db/package.json`:
```json
{
  "name": "@mmgc/db",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./testing": "./src/testing/index.ts",
    "./migrate": "./src/migrate.ts"
  },
  "scripts": {
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "generate": "drizzle-kit generate",
    "migrate": "tsx src/migrate.ts"
  }
}
```

Run:
```bash
pnpm --filter @mmgc/db add drizzle-orm@^0.45 pg@^8 @mmgc/domain@workspace:*
pnpm --filter @mmgc/db add -D drizzle-kit@^0.31 @types/pg tsx
```

`packages/db/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "include": ["src", "drizzle.config.ts"] }
```

`packages/db/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../vitest.shared';

export default defineProject({
  test: {
    name: 'db',
    environment: 'node',
    globalSetup: [DB_GLOBAL_SETUP],
    env: TEST_ENV,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
```

`packages/db/drizzle.config.ts`:
```ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://mmgc:mmgc@localhost:55432/mmgc' },
  strict: true,
});
```

`packages/db/src/schema/index.ts` (empty for now; tables are added in later tasks):
```ts
export {};
```

`packages/db/src/client.ts`:
```ts
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export function createDb(url: string, opts: { max?: number } = {}) {
  const pool = new pg.Pool({ connectionString: url, max: opts.max ?? 10 });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>['db'];
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;
```

`packages/db/src/errors.ts`:
```ts
function pgCode(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null) return undefined;
  const direct = (e as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (e as { cause?: unknown }).cause;
  return cause ? pgCode(cause) : undefined;
}

export const isUniqueViolation = (e: unknown) => pgCode(e) === '23505';
export const isCheckViolation = (e: unknown) => pgCode(e) === '23514';
export const isRaisedException = (e: unknown) => pgCode(e) === 'P0001';
```

`packages/db/src/index.ts`:
```ts
export { createDb, type Db, type Tx, type DbOrTx } from './client';
export * from './errors';
export * from './schema';
export {
  and, or, not, eq, ne, gt, gte, lt, lte, desc, asc, sql, inArray, isNull, isNotNull, ilike, count, max,
} from 'drizzle-orm';
```

`packages/db/src/migrate.ts`:
```ts
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

export async function migrateDatabase(url: string): Promise<void> {
  const { db, pool } = createDb(url, { max: 1 });
  try {
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  await migrateDatabase(url);
  console.log('Migrations applied.');
}
```

- [ ] **Step 3: Create the first (custom) migration**

Run: `pnpm --filter @mmgc/db exec drizzle-kit generate --custom --name=extensions`
Expected: it creates `packages/db/drizzle/0000_extensions.sql` (empty) plus `drizzle/meta/*`.

Replace the content of `packages/db/drizzle/0000_extensions.sql` with:
```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'P0001';
END
$$;
```

- [ ] **Step 4: Test-DB harness**

`packages/db/src/testing/global-setup.ts`:
```ts
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { MIGRATIONS_DIR, migrateDatabase } from '../migrate';

export const TEMPLATE_DB = 'mmgc_test_template';
const LOCK_KEY = 727360002;

export function adminUrl(): string {
  return process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres';
}

export function urlFor(database: string): string {
  const u = new URL(adminUrl());
  u.pathname = `/${database}`;
  return u.toString();
}

function migrationsFingerprint(): string {
  const hash = createHash('sha256');
  const files = (readdirSync(MIGRATIONS_DIR, { recursive: true }) as string[])
    .filter((f) => statSync(path.join(MIGRATIONS_DIR, f)).isFile())
    .sort();
  for (const f of files) hash.update(f).update(readFileSync(path.join(MIGRATIONS_DIR, f)));
  return hash.digest('hex');
}

/** Builds a migrated template database once; test files clone it. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await admin.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    const fp = migrationsFingerprint();
    const existing = await admin.query<{ c: string | null }>(
      `SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = $1`,
      [TEMPLATE_DB],
    );
    if (existing.rows[0]?.c === fp) return;
    await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEMPLATE_DB}`);
    await migrateDatabase(urlFor(TEMPLATE_DB));
    await admin.query(`COMMENT ON DATABASE ${TEMPLATE_DB} IS '${fp}'`);
  } finally {
    await admin.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    await admin.end();
  }
}
```

`packages/db/src/testing/index.ts`:
```ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db } from '../client';
import { TEMPLATE_DB, adminUrl, urlFor } from './global-setup';

export interface TestDb {
  db: Db;
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

async function withAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** A fresh, fully migrated database for one test file. Call drop() in afterAll. */
export async function createTestDb(): Promise<TestDb> {
  const name = `mmgc_t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await withAdmin(async (c) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await c.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
        return;
      } catch (e) {
        // 55006 = template busy (another clone in progress); retry briefly.
        if ((e as { code?: string }).code !== '55006' || attempt >= 20) throw e;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  });
  const url = urlFor(name);
  const { db, pool } = createDb(url, { max: 5 });
  return {
    db,
    pool,
    url,
    async drop() {
      await pool.end();
      await withAdmin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}
```

- [ ] **Step 5: Write the failing harness test**

`packages/db/src/client.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('test database', () => {
  it('connects and has pgcrypto', async () => {
    const r = await t.db.execute(sql`SELECT encode(digest('abc', 'sha256'), 'hex') AS h`);
    expect(r.rows[0]).toEqual({ h: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' });
  });
  it('has the forbid_mutation trigger function', async () => {
    const r = await t.db.execute(sql`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'forbid_mutation'`);
    expect(r.rows[0]).toEqual({ n: 1 });
  });
});
```

- [ ] **Step 6: Run the test**

Run: `pnpm vitest run --project db`
Expected: PASS (2 tests). If it fails with a connection error, start Postgres: `pnpm services:up`.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat(db): docker services, drizzle client, migrations and per-test databases

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Org, staff and auth schema

**Files:**
- Create:
  - `packages/db/src/schema/org.ts`
  - `packages/db/src/schema/auth.ts`
  - generated `packages/db/drizzle/0001_org_auth.sql`
- Modify: `packages/db/src/schema/index.ts`
- Test: `packages/db/src/schema.org.test.ts`

**Interfaces:**
- Consumes: `ROLES`, `DEPARTMENTS` from `@mmgc/domain`.
- Produces tables (Drizzle objects exported from `@mmgc/db`):
  - `branches` { id, code, name, address, active, createdAt }
  - `concerns` { id, code, name, active, createdAt }
  - `staff` { id, name, mobile, pinHash, pinIsStarter, failedPinAttempts, lockedUntil, totpSecretEnc, totpEnabledAt, totpLastStep, branchId, department, isDepartmentHead, active, createdAt, updatedAt }
  - `staffRoles` { staffId, role }
  - `sessions` { id, staffId, createdAt, lastSeenAt, expiresAt, mfaVerified, ip, userAgent, revokedAt }
  - `passkeys` { id, staffId, publicKey, counter, transports, deviceName, createdAt, lastUsedAt }
  - `authChallenges` { id, purpose, challenge, staffId, expiresAt, createdAt }
- Enums: `roleEnum` (pg name `staff_role`), `departmentEnum` (pg name `department`).

- [ ] **Step 1: Write the schema**

`packages/db/src/schema/org.ts`:
```ts
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { DEPARTMENTS, ROLES } from '@mmgc/domain';

export const roleEnum = pgEnum('staff_role', ROLES);
export const departmentEnum = pgEnum('department', DEPARTMENTS);

const createdAt = () => timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const branches = pgTable('branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const concerns = pgTable('concerns', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const staff = pgTable(
  'staff',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    mobile: text('mobile').notNull().unique(),
    pinHash: text('pin_hash').notNull(),
    pinIsStarter: boolean('pin_is_starter').notNull().default(true),
    failedPinAttempts: integer('failed_pin_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'date' }),
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true, mode: 'date' }),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    department: departmentEnum('department').notNull(),
    isDepartmentHead: boolean('is_department_head').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [check('staff_mobile_format', sql`${t.mobile} ~ '^[6-9][0-9]{9}$'`)],
);

export const staffRoles = pgTable(
  'staff_roles',
  {
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.role] })],
);
```

`packages/db/src/schema/auth.ts`:
```ts
import { bigint, boolean, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** id = sha256(hex) of the session token; the token itself is never stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    ip: text('ip'),
    userAgent: text('user_agent'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('sessions_staff_idx').on(t.staffId)],
);

/** WebAuthn credentials ("fingerprint / Face ID unlock"). id = base64url credential id. */
export const passkeys = pgTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    publicKey: text('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array().notNull().default([]),
    deviceName: text('device_name').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('passkeys_staff_idx').on(t.staffId)],
);

export const authChallenges = pgTable('auth_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  purpose: text('purpose').notNull(),
  challenge: text('challenge').notNull(),
  staffId: uuid('staff_id').references(() => staff.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
```

`packages/db/src/schema/index.ts`:
```ts
export * from './org';
export * from './auth';
```

- [ ] **Step 2: Generate the migration**

Run: `pnpm --filter @mmgc/db exec drizzle-kit generate --name=org_auth`
Expected: it creates `packages/db/drizzle/0001_org_auth.sql` with `CREATE TYPE "public"."staff_role"`, the tables and the `staff_mobile_format` check. Open it and confirm all 7 tables are present.

- [ ] **Step 3: Write the schema tests**

`packages/db/src/schema.org.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import { branches, staff, staffRoles } from './schema';
import { isCheckViolation, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
beforeAll(async () => {
  t = await createTestDb();
  const [b] = await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning();
  branchId = b!.id;
});
afterAll(async () => { await t.drop(); });

const base = () => ({ name: 'Test', pinHash: 'x', branchId, department: 'IT' as const });

describe('staff table', () => {
  it('stores staff with roles and cascades role deletion', async () => {
    const [s] = await t.db.insert(staff).values({ ...base(), mobile: '9876543210' }).returning();
    await t.db.insert(staffRoles).values([{ staffId: s!.id, role: 'IT_ADMIN' }, { staffId: s!.id, role: 'MD' }]);
    expect(await t.db.select().from(staffRoles).where(eq(staffRoles.staffId, s!.id))).toHaveLength(2);
    await t.db.delete(staff).where(eq(staff.id, s!.id));
    expect(await t.db.select().from(staffRoles).where(eq(staffRoles.staffId, s!.id))).toHaveLength(0);
  });

  it('rejects a duplicate mobile', async () => {
    await t.db.insert(staff).values({ ...base(), mobile: '9000000001' });
    await expect(t.db.insert(staff).values({ ...base(), mobile: '9000000001' })).rejects.toSatisfy(isUniqueViolation);
  });

  it('rejects a mobile that is not a 10-digit Indian number', async () => {
    await expect(t.db.insert(staff).values({ ...base(), mobile: '12345' })).rejects.toSatisfy(isCheckViolation);
  });
});
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run --project db`
Expected: PASS. The template is rebuilt automatically because the migration fingerprint changed.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(db): branches, concerns, staff, roles, sessions, passkeys schema

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Tamper-evident, append-only audit log

**Files:**
- Create:
  - `packages/db/src/schema/audit.ts`
  - generated `packages/db/drizzle/0002_audit_log.sql`
  - custom `packages/db/drizzle/0003_audit_log_guards.sql`
- Modify: `packages/db/src/schema/index.ts`
- Test: `packages/db/src/audit.test.ts`

**Interfaces:**
- Produces:
  - table `auditLog` { id, seq, at, actorStaffId, action, entityType, entityId, before, after, reason, ip, prevHash, hash }
  - SQL function `audit_verify() RETURNS bigint`: returns the `seq` of the first broken row, or NULL if the whole chain is intact
- Behaviour:
  - `seq`, `prev_hash` and `hash` are always set by a trigger, never by the app.
  - UPDATE, DELETE and TRUNCATE on `audit_log` raise an exception (SQLSTATE `P0001`).

- [ ] **Step 1: Schema**

`packages/db/src/schema/audit.ts`:
```ts
import { sql } from 'drizzle-orm';
import { bigint, bigserial, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { staff } from './org';

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    /** Chain order, assigned by trigger under a lock. Never set by the app. */
    seq: bigint('seq', { mode: 'bigint' }).notNull().default(sql`0`),
    at: timestamp('at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    actorStaffId: uuid('actor_staff_id').references(() => staff.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason'),
    ip: text('ip'),
    prevHash: text('prev_hash'),
    hash: text('hash').notNull().default(''),
  },
  (t) => [
    uniqueIndex('audit_log_seq_idx').on(t.seq),
    index('audit_log_entity_idx').on(t.entityType, t.entityId),
    index('audit_log_actor_idx').on(t.actorStaffId),
  ],
);
```

Append to `packages/db/src/schema/index.ts`:
```ts
export * from './audit';
```

Run: `pnpm --filter @mmgc/db exec drizzle-kit generate --name=audit_log`
Expected: creates `drizzle/0002_audit_log.sql`.

Note on the unique index: every insert first gets `seq = 0` from the default, but the trigger replaces it before the row is stored, so the index never sees duplicates.

- [ ] **Step 2: Custom guard migration**

Run: `pnpm --filter @mmgc/db exec drizzle-kit generate --custom --name=audit_log_guards`

Fill `packages/db/drizzle/0003_audit_log_guards.sql`:
```sql
CREATE SEQUENCE IF NOT EXISTS audit_chain_seq;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_row_digest(
  p_prev text, p_at timestamptz, p_actor uuid, p_action text, p_entity_type text,
  p_entity_id text, p_before jsonb, p_after jsonb, p_reason text
) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(concat_ws('|',
    coalesce(p_prev, ''),
    to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    coalesce(p_actor::text, ''),
    p_action,
    p_entity_type,
    coalesce(p_entity_id, ''),
    coalesce(p_before::text, ''),
    coalesce(p_after::text, ''),
    coalesce(p_reason, '')
  ), 'sha256'), 'hex')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_log_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_hash text;
BEGIN
  -- Serialise writers so the chain has exactly one order.
  PERFORM pg_advisory_xact_lock(727360001);
  SELECT hash INTO last_hash FROM audit_log ORDER BY seq DESC LIMIT 1;
  NEW.seq := nextval('audit_chain_seq');
  NEW.at := coalesce(NEW.at, now());
  NEW.prev_hash := last_hash;
  NEW.hash := audit_row_digest(last_hash, NEW.at, NEW.actor_staff_id, NEW.action, NEW.entity_type,
                               NEW.entity_id, NEW.before, NEW.after, NEW.reason);
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_chain();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_verify() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE
  r record;
  expected_prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY seq LOOP
    IF r.prev_hash IS DISTINCT FROM expected_prev
       OR r.hash <> audit_row_digest(r.prev_hash, r.at, r.actor_staff_id, r.action, r.entity_type,
                                     r.entity_id, r.before, r.after, r.reason) THEN
      RETURN r.seq;
    END IF;
    expected_prev := r.hash;
  END LOOP;
  RETURN NULL;
END
$$;
```

- [ ] **Step 3: Write the failing tests**

`packages/db/src/audit.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import { auditLog } from './schema';
import { isRaisedException } from './errors';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const verify = async () => {
  const r = await t.db.execute(sql`SELECT audit_verify()::text AS broken`);
  return (r.rows[0] as { broken: string | null }).broken;
};

describe('audit_log', () => {
  it('chains each row to the previous one', async () => {
    await t.db.insert(auditLog).values({ action: 'test.a', entityType: 'x', after: { amount: '100' } });
    await t.db.insert(auditLog).values({ action: 'test.b', entityType: 'x' });
    const rows = await t.db.select().from(auditLog).orderBy(auditLog.seq);
    expect(rows[0]!.prevHash).toBeNull();
    expect(rows[1]!.prevHash).toBe(rows[0]!.hash);
    expect(rows[1]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verify()).toBeNull();
  });

  it('keeps one chain under concurrent inserts', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => t.db.insert(auditLog).values({ action: `c.${i}`, entityType: 'x' })),
    );
    expect(await verify()).toBeNull();
  });

  it('rejects UPDATE, DELETE and TRUNCATE', async () => {
    const [row] = await t.db.select().from(auditLog).limit(1);
    await expect(t.db.update(auditLog).set({ action: 'hacked' }).where(eq(auditLog.id, row!.id)))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(auditLog).where(eq(auditLog.id, row!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE audit_log`)).rejects.toSatisfy(isRaisedException);
  });

  it('detects tampering done by a superuser who disables the guard', async () => {
    const [first] = await t.db.select().from(auditLog).orderBy(auditLog.seq).limit(1);
    await t.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change`);
    await t.db.execute(sql`UPDATE audit_log SET action = 'tampered' WHERE id = ${first!.id}`);
    await t.db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_change`);
    expect(await verify()).toBe(first!.seq.toString());
  });
});
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run --project db`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(db): append-only hash-chained audit log with verification

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Roles, permissions, errors and the two-person rule

**Files:**
- Create:
  - `packages/modules/platform/package.json`
  - `packages/modules/platform/tsconfig.json`
  - `packages/modules/platform/vitest.config.ts`
  - `packages/modules/platform/src/index.ts`
  - `packages/modules/platform/src/errors.ts`
  - `packages/modules/platform/src/permissions.ts`
- Test: `packages/modules/platform/src/permissions.test.ts`

**Interfaces:**
- Consumes: `ROLES`, `Role` from `@mmgc/domain`.
- Produces (`@mmgc/platform`):
  - `class DomainError extends Error { code: string }`
  - `ValidationError(message, fieldErrors?: Record<string,string>)`
  - `ForbiddenError(message?)`, `NotFoundError(message?)`, `ConflictError(message)`
  - `TwoPersonViolation(what: string)`
  - `PERMISSIONS`, `type Permission`
  - `can(roles: readonly Role[], p: Permission): boolean`
  - `interface Actor { staffId: string; roles: readonly Role[]; branchId: string }`
  - `assertCan(actor: Actor, p: Permission): void`
  - `MFA_REQUIRED_ROLES`, `requiresMfa(roles): boolean`
  - `PRIVILEGED_ROLES`, `canAssignRoles(actorRoles, roles): boolean`
  - `assertDifferentPeople(first: string | null | undefined, second: string, what: string): void`
  - `parseInput<T>(schema: ZodType<T>, input: unknown): T`. It throws `ValidationError` with a field-errors map.

- [ ] **Step 1: Package skeleton**

`packages/modules/platform/package.json`:
```json
{
  "name": "@mmgc/platform",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit -p tsconfig.json" }
}
```

Run: `pnpm --filter @mmgc/platform add @mmgc/domain@workspace:* @mmgc/db@workspace:* zod@^4`

`packages/modules/platform/tsconfig.json`:
```json
{ "extends": "../../../tsconfig.base.json", "include": ["src"] }
```

`packages/modules/platform/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../../vitest.shared';

export default defineProject({
  test: {
    name: 'platform',
    environment: 'node',
    globalSetup: [DB_GLOBAL_SETUP],
    env: TEST_ENV,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
```

- [ ] **Step 2: Write the failing tests**

`packages/modules/platform/src/permissions.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ForbiddenError, TwoPersonViolation, ValidationError, assertCan, assertDifferentPeople, can,
  canAssignRoles, parseInput, requiresMfa,
} from './index';

describe('permissions', () => {
  it('lets only MDs approve gold rates and change business settings', () => {
    expect(can(['MD'], 'goldRate.approve')).toBe(true);
    expect(can(['OH'], 'goldRate.approve')).toBe(false);
    expect(can(['MD'], 'settings.manage')).toBe(true);
    expect(can(['IT_ADMIN'], 'settings.manage')).toBe(false);
  });
  it('lets IT Admin manage staff but not business settings', () => {
    expect(can(['IT_ADMIN'], 'admin.staff.manage')).toBe(true);
    expect(can(['COLLECTION'], 'admin.staff.manage')).toBe(false);
  });
  it('combines several roles', () => {
    expect(can(['COLLECTION', 'OH'], 'audit.view')).toBe(true);
  });
  it('assertCan throws ForbiddenError', () => {
    expect(() => assertCan({ staffId: 'a', roles: ['COLLECTION'], branchId: 'b' }, 'audit.view')).toThrow(ForbiddenError);
  });
  it('requires 2FA for MD, OH, Accounts and Compliance only', () => {
    expect(requiresMfa(['MD'])).toBe(true);
    expect(requiresMfa(['ACCOUNTS'])).toBe(true);
    expect(requiresMfa(['COMPLIANCE', 'COLLECTION'])).toBe(true);
    expect(requiresMfa(['COLLECTION', 'FIELD_RUNNER'])).toBe(false);
  });
  it('only an MD can give the MD, OH or IT Admin role', () => {
    expect(canAssignRoles(['IT_ADMIN'], ['COLLECTION'])).toBe(true);
    expect(canAssignRoles(['IT_ADMIN'], ['MD'])).toBe(false);
    expect(canAssignRoles(['HR_ADMIN'], ['IT_ADMIN'])).toBe(false);
    expect(canAssignRoles(['MD'], ['MD', 'OH', 'IT_ADMIN'])).toBe(true);
  });
});

describe('two-person rule', () => {
  it('throws when the same person does both steps', () => {
    expect(() => assertDifferentPeople('s1', 's1', 'propose and approve a gold rate')).toThrow(TwoPersonViolation);
    expect(() => assertDifferentPeople('s1', 's1', 'x')).toThrow(/same person/);
  });
  it('passes for different people or a system-created first step', () => {
    expect(() => assertDifferentPeople('s1', 's2', 'x')).not.toThrow();
    expect(() => assertDifferentPeople(null, 's2', 'x')).not.toThrow();
  });
});

describe('parseInput', () => {
  it('returns parsed data or a ValidationError with field errors', () => {
    const s = z.object({ name: z.string().min(2, 'Name is too short'), age: z.number() });
    expect(parseInput(s, { name: 'Ravi', age: 3 })).toEqual({ name: 'Ravi', age: 3 });
    try {
      parseInput(s, { name: 'R', age: 'x' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.name).toBe('Name is too short');
      expect((e as ValidationError).fieldErrors.age).toBeDefined();
    }
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run --project platform`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement**

`packages/modules/platform/src/errors.ts`:
```ts
import type { ZodType } from 'zod';

export class DomainError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, public readonly fieldErrors: Record<string, string> = {}) {
    super('VALIDATION', message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'You do not have permission to do this.') {
    super('FORBIDDEN', message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'This record was not found. It may have been removed.') {
    super('NOT_FOUND', message);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string) {
    super('CONFLICT', message);
  }
}

export class TwoPersonViolation extends DomainError {
  constructor(what: string) {
    super('TWO_PERSON', `The same person cannot ${what}. Ask a colleague to do the second step.`);
  }
}

/** Validates untrusted input; throws ValidationError with one message per field. */
export function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    fieldErrors[key] ??= issue.message;
  }
  throw new ValidationError('Please correct the highlighted fields.', fieldErrors);
}
```

`packages/modules/platform/src/permissions.ts`:
```ts
import { ROLES, type Role } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation } from './errors';

export { ROLES, type Role };

export const PERMISSIONS = [
  'admin.staff.manage',
  'admin.org.manage',
  'settings.manage',
  'schemes.manage',
  'goldRate.propose',
  'goldRate.approve',
  'audit.view',
  'dashboard.view',
  'search.staff',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Permission, readonly Role[]> = {
  'admin.staff.manage': ['MD', 'IT_ADMIN', 'HR_ADMIN'],
  'admin.org.manage': ['MD', 'IT_ADMIN'],
  'settings.manage': ['MD'],
  'schemes.manage': ['MD'],
  'goldRate.propose': ['MD', 'OH', 'ACCOUNTS'],
  'goldRate.approve': ['MD'],
  'audit.view': ['MD', 'OH', 'COMPLIANCE', 'IT_ADMIN'],
  'dashboard.view': ['MD', 'OH'],
  'search.staff': ['MD', 'OH', 'IT_ADMIN', 'HR_ADMIN'],
};

export interface Actor {
  staffId: string;
  roles: readonly Role[];
  branchId: string;
}

export function can(roles: readonly Role[], p: Permission): boolean {
  const allowed = MATRIX[p];
  return roles.some((r) => allowed.includes(r));
}

export function assertCan(actor: Actor, p: Permission): void {
  if (!can(actor.roles, p)) throw new ForbiddenError();
}

export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE']);
export const requiresMfa = (roles: readonly Role[]) => roles.some((r) => MFA_REQUIRED_ROLES.has(r));

/** Roles that only an MD may grant, change or reset. */
export const PRIVILEGED_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'IT_ADMIN']);

export function canAssignRoles(actorRoles: readonly Role[], roles: readonly Role[]): boolean {
  if (actorRoles.includes('MD')) return true;
  return roles.every((r) => !PRIVILEGED_ROLES.has(r));
}

/** Two-person rule. `first` may be null when the system did the first step. */
export function assertDifferentPeople(first: string | null | undefined, second: string, what: string): void {
  if (first && first === second) throw new TwoPersonViolation(what);
}
```

`packages/modules/platform/src/index.ts`:
```ts
export * from './errors';
export * from './permissions';
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run --project platform`
Expected: PASS.

- [ ] **Step 6: Full check and commit**

Run: `pnpm typecheck && pnpm lint && pnpm test`
Expected: all green.

```bash
git add -A
git commit -m "feat(platform): roles, permission matrix, errors and two-person rule

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review notes (1A)

**Spec coverage:**
- Money in paise: Task 1
- Weight in mg, LTV bands, scheme rules as settings: Task 2
- Docker and Postgres: Task 3
- Org, staff and sessions: Task 4
- Tamper-evident audit: Task 5
- Two-person rule, 14 roles and MFA roles: Task 6

The rest of Stage 1 is in parts 1B–1D.
