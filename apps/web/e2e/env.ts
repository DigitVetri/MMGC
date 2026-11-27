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
