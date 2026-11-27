import 'server-only';

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return v;
}

/** Secure cookies by default in production; set SESSION_COOKIE_SECURE=false to opt out (e.g. plain-HTTP E2E). */
export const isSecureCookie = () =>
  process.env.SESSION_COOKIE_SECURE === 'true' ||
  (process.env.NODE_ENV === 'production' && process.env.SESSION_COOKIE_SECURE !== 'false');
