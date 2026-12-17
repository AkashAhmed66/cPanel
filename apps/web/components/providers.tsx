'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { Toaster } from './ui';

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 4000, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 } } }));
  return <QueryClientProvider client={qc}>{children}<Toaster /></QueryClientProvider>;
}
