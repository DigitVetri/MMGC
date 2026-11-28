'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { AadhaarQrScanner } from '@/components/aadhaar/aadhaar-qr-scanner';
import { AadhaarScanSummary } from '@/components/aadhaar/aadhaar-scan-summary';
import type { AadhaarScanResult } from '@/components/aadhaar/scan-types';

export function ScanTool() {
  const t = useTranslations('aadhaar');
  const [mobile, setMobile] = useState('');
  const [result, setResult] = useState<AadhaarScanResult | null>(null);
  return (
    <div className="space-y-4">
      <Field label={t('mobileLabel')} htmlFor="aadhaar-mobile" hint={t('mobileHint')} className="max-w-sm">
        <Input
          id="aadhaar-mobile"
          name="mobile"
          inputMode="numeric"
          autoComplete="off"
          maxLength={14}
          value={mobile}
          onChange={(e) => setMobile(e.target.value)}
        />
      </Field>
      <AadhaarQrScanner mobile={mobile.trim() || undefined} onResult={setResult} />
      {result?.ok && <AadhaarScanSummary result={result} />}
    </div>
  );
}
