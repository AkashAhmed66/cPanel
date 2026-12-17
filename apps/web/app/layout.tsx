import './globals.css';
import type { ReactNode } from 'react';
import { Providers } from '@/components/providers';

export const metadata = { title: 'Panel' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: "try{if(localStorage.getItem('theme')==='light')document.documentElement.classList.remove('dark')}catch(e){}" }} /></head>
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
