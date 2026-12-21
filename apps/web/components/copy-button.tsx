'use client';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" aria-label="Copy to clipboard" className="absolute right-2 top-2 rounded border border-line bg-panel/80 p-1 text-mute opacity-0 hover:text-fg focus:opacity-100 group-hover:opacity-100" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? <Check size={14} /> : <Copy size={14} />}</button>;
}
