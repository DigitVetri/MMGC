// Minor 5: `next build` (Turbopack) publishes a copy of a server-side worker's source under .next/static/media for
// every `new Worker(new URL('./x.ts', import.meta.url))` — readable by anyone at /_next/static/media/... The server
// itself runs the bundled worker chunk (.next/server/chunks/…), never that copy. This step, run right after the build,
// deletes server source files (.ts, .mts, .cts, .mjs, .cjs) from the public media folder and lists what it removed.
// The decoder sandbox's worker is started by file path instead and never lands there (see decode-sandbox.ts).
import console from 'node:console';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const SERVER_SOURCE = /\.(?:ts|mts|cts|mjs|cjs)$/i;

/** Removes server source files from `<nextDir>/static/media`; returns the removed file names. */
export function stripPublicServerSources(nextDir) {
  const media = join(nextDir, 'static', 'media');
  let names;
  try {
    names = readdirSync(media);
  } catch {
    return [];
  }
  const removed = names.filter((n) => SERVER_SOURCE.test(n));
  for (const n of removed) rmSync(join(media, n));
  return removed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const removed = stripPublicServerSources(join(process.cwd(), '.next'));
  console.log(removed.length ? `[build] removed server sources from .next/static/media: ${removed.join(', ')}` : '[build] no server sources in .next/static/media');
}
