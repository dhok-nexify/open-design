'use client';

import dynamic from 'next/dynamic';

// Client-only: the share page reads the key from the URL and talks to the
// daemon, so there is nothing useful to render on the server — and rendering
// nothing is exactly what keeps the app chrome from flashing first.
const PublicSharePage = dynamic(
  () => import('../../src/nextore/PublicSharePage').then((m) => m.PublicSharePage),
  { ssr: false },
);

export function ShareApp() {
  return <PublicSharePage />;
}