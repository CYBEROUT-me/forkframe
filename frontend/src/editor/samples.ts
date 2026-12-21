/** Sample files for templates the sample image does not fit: video, audio, scans, office files, PDFs, tables and ZIPs. */
import clip from './samples/Clip.mp4?url';
import tone from './samples/Tone.mp3?url';
import scan from './samples/Scan.png?url';
import letter from './samples/Letter.docx?url';
import pages from './samples/Pages.pdf?url';
import table from './samples/Table.csv?url';
import zip from './samples/Files.zip?url';

const files = {
  'Clip.mp4': [clip, 'video/mp4'], 'Tone.mp3': [tone, 'audio/mpeg'], 'Scan.png': [scan, 'image/png'],
  'Letter.docx': [letter, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  'Pages.pdf': [pages, 'application/pdf'], 'Table.csv': [table, 'text/csv'], 'Files.zip': [zip, 'application/zip'],
} as const;

/** The sample of each template that does not take the sample image. */
export const SAMPLES: Record<string, keyof typeof files> = {
  video: 'Clip.mp4', convert: 'Clip.mp4', trim: 'Clip.mp4', audio: 'Tone.mp3',
  scans: 'Scan.png', redact: 'Scan.png', office: 'Letter.docx', text: 'Letter.docx',
  merge: 'Pages.pdf', split: 'Pages.pdf', pages: 'Pages.pdf', table: 'Table.csv', extract: 'Files.zip',
};

/** The sample file of a template, or null when the sample image suits it. */
export async function sampleFor(starter: string): Promise<File | null> {
  const name = SAMPLES[starter];
  if (!name) return null;
  const [url, type] = files[name];
  const res = await fetch(url);
  if (!res.ok) throw Error('Could not load the sample (' + res.status + ')');
  return new File([await res.blob()], name, { type });
}
