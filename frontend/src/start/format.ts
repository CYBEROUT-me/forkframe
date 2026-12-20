/** The file format named by a file name: "photo.JPG" and "photo.jpeg" are both "jpeg". */
const aliases: Record<string, string> = { jpg: 'jpeg', jpe: 'jpeg', tif: 'tiff', heif: 'heic', oga: 'ogg', mpg: 'mpeg', m4v: 'mp4' };

export function formatOf(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return aliases[ext] ?? ext;
}

export const formatLabel = (name: string) => formatOf(name).toUpperCase() || 'FILE';

export const kb = (n: number) => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');

export function duration(seconds: number): string {
  if (!isFinite(seconds)) return '';
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
}
