'use client';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { closeMessage, terminalUrl } from '@/lib/admin';

/** One interactive shell. Keystrokes go to the server as binary frames; size changes as a small JSON control message. */
export function TerminalView({ ticket, onEnd }: { ticket: string; onEnd(message: string): void }) {
  const host = useRef<HTMLDivElement>(null); const [state, setState] = useState<'connecting' | 'open' | 'closed'>('connecting');
  useEffect(() => {
    let disposed = false; let cleanup = () => undefined as void;
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !host.current) return;
      const term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', theme: { background: '#0b0d10' }, scrollback: 5000 });
      const fit = new FitAddon(); term.loadAddon(fit); term.open(host.current); fit.fit();
      const ws = new WebSocket(terminalUrl(window.location, ticket, term.cols, term.rows)); ws.binaryType = 'arraybuffer';
      const enc = new TextEncoder();
      ws.onopen = () => { setState('open'); term.focus(); };
      ws.onmessage = (e) => term.write(new Uint8Array(e.data as ArrayBuffer));
      ws.onclose = (e) => { setState('closed'); term.write(`\r\n\x1b[2m[${closeMessage(e.code, e.reason)}]\x1b[0m\r\n`); onEnd(closeMessage(e.code, e.reason)); };
      ws.onerror = () => undefined;
      const data = term.onData((d) => { if (ws.readyState === WebSocket.OPEN) ws.send(enc.encode(d)); });
      const resize = term.onResize(({ cols, rows }) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows })); });
      const onWin = () => fit.fit(); window.addEventListener('resize', onWin);
      cleanup = () => { window.removeEventListener('resize', onWin); data.dispose(); resize.dispose(); ws.onclose = null; ws.close(); term.dispose(); };
    })();
    return () => { disposed = true; cleanup(); };
  // the ticket is single-use: a new one means a new session
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket]);
  return <div className="space-y-1"><div ref={host} className="h-[28rem] overflow-hidden rounded-md border border-line bg-[#0b0d10] p-2" aria-label="Terminal" />
    <div className="text-xs text-mute" aria-live="polite">{state === 'connecting' ? 'Connecting…' : state === 'open' ? 'Connected. Typing is sent to the container; nothing you type is recorded, but the session is.' : 'Disconnected.'}</div></div>;
}
