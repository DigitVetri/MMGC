import 'server-only';

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return v;
}

export const isSecureCookie = () => process.env.SESSION_COOKIE_SECURE === 'true';
