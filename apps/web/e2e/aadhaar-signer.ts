// Owner: T1. A throwaway Secure QR signing key for one E2E run, kept outside the repo (OS temp dir). The E2E server
// trusts only its public key (AADHAAR_QR_CERT_PEM_PATH, see env.ts); specs sign synthetic QRs with the private key.
// Created once in the Playwright runner when the config loads; workers inherit E2E_QR_SIGNER_DIR and reuse it.
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR_ENV = 'E2E_QR_SIGNER_DIR';

export function e2eQrSigner(): { publicKeyPath: string; privateKeyPem: string } {
  let dir = process.env[DIR_ENV];
  if (!dir || !existsSync(join(dir, 'signer.key.pem'))) {
    dir = mkdtempSync(join(tmpdir(), 'mmgc-e2e-qr-signer-'));
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(join(dir, 'public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(join(dir, 'signer.key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    process.env[DIR_ENV] = dir;
  }
  return { publicKeyPath: join(dir, 'public.pem'), privateKeyPem: readFileSync(join(dir, 'signer.key.pem'), 'utf8') };
}
