'use client';
// Owner: T1. Aadhaar Secure QR scanner: device camera (BarcodeDetector, zxing-wasm fallback) or an uploaded photo/PDF.
// The QR is decoded and its UIDAI signature verified on the server (POST /api/aadhaar/decode); the result goes to the
// caller through `onResult`. Usage (e.g. T2's registration wizard):
//   <AadhaarQrScanner mobile={typedMobile} onResult={(r) => r.ok ? fillFrom(r) : offerManualEntry(r.reason)} />
// Keep `r.qrText` and send it with the form: the server re-reads and re-verifies it (never trust `r.status`).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Camera, RotateCcw, Upload, X } from 'lucide-react';
import { Alert, Button, buttonClass, cn } from '@mmgc/ui';
import { createQrFrameReader, isOldAadhaarXml, isSecureQrText, type QrFrameReader } from './qr-frame-reader';
import {
  AADHAAR_DECODE_URL, AADHAAR_UPLOAD_ACCEPT, AADHAAR_UPLOAD_MAX_BYTES,
  type AadhaarScanResponse, type AadhaarScanResult, type AadhaarScanSource,
} from './scan-types';

type Phase = 'idle' | 'starting' | 'scanning' | 'reading' | 'done';
type Notice = { tone: 'danger' | 'warn' | 'info'; text: string };

const ACCEPTED = AADHAAR_UPLOAD_ACCEPT.split(',');
const FRAME_INTERVAL_MS = { native: 200, zxing: 350 } as const;

export interface AadhaarQrScannerProps {
  /** Called once per finished scan: a decoded QR (verified or not) or the reason it could not be used. */
  onResult: (result: AadhaarScanResult) => void;
  /** Typed mobile number to compare with the QR's mobile hash (result.mobileMatch). */
  mobile?: string;
  className?: string;
}

export function AadhaarQrScanner({ onResult, mobile, className }: AadhaarQrScannerProps) {
  const t = useTranslations('aadhaar');
  const [phase, setPhase] = useState<Phase>('idle');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [result, setResult] = useState<AadhaarScanResult | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const reader = useRef<QrFrameReader | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const onResultRef = useRef(onResult);
  const mobileRef = useRef(mobile);
  useEffect(() => {
    onResultRef.current = onResult;
    mobileRef.current = mobile;
  });

  const stopCamera = useCallback(() => {
    active.current = false;
    clearTimeout(timer.current);
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);
  useEffect(() => () => {
    stopCamera();
    request.current?.abort(); // a check still in flight must not update a scanner that is gone
  }, [stopCamera]);

  const finish = useCallback((r: AadhaarScanResult) => {
    setResult(r);
    setPhase('done');
    onResultRef.current(r);
    requestAnimationFrame(() => statusRef.current?.focus());
  }, []);

  const fail = useCallback((text: string, tone: Notice['tone'] = 'danger') => {
    setPhase('idle');
    setNotice({ tone, text });
  }, []);

  const submit = useCallback(async (body: { qrText: string } | { file: File }) => {
    setPhase('reading');
    setNotice(null);
    setHint(null);
    const fd = new FormData();
    if ('qrText' in body) fd.set('qrText', body.qrText);
    else fd.set('file', body.file);
    if (mobileRef.current) fd.set('mobile', mobileRef.current);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    let res: Response;
    try {
      res = await fetch(AADHAAR_DECODE_URL, { method: 'POST', body: fd, credentials: 'same-origin', signal: controller.signal });
    } catch {
      if (!controller.signal.aborted) fail(t('scanner.networkError'));
      return;
    }
    if (controller.signal.aborted) return;
    let data: AadhaarScanResponse | null = null;
    if ((res.headers.get('content-type') ?? '').includes('application/json')) {
      try {
        data = (await res.json()) as AadhaarScanResponse;
      } catch {
        data = null;
      }
    }
    if (controller.signal.aborted) return;
    if (!data) {
      fail(res.redirected ? t('scanner.signedOut') : t('scanner.unexpected', { ref: String(res.status) }));
      return;
    }
    if ('error' in data) {
      const text = {
        SIGNED_OUT: t('scanner.signedOut'),
        FORBIDDEN: t('scanner.forbidden'),
        BAD_REQUEST: t('scanner.badRequest'),
        RATE_LIMITED: t('scanner.rateLimited'),
        UNEXPECTED: t('scanner.unexpected', { ref: data.ref ?? '-' }),
      }[data.error];
      fail(text);
      return;
    }
    finish(data);
  }, [fail, finish, t]);

  const tick = useCallback(async () => {
    if (!active.current || !reader.current || !video.current) return;
    let texts: string[] = [];
    try {
      texts = await reader.current.read(video.current);
    } catch {
      texts = [];
    }
    if (!active.current) return;
    const secure = texts.find(isSecureQrText);
    if (secure) {
      stopCamera();
      await submit({ qrText: secure });
      return;
    }
    if (texts.some(isOldAadhaarXml)) {
      // The old QR carries the full Aadhaar number: it is recognised here and never sent to the server.
      stopCamera();
      finish({ ok: false, source: 'CAMERA', reason: 'OLD_XML_QR' });
      return;
    }
    if (texts.length) setHint(t('scanner.notAadhaarQr'));
    timer.current = setTimeout(tick, FRAME_INTERVAL_MS[reader.current.kind]);
  }, [finish, stopCamera, submit, t]);

  const startCamera = async () => {
    setNotice(null);
    setHint(null);
    setResult(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      fail(window.isSecureContext === false ? t('scanner.cameraInsecure') : t('scanner.cameraMissing'), 'warn');
      return;
    }
    setPhase('starting');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      stream.current = s;
      const v = video.current;
      if (!v) throw new Error('no video element');
      v.srcObject = s;
      await v.play();
      reader.current ??= await createQrFrameReader();
      active.current = true;
      setPhase('scanning');
      void tick();
    } catch (e) {
      stopCamera();
      const name = e instanceof Error ? e.name : '';
      fail(
        name === 'NotAllowedError' || name === 'SecurityError' ? t('scanner.cameraDenied')
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? t('scanner.cameraMissing')
            : t('scanner.cameraFailed'),
        'warn',
      );
    }
  };

  const cancelCamera = () => {
    stopCamera();
    setPhase('idle');
    setHint(null);
  };

  const onFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setResult(null);
    if (file.size > AADHAAR_UPLOAD_MAX_BYTES) return fail(t('failure.TOO_LARGE'));
    if (file.type && !ACCEPTED.includes(file.type)) return fail(t('failure.UNSUPPORTED_TYPE'));
    await submit({ file });
  };

  const reset = () => {
    setResult(null);
    setNotice(null);
    setPhase('idle');
  };

  const cameraOn = phase === 'starting' || phase === 'scanning';
  const busy = phase === 'reading' || cameraOn;

  return (
    <section aria-labelledby="aadhaar-scanner-heading" className={cn('space-y-3 rounded-xl border border-line bg-surface p-4', className)}>
      <div>
        <h2 id="aadhaar-scanner-heading" className="font-serif text-lg text-ink">{t('scanner.heading')}</h2>
        <p className="mt-1 text-sm text-muted">{t('scanner.intro')}</p>
      </div>

      <div className={cn('relative overflow-hidden rounded-lg bg-black', !cameraOn && 'hidden')}>
        <video ref={video} className="aspect-video w-full object-cover" playsInline muted aria-label={t('scanner.cameraPreview')} />
        <div aria-hidden="true" className="pointer-events-none absolute inset-[12%] rounded-lg border-2 border-white/80" />
      </div>

      <div role="status" aria-live="polite" className="space-y-2 text-sm">
        {phase === 'starting' && <p className="text-muted">{t('scanner.cameraStarting')}</p>}
        {phase === 'scanning' && <p className="text-muted">{hint ?? t('scanner.cameraLooking')}</p>}
        {phase === 'reading' && <p className="text-muted">{t('scanner.reading')}</p>}
      </div>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {phase === 'done' && result && (
        <div ref={statusRef} tabIndex={-1} className="space-y-2 focus-visible:outline-2 focus-visible:outline-accent">
          <ResultNotice result={result} />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {cameraOn ? (
          <Button variant="secondary" onClick={cancelCamera}>
            <X aria-hidden="true" className="size-4" />
            {t('scanner.stopCamera')}
          </Button>
        ) : phase === 'done' ? (
          <Button variant="secondary" onClick={reset}>
            <RotateCcw aria-hidden="true" className="size-4" />
            {t('scanner.scanAgain')}
          </Button>
        ) : (
          <>
            <Button onClick={startCamera} disabled={busy}>
              <Camera aria-hidden="true" className="size-4" />
              {t('scanner.startCamera')}
            </Button>
            <label
              className={buttonClass('secondary', 'md', cn('cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent', busy && 'pointer-events-none opacity-50'))}
            >
              <Upload aria-hidden="true" className="size-4" />
              {t('scanner.upload')}
              <input
                type="file"
                className="sr-only"
                accept={AADHAAR_UPLOAD_ACCEPT}
                disabled={busy}
                aria-describedby="aadhaar-upload-hint"
                onChange={(e) => void onFile(e.currentTarget)}
              />
            </label>
          </>
        )}
      </div>
      {phase !== 'done' && !cameraOn && <p id="aadhaar-upload-hint" className="text-xs text-muted">{t('scanner.uploadHint')}</p>}
    </section>
  );
}

function ResultNotice({ result }: { result: AadhaarScanResult }) {
  const t = useTranslations('aadhaar');
  if (!result.ok) return <Alert tone={result.reason === 'OLD_XML_QR' ? 'warn' : 'danger'}>{t(`failure.${result.reason}`)}</Alert>;
  return (
    <>
      {result.status === 'VERIFIED' ? (
        <Alert tone="ok">{t('scanner.verified')}</Alert>
      ) : (
        <Alert tone="warn">
          <span className="font-medium">{t('scanner.unverified')}</span> {t(`unverifiedReason.${result.unverifiedReason ?? 'BAD_SIGNATURE'}`)}
        </Alert>
      )}
      <p className="text-sm text-ink">{t('scanner.readDetails', { name: result.data.name })}</p>
    </>
  );
}

export type { AadhaarScanResult, AadhaarScanSource };
