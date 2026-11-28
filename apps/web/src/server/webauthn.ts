import 'server-only';
import type { WebAuthnConfig } from '@mmgc/platform';
import { env } from './env';

export const webAuthnConfig = (): WebAuthnConfig => ({
  rpId: env('WEBAUTHN_RP_ID'),
  rpName: 'MMGC-360',
  origin: env('APP_ORIGIN'),
});
