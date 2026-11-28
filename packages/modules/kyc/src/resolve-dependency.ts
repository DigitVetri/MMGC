// Owner: T1. Resolves a dependency's file path at run time: from this package first (dev, tests, `next start`), then
// from the app directory (the bundled / standalone server, where the web app's node_modules hold the same packages).
import { createRequire } from 'node:module';
import { join } from 'node:path';

const cache = new Map<string, string>();

export function resolveDependency(specifier: string): string {
  const hit = cache.get(specifier);
  if (hit) return hit;
  for (const base of [import.meta.url, join(process.cwd(), 'package.json')]) {
    try {
      const path = createRequire(base).resolve(specifier);
      cache.set(specifier, path);
      return path;
    } catch {
      // try the next base
    }
  }
  throw new Error(`A QR/photo decoder library is not installed (${specifier}).`);
}
