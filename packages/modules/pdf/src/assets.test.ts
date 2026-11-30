import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MMGC_LOGO_PNG_B64, NOTO_SANS_TAMIL_BOLD_B64, NOTO_SANS_TAMIL_REGULAR_B64 } from './assets.generated';

const require = createRequire(import.meta.url);
const same = (b64: string, file: string) => Buffer.from(b64, 'base64').equals(readFileSync(file));

// The embedded assets are exactly the npm package's font files and the web app's logo (regenerate with
// `node packages/modules/pdf/scripts/embed-assets.mjs`).
describe('embedded PDF assets', () => {
  it('fonts are Noto Sans Tamil from @expo-google-fonts/noto-sans-tamil (OFL)', () => {
    expect(same(NOTO_SANS_TAMIL_REGULAR_B64, require.resolve('@expo-google-fonts/noto-sans-tamil/400Regular/NotoSansTamil_400Regular.ttf'))).toBe(true);
    expect(same(NOTO_SANS_TAMIL_BOLD_B64, require.resolve('@expo-google-fonts/noto-sans-tamil/700Bold/NotoSansTamil_700Bold.ttf'))).toBe(true);
  });
  it('the logo is the web app brand logo', () => {
    expect(same(MMGC_LOGO_PNG_B64, fileURLToPath(new URL('../../../../apps/web/public/brand/mmgc-logo.png', import.meta.url)))).toBe(true);
  });
});
