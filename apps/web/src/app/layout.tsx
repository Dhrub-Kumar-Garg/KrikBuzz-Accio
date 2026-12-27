import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Mono, Inter } from 'next/font/google';
import Script from 'next/script';
import type { ReactNode } from 'react';
import { ServiceWorkerManager } from '@/components/pwa/ServiceWorkerManager';
import { AuthProvider } from '@/providers/AuthProvider';
import './globals.css';

const THEME_INIT_SCRIPT =
  "(function(){try{var t=localStorage.getItem('krikbuzz.theme');if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.dataset.theme=t;}catch(e){}})();";

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-ibm-plex-mono',
  display: 'swap',
});

export const viewport: Viewport = {
  themeColor: '#171A18',
};

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'Match scores, ball-by-ball updates, predictions, fan chat, and grounded match Q&A.',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Krikbuzz',
  },
  icons: {
    icon: ['/icons/icon-192.png', '/icons/icon-512.png'],
    apple: '/icons/apple-touch-icon.png',
  },
};

interface RootLayoutProps {
  children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${ibmPlexMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <Script id="krikbuzz-theme-init" strategy="beforeInteractive">
          {THEME_INIT_SCRIPT}
        </Script>
        <AuthProvider>{children}</AuthProvider>
        <ServiceWorkerManager />
      </body>
    </html>
  );
}
