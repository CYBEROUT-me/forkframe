/** File names as the server treats them (forkframe/ops/files.py clean and unique, PurePosixPath suffix and stem). */

/** ".jpg" from "photo.jpg"; empty for "photo", ".profile" and "photo.". */
export function suffix(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i) : '';
}

/** "photo" from "photo.jpg". */
export function stemOf(name: string) {
  const ext = suffix(name);
  return ext ? name.slice(0, -ext.length) : name;
}

/** Lower-case extension without the dot. */
export const extension = (name: string) => suffix(name).slice(1).toLowerCase();

export class NameError extends Error {}

/** A name that is safe in a ZIP and on every system. Throws when it is longer than 220 bytes. */
export function clean(name: string) {
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
  if (new TextEncoder().encode(name).length > 220) throw new NameError('Shorten the file names or rename pattern.');
  return name || 'file';
}

/** Clean names with "photo (2).jpg" for repeats, ignoring case. */
export function unique<T>(items: [string, T][]): [string, T][] {
  const seen = new Set<string>();
  return items.map(([name, data]) => {
    name = clean(name);
    const stem = stemOf(name), ext = suffix(name);
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = clean(`${stem} (${n})${ext}`);
    seen.add(name.toLowerCase());
    return [name, data];
  });
}
