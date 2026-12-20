/**
 * The set of files on the home page: collecting them from drops, folders and the clipboard,
 * keeping one copy of each, putting them in order, and turning a result back into files.
 */
import { formatOf } from './format';
import { readZipBlob, readZipDirectory } from './zipread';

export const MAX_FILES = 500;
export const MAX_BYTES = 512 * 1024 ** 2;

/** Files the system makes on its own, which nobody means to process. */
const junk = /^(\.ds_store|thumbs\.db|desktop\.ini|\._.*)$/i;
export const wanted = (f: File) => !junk.test(f.name) && !f.name.startsWith('.');

/** The same file chosen twice: same name, size and date. */
const identity = (f: File) => f.name + '\u0000' + f.size + '\u0000' + f.lastModified;

/** `next` after `current`, without files that are already there. */
export function merge(current: File[], next: File[]): File[] {
  const seen = new Set(current.map(identity));
  const out = [...current];
  for (const f of next) {
    const id = identity(f);
    if (!seen.has(id)) { seen.add(id); out.push(f); }
  }
  return out;
}

/** Whether a set of files fits the server's limits; the message says what is wrong. */
export function tooMuch(list: File[]): string {
  if (list.length > MAX_FILES) return `Choose up to ${MAX_FILES} files; this is ${list.length}.`;
  if (list.reduce((n, f) => n + f.size, 0) > MAX_BYTES) return 'Choose up to 512 MiB in total.';
  return '';
}

export type Order = 'name' | 'name-desc' | 'size' | 'size-desc' | 'type' | 'date';
export const orders: [Order, string][] = [
  ['name', 'Name A → Z'], ['name-desc', 'Name Z → A'], ['size', 'Smallest first'], ['size-desc', 'Largest first'],
  ['type', 'Type'], ['date', 'Oldest first'],
];

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Files sorted as people expect: "page 2" before "page 10". */
export function sortFiles(list: File[], order: Order): File[] {
  const key: Record<Order, (a: File, b: File) => number> = {
    name: (a, b) => byName.compare(a.name, b.name),
    'name-desc': (a, b) => byName.compare(b.name, a.name),
    size: (a, b) => a.size - b.size,
    'size-desc': (a, b) => b.size - a.size,
    type: (a, b) => byName.compare(formatOf(a.name), formatOf(b.name)) || byName.compare(a.name, b.name),
    date: (a, b) => a.lastModified - b.lastModified,
  };
  return [...list].sort(key[order]);
}

/** Move the file at `from` to `to`. */
export function move<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

// ---------- Reading drops: files and whole folders ----------

type Entry = FileSystemEntry;

function readEntries(dir: FileSystemDirectoryEntry): Promise<Entry[]> {
  const reader = dir.createReader();
  const all: Entry[] = [];
  // readEntries returns the folder in pieces of about a hundred; an empty piece ends it.
  return new Promise((resolve, reject) => {
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) return resolve(all);
      all.push(...batch);
      next();
    }, reject);
    next();
  });
}

async function walk(entry: Entry, out: File[], limit: number): Promise<void> {
  if (out.length > limit) return;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    if (wanted(file)) out.push(file);
    return;
  }
  if (entry.isDirectory && !entry.name.startsWith('.')) {
    for (const child of await readEntries(entry as FileSystemDirectoryEntry)) await walk(child, out, limit);
  }
}

/** Every file in a drop, folders included (their files, recursively). Order follows the drop. */
export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const entries = [...data.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.length || entries.some((e) => e === null)) return [...data.files].filter(wanted);
  const out: File[] = [];
  try {
    for (const e of entries) await walk(e!, out, MAX_FILES);
  } catch {
    return [...data.files].filter(wanted);
  }
  return out;
}

/** Whether a drag carries files, as opposed to text or a card being dragged. */
export const carriesFiles = (data: DataTransfer | null) => !!data && [...data.types].includes('Files');

/** Pasted files: screenshots arrive as "image.png", so they get a readable, unique name. */
export function filesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  return [...data.files].filter(wanted).map((f, i) => (/^image\.(png|jpe?g|gif|webp)$/i.test(f.name)
    ? new File([f], `pasted-${stamp}${i ? '-' + (i + 1) : ''}.${f.name.split('.').pop()}`, { type: f.type, lastModified: f.lastModified })
    : f));
}

// ---------- Results back into files ----------

const mimes: Record<string, string> = {
  png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', csv: 'text/csv',
  json: 'application/json', txt: 'text/plain', md: 'text/markdown', zip: 'application/zip',
};
export const mimeOf = (name: string) => mimes[formatOf(name)] ?? 'application/octet-stream';

/** A result as a file of its own name and type. */
export const asFile = (blob: Blob, name: string) => new File([blob], name, { type: blob.type || mimeOf(name), lastModified: Date.now() });

/** The files inside a result: the entries of Forkframe's ZIP, or the one file it is. */
export async function resultFiles(blob: Blob, name: string, isArchive: boolean): Promise<File[]> {
  if (!isArchive) return [asFile(blob, name)];
  const entries = (await readZipDirectory(blob)).filter((e) => !e.directory && !e.encrypted);
  const out: File[] = [];
  for (const e of entries.slice(0, MAX_FILES)) {
    const data = await readZipBlob(blob, e);
    if (data) out.push(asFile(data, e.name.split('/').pop() || e.name));
  }
  return out;
}
