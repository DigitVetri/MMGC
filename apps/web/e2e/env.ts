import { e2eQrSigner } from './aadhaar-signer';

/** Override per worktree when several agents run E2E at once. */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3210);
export const E2E_DB = process.env.E2E_DB ?? 'mmgc_e2e';
export const ADMIN_URL = process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres';
export const E2E_DATABASE_URL = (() => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${E2E_DB}`;
  return u.toString();
})();
/**
 * D10: the E2E server connects as a LOGIN member of the non-owner mmgc_app role (created by reset-db), like production,
 * so every journey proves the app needs no owner rights. One role per E2E database (roles are cluster-wide).
 */
export const E2E_APP_USER = `${E2E_DB}_web`.replace(/[^a-z0-9_]/g, '_');
/** Test-only password. */
export const E2E_APP_PASSWORD = 'e2e-app-user-password-tests-only';
export const E2E_APP_DATABASE_URL = (() => {
  const u = new URL(E2E_DATABASE_URL);
  u.username = E2E_APP_USER;
  u.password = E2E_APP_PASSWORD;
  return u.toString();
})();
/** Test-only key, never used outside E2E. */
export const E2E_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
/** Test-only lookup key (base64 of "e2e-lookup-key-for-tests-only-00"). */
export const E2E_LOOKUP_KEY = 'ZTJlLWxvb2t1cC1rZXktZm9yLXRlc3RzLW9ubHktMDA=';
export const E2E_SERVER_ENV = {
  DATABASE_URL: E2E_APP_DATABASE_URL,
  APP_ENCRYPTION_KEY: E2E_ENCRYPTION_KEY,
  APP_LOOKUP_KEY: E2E_LOOKUP_KEY,
  // AI stays off in E2E (no ANTHROPIC_API_KEY); journeys use the manual paths.
  ANTHROPIC_API_KEY: '',
  APP_ORIGIN: `http://localhost:${E2E_PORT}`,
  WEBAUTHN_RP_ID: 'localhost',
  SESSION_COOKIE_SECURE: 'false',
  /** T1: the server trusts only this run's throwaway Secure QR signer (aadhaar-signer.ts). */
  get AADHAAR_QR_CERT_PEM_PATH() {
    return e2eQrSigner().publicKeyPath;
  },
};
