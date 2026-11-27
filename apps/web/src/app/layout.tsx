import type { Metadata, Viewport } from 'next';
import { Inter, Source_Serif_4 } from 'next/font/google';
import { cookies } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Source_Serif_4({ subsets: ['latin'], variable: '--font-serif-display', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'MMGC-360', template: '%s · MMGC-360' },
  description: 'Gold finance ERP for Max O Max Gold Consulting',
  icons: { icon: '/brand/mmgc-mark-64.png', apple: '/brand/mmgc-mark-192.png' },
};

export const viewport: Viewport = { themeColor: '#1E3A5F', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get('theme')?.value === 'dark' ? 'dark' : 'light';
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${inter.variable} ${serif.variable} ${theme}`} suppressHydrationWarning>
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
