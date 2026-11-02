import './globals.css';

export const metadata = {
  title: 'Safer Routes',
  description: 'Compare Google Maps route options by crash risk, for the current light, weather and time.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
