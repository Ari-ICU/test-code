import type { Metadata } from 'next';
import './globals.css';
import { StudioAuthGate } from '../components/StudioAuthGate';

export const metadata: Metadata = {
  title: 'Gemini Browser Router & Movie Translator Studio',
  description:
    'Auto-Chat Movie & Subtitle Translator powered by your Google Gemini Web Account (Next.js + NestJS)'
};

export default function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Noto+Sans+Khmer:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#090b10] text-zinc-100" suppressHydrationWarning>
        <StudioAuthGate />
        {children}
      </body>
    </html>
  );
}

