// Untyped entry points loaded in-process (qr-upload.ts, aadhaar-photo.ts).
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs';
declare module '@cornerstonejs/codec-openjpeg/decode' {
  const factory: (opts: object) => Promise<unknown>;
  export default factory;
}
