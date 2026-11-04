import './globals.css';

const SITE_URL = 'https://monmouthsaferoutes.vercel.app';

export const metadata = {
  metadataBase: new URL(SITE_URL),
  title: 'Safer Routes',
  description: 'Google Maps driving routes with a safety check: which route is safer right now, and why.',
  openGraph: {
    title: 'Safer Routes · Monmouth County, NJ',
    description: 'Which of Google’s driving routes is safer right now, and why. Every street in Monmouth County, New Jersey.',
    url: SITE_URL, siteName: 'Safer Routes', type: 'website',
  },
};

export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
