'use client';
import { GlobalErrorBody } from '@/components/error-screen';
import './globals.css';

/** Last-resort boundary: replaces the root layout when it fails, so it renders its own <html> and <body>. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">
        <GlobalErrorBody error={error} reset={reset} />
      </body>
    </html>
  );
}
