import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { Tap, decryptStream } from './crypto';
import { readAll } from './stores';
import type { ManifestItem } from './types';

/**
 * Reading a backup without the panel: the manifest travels with the data, so a folder copied from a backup target and the panel's
 * master key are all that is needed to get the panel database back on a new machine.
 */
export async function readManifest(dir: string, masterKey: string): Promise<{ prefix: string; createdAt: string; items: ManifestItem[] }> {
  const f = path.join(dir, 'manifest.enc');
  if (!fs.existsSync(f)) throw new Error(`No manifest.enc in ${dir}. Point this at one backup's folder (the one that holds manifest.enc).`);
  try { return JSON.parse((await readAll(fs.createReadStream(f).pipe(decryptStream(masterKey)))).toString()); }
  catch (e) { throw new Error(`Could not read the manifest: ${(e as Error).message}`); }
}

/** Checks the panel dump against the manifest (size and SHA-256) before it is used, then returns it as a stream. */
export async function openPanelDump(dir: string, masterKey: string): Promise<{ stream: Readable; size: number; createdAt: string }> {
  const m = await readManifest(dir, masterKey); const item = m.items.find((i) => i.kind === 'panel' && i.ok);
  if (!item) throw new Error('This backup does not contain the panel database.');
  const file = path.join(dir, path.basename(item.key));
  const tap = new Tap(); await pipeline(fs.createReadStream(file), decryptStream(masterKey), tap, new Writable({ write(_c, _e, cb) { cb(); } }));
  if (tap.bytes !== item.size || tap.sha256 !== item.sha256) throw new Error('The panel dump does not match the manifest: the backup is damaged.');
  return { stream: fs.createReadStream(file).pipe(decryptStream(masterKey)), size: item.size, createdAt: m.createdAt };
}
