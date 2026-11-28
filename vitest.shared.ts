import { fileURLToPath } from 'node:url';

export const TEST_ENV = {
  DATABASE_ADMIN_URL: process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres',
  // Test-only key: base64 of the ASCII string "0123456789abcdef0123456789abcdef".
  APP_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
};

export const DB_GLOBAL_SETUP = fileURLToPath(
  new URL('./packages/db/src/testing/global-setup.ts', import.meta.url),
);
