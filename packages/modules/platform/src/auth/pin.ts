import { randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/** Returns an error message, or null when the new PIN is acceptable. */
export function validateNewPin(pin: string): string | null {
  if (!/^\d{6}$/.test(pin)) return 'PIN must be exactly 6 digits';
  if (/^(\d)\1{5}$/.test(pin)) return 'PIN cannot be the same digit six times';
  if ('0123456789'.includes(pin) || '9876543210'.includes(pin)) return 'PIN cannot be a sequence like 123456';
  return null;
}

export function hashPin(pin: string): Promise<string> {
  return hash(pin, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPin(pinHash: string, pin: string): Promise<boolean> {
  try {
    return await verify(pinHash, pin);
  } catch {
    return false;
  }
}

/** A random 6-digit starter PIN that passes validateNewPin. */
export function generateStarterPin(): string {
  for (;;) {
    const pin = randomInt(0, 1_000_000).toString().padStart(6, '0');
    if (validateNewPin(pin) === null) return pin;
  }
}
