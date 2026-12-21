import type { ReactNode } from 'react';
import { DocsNav } from '@/components/docs-nav';

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-7xl gap-8">
      <aside className="sticky top-4 hidden max-h-[calc(100vh-6rem)] w-64 shrink-0 self-start overflow-y-auto pr-2 lg:block"><DocsNav /></aside>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
