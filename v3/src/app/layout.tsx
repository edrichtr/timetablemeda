import type { Metadata, Viewport } from 'next';
import { Be_Vietnam_Pro } from 'next/font/google';
import { Toaster } from 'sonner';
import { PwaRegister } from '@/components/pwa-register';
import { assetPath } from '@/lib/constants';
import './globals.css';

// Pre-hydration inline script to prevent dark-mode FOUC before React mounts
const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('meda_v3_theme');var d=s?s==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.classList.toggle('dark',!!d);}catch(e){}})();`;

const beVietnam = Be_Vietnam_Pro({
  subsets: ['vietnamese', 'latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-be-vietnam',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Mê Đá · Lịch làm việc & Checklist v3',
  description: 'Đăng ký ca làm việc, checklist đầu/cuối ca 30 phút và điều phối nhân sự Mê Đá – Văn Khê.',
  manifest: assetPath('/manifest.webmanifest'),
  icons: {
    icon: [
      { url: assetPath('/icon-192.png'), sizes: '192x192', type: 'image/png' },
      { url: assetPath('/icon.svg'), type: 'image/svg+xml' },
    ],
    shortcut: assetPath('/favicon.ico'),
    apple: assetPath('/apple-touch-icon.png'),
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Mê Đá v3',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#2f5d50',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi" className={beVietnam.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-background text-foreground">
        {children}
        <Toaster richColors position="top-center" closeButton />
        <PwaRegister />
      </body>
    </html>
  );
}
