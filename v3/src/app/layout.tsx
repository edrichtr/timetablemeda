import type { Metadata, Viewport } from 'next';
import { Be_Vietnam_Pro } from 'next/font/google';
import { Toaster } from 'sonner';
import { assetPath } from '@/lib/constants';
import './globals.css';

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
    icon: assetPath('/icon.svg'),
    apple: assetPath('/icon.svg'),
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
      <body className="min-h-screen bg-background text-foreground">
        {children}
        <Toaster richColors position="top-center" closeButton />
      </body>
    </html>
  );
}
