import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script (no type declarations)
import { stripPublicServerSources } from '../../scripts/strip-public-server-sources.mjs';

describe('strip-public-server-sources (minor 5)', () => {
  it('removes worker sources the bundler copied into the public media folder and keeps real assets', () => {
    const next = mkdtempSync(join(tmpdir(), 'mmgc-next-'));
    const media = join(next, 'static', 'media');
    mkdirSync(media, { recursive: true });
    for (const f of ['import-worker.2gvequwll54du.ts', 'decode-worker.abc.mjs', 'font.woff2', 'logo.svg', 'x.cjs']) writeFileSync(join(media, f), 'x');
    expect(stripPublicServerSources(next).sort()).toEqual(['decode-worker.abc.mjs', 'import-worker.2gvequwll54du.ts', 'x.cjs']);
    expect(readdirSync(media).sort()).toEqual(['font.woff2', 'logo.svg']);
    expect(stripPublicServerSources(join(next, 'missing'))).toEqual([]);
  });
});
