'use client';
// Owner: T1. Reads a QR code from live camera frames: the browser's BarcodeDetector where it exists (Chrome on
// Android/macOS/ChromeOS, Safari 17+), otherwise zxing-wasm (ZXing-C++), whose .wasm is served from our own origin.
import { ZXING_WASM_URL } from './scan-types';

export interface QrFrameReader {
  kind: 'native' | 'zxing';
  /** All QR texts visible in the current video frame (may be empty). */
  read(video: HTMLVideoElement): Promise<string[]>;
}

interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> }
interface BarcodeDetectorCtor {
  new (opts: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

/** An Aadhaar Secure QR is one long number. */
export const isSecureQrText = (t: string) => /^\d{100,}$/.test(t.trim());
/** The old (pre-2018) Aadhaar QR: XML with the FULL Aadhaar number — never sent anywhere. */
export const isOldAadhaarXml = (t: string) => t.includes('PrintLetterBarcodeData');

async function nativeReader(): Promise<QrFrameReader | null> {
  const Ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const formats = (await Ctor.getSupportedFormats?.()) ?? ['qr_code'];
    if (!formats.includes('qr_code')) return null;
    const detector = new Ctor({ formats: ['qr_code'] });
    return { kind: 'native', read: async (video) => (await detector.detect(video)).map((b) => b.rawValue) };
  } catch {
    return null;
  }
}

/** Longest side of the frame handed to zxing: dense Aadhaar QRs need detail, but larger frames are slow. */
const ZXING_MAX_SIDE = 1_600;

async function zxingReader(): Promise<QrFrameReader> {
  const zx = await import('zxing-wasm/reader');
  zx.prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? ZXING_WASM_URL : prefix + path) },
  });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('canvas unavailable');
  return {
    kind: 'zxing',
    read: async (video) => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return [];
      const scale = Math.min(1, ZXING_MAX_SIDE / Math.max(w, h));
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = await zx.readBarcodes(frame, { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 2 });
      return found.filter((r) => r.isValid && r.text).map((r) => r.text);
    },
  };
}

export async function createQrFrameReader(): Promise<QrFrameReader> {
  return (await nativeReader()) ?? zxingReader();
}
