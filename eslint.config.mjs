import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/.next/**', '**/dist/**', '**/coverage/**',
      '**/drizzle/**', '**/playwright-report/**', '**/test-results/**', '.superpowers/**', '.worktrees/**',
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
    // Test-only fixtures (a committed test signing key, synthetic QR builders) must never reach app code. A later
    // no-restricted-imports entry replaces an earlier one, so the drizzle-orm rule is repeated here.
    files: ['**/*.{ts,tsx,mts,mjs}'],
    ignores: ['**/*.test.{ts,tsx}', '**/e2e/**', 'packages/modules/kyc/src/testing/**', '**/testing/**'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: 'drizzle-orm', message: 'Import operators from @mmgc/db instead.' }],
        patterns: [{ group: ['@mmgc/kyc/testing', '@mmgc/kyc/testing/*'], message: 'Test-only fixtures: import only from tests and E2E.' }],
      }],
    },
  },
  {
    // Stage 4: lending (3a booking) uses only the custody kernel entry point, and the kernel never imports lending, so
    // the package-level lending ↔ custody link is never a module cycle. Repeats the rules above (a later entry replaces them).
    files: ['packages/modules/lending/src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/testing/**'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'drizzle-orm', message: 'Import operators from @mmgc/db instead.' },
          { name: '@mmgc/custody', message: 'Import the custody kernel from @mmgc/custody/kernel (no lending ↔ custody module cycle).' },
        ],
        patterns: [{ group: ['@mmgc/kyc/testing', '@mmgc/kyc/testing/*'], message: 'Test-only fixtures: import only from tests and E2E.' }],
      }],
    },
  },
  {
    files: ['packages/modules/custody/src/core.ts', 'packages/modules/custody/src/kernel.ts', 'packages/modules/custody/src/types.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'drizzle-orm', message: 'Import operators from @mmgc/db instead.' },
          { name: '@mmgc/lending', message: 'The custody kernel must not import lending (lending imports the kernel).' },
        ],
        patterns: [{ group: ['@mmgc/kyc/testing', '@mmgc/kyc/testing/*'], message: 'Test-only fixtures: import only from tests and E2E.' }],
      }],
    },
  },
  {
    files: ['packages/db/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // I6 (Stage 2) / Stage 3a integration: a gatedAction body gets the database it must use as its second parameter
    // (the transaction its idempotency key commits in). getDb() there throws at run time only — catch it at lint time.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "CallExpression[callee.name='gatedAction'] > :function:nth-child(2) CallExpression[callee.name='getDb']",
        message: 'Use the body\'s `db` parameter: (user, db) => … — getDb() throws inside a keyed action (I6).',
      }],
    },
  },
);
