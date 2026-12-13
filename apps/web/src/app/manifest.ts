import type { MetadataRoute } from 'next';

/** Web app manifest (M1-14, UX-10). Icons come from scripts/generate-brand-assets.mjs. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'StyleMe — AI Hairstyle Try-On',
    short_name: 'StyleMe',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ec4899',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
