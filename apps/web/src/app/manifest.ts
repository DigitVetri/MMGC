import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'MMGC-360',
    short_name: 'MMGC-360',
    description: 'Gold finance ERP for Max O Max Gold Consulting',
    start_url: '/',
    display: 'standalone',
    background_color: '#F7F5F0',
    theme_color: '#1E3A5F',
    icons: [
      { src: '/brand/mmgc-mark-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/mmgc-mark-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
