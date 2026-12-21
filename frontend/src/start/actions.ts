/**
 * Quick actions on the home page. Each one is a small workflow graph run by the
 * same server engine as the editor, so "Open in editor" continues from it.
 */
import { documentIcon, faceStyles, icons, languages, mediaOf } from '../graph/catalog';
import { SITE } from '../shared/site';
import { chain } from '../graph/model';
import type { Graph, GraphNode, Media, NodeType } from '../graph/types';
import { formatOf } from './format';
import type { Facts } from './inspect';

/** Purposes the actions are grouped by on the page, in display order. */
export const groupNames = ['Convert', 'Edit', 'Extract', 'Privacy', 'PDF', 'Organize'] as const;
export type ActionGroup = (typeof groupNames)[number];

/** What the rules know about one dropped file. */
export interface FileInfo {
  name: string;
  media: Media;
  /** Facts read in the browser; they arrive after the drop, so they may be missing. */
  facts?: Pick<Facts, 'pages' | 'metadata'>;
}

export interface Field {
  key: string;
  label: string;
  kind: 'select' | 'number' | 'text' | 'range';
  options?: [string, string][];
  min?: number;
  max?: number;
  step?: number;
  initial: string | number;
}

export type Values = Record<string, string | number>;

export interface Action {
  id: string;
  title: string;
  /** One line shown on the action's card. */
  hint: string;
  group: ActionGroup;
  /** SVG path for the 24 px icon. */
  icon: string;
  /** File types it works on; 'any' for every file. */
  media: (Media | 'any')[];
  /** Needs at least this many files. */
  min?: number;
  /** Narrows media to the files this action can change, by name. */
  fits?: (name: string) => boolean;
  fields: Field[];
  graph: (v: Values, types: Media[]) => Graph;
}

const imageFormats: [string, string][] = ([['webp', 'WebP'], ['jpeg', 'JPEG'], ['png', 'PNG'], ['avif', 'AVIF'], ['gif', 'GIF']] as [string, string][])
  // The site's browsers cannot write AVIF yet.
  .filter(([v]) => !SITE || v !== 'avif');
const fmt = (initial = 'webp'): Field => ({ key: 'fmt', label: 'Format', kind: 'select', options: imageFormats, initial });
const quality: Field = { key: 'q', label: 'Quality %', kind: 'range', min: 1, max: 100, initial: 85 };
const seconds = (key: string, label: string, initial = 0): Field => ({ key, label, kind: 'number', min: 0, max: 86400, step: 0.1, initial });
const media = (type: 'video' | 'audio', v: Values, extra: Partial<GraphNode> = {}): [NodeType, Partial<GraphNode>] =>
  [type, { fmt: String(v.fmt), start: +(v.start ?? 0), end: +(v.end ?? 0), width: +(v.width ?? 0), ...extra }];
const out = (v: Values): [NodeType, Partial<GraphNode>] => ['out', { fmt: String(v.fmt), q: +(v.q ?? 85) }];

const rawActions: Omit<Action, 'group' | 'icon'>[] = [
  {
    id: 'convert-image', title: 'Convert images', hint: 'Change the format of every image.', media: ['image'],
    fields: [fmt(), quality], graph: (v) => chain('Convert images', [out(v)]),
  },
  {
    id: 'resize', title: 'Resize', hint: 'Fit inside a box or crop to fill it.', media: ['image'],
    fields: [
      { key: 'w', label: 'Width px', kind: 'number', min: 1, max: 4096, initial: 1600 },
      { key: 'h', label: 'Height px', kind: 'number', min: 1, max: 4096, initial: 1600 },
      { key: 'fit', label: 'Framing', kind: 'select', options: [['contain', 'Fit inside'], ['cover', 'Fill · crop']], initial: 'contain' },
      fmt(), quality,
    ],
    graph: (v) => chain('Resize', [['size', { w: +v.w, h: +v.h, fit: v.fit as 'contain' }], out(v)]),
  },
  {
    id: 'compress', title: 'Compress', hint: 'Smaller WebP files for the web.', media: ['image'],
    fields: [{ ...quality, initial: 75 }], graph: (v) => chain('Compress', [['out', { fmt: 'webp', q: +v.q }]]),
  },
  {
    id: 'watermark', title: 'Add a watermark', hint: 'Text in a corner or tiled. Keeps the format.', media: ['image'],
    fields: [
      { key: 'text', label: 'Text', kind: 'text', initial: '© My brand' },
      { key: 'pos', label: 'Position', kind: 'select', options: [['br', 'Bottom right'], ['bl', 'Bottom left'], ['center', 'Center'], ['tile', 'Tiled']], initial: 'br' },
    ],
    graph: (v) => chain('Watermark', [['watermark', { text: String(v.text).trim() || '©', pos: v.pos as 'br' }], 'archive']),
  },
  {
    id: 'grayscale', title: 'Black and white', hint: 'Keeps the format.', media: ['image'], fields: [],
    graph: () => chain('Black and white', ['mono', 'archive']),
  },
  {
    id: 'rotate', title: 'Rotate 90°', hint: 'Clockwise. Keeps the format.', media: ['image'], fields: [],
    graph: () => chain('Rotate', ['turn', 'archive']),
  },
  {
    id: 'to-pdf', title: 'Images to one PDF', hint: 'One page per image, in the order shown. Drag files to reorder.', media: ['image'], fields: [],
    graph: () => chain('Images to PDF', ['topdf', 'merge', 'archive']),
  },
  {
    id: 'convert-video', title: 'Convert video', hint: 'MP4 plays everywhere. Width 0 keeps the size.', media: ['video'],
    fields: [
      { key: 'fmt', label: 'Format', kind: 'select', options: [['mp4', 'MP4'], ['webm', 'WebM']], initial: 'mp4' },
      { key: 'width', label: 'Width px · 0 original', kind: 'number', min: 0, max: 3840, step: 2, initial: 0 },
    ],
    graph: (v) => chain('Convert video', [media('video', v)]),
  },
  {
    id: 'trim', title: 'Trim', hint: 'Keep the part between start and end; end 0 keeps the rest. Video becomes MP4, audio MP3.', media: ['video', 'audio'],
    fields: [seconds('start', 'Start s'), seconds('end', 'End s', 10)],
    graph: (v, types) => chain('Trim', [types.includes('video') ? media('video', { ...v, fmt: 'mp4' }) : media('audio', { ...v, fmt: 'mp3' })]),
  },
  {
    id: 'gif', title: 'Make a GIF', hint: 'An animated GIF of a part of the video, without sound.', media: ['video'],
    fields: [
      seconds('start', 'Start s'), seconds('end', 'End s · 0 to the end', 5),
      { key: 'width', label: 'Width', kind: 'select', options: [['320', 'Small · 320 px'], ['480', 'Medium · 480 px'], ['640', 'Large · 640 px']], initial: '480' },
    ],
    graph: (v) => chain('Video to GIF', [media('video', { ...v, fmt: 'gif', width: +v.width })]),
  },
  {
    id: 'extract-audio', title: 'Extract audio', hint: 'The soundtrack as an audio file.', media: ['video', 'audio'],
    fields: [{ key: 'fmt', label: 'Format', kind: 'select', options: [['mp3', 'MP3'], ['m4a', 'M4A'], ['wav', 'WAV']], initial: 'mp3' }],
    graph: (v) => chain('Extract audio', [media('audio', v)]),
  },
  {
    id: 'normalize', title: 'Even out loudness', hint: 'Normalize to −16 LUFS, MP3.', media: ['video', 'audio'], fields: [],
    graph: () => chain('Normalize', [media('audio', { fmt: 'mp3' }, { normalize: true })]),
  },
  {
    id: 'cover', title: 'Grab a frame', hint: 'A still image at a moment of the video.', media: ['video'],
    fields: [seconds('start', 'Time s', 1), fmt('jpeg')],
    graph: (v) => chain('Grab a frame', [['frame', { start: +v.start }], out({ ...v, q: 90 })]),
  },
  {
    id: 'pdf-images', title: 'PDF to images', hint: 'One image per page. Leave pages blank for all, or write 1, 3-5.', media: ['pdf'],
    fields: [
      { key: 'fmt', label: 'Format', kind: 'select', options: [['jpeg', 'JPEG'], ['png', 'PNG'], ['webp', 'WebP']], initial: 'jpeg' },
      { key: 'dpi', label: 'Resolution', kind: 'select', options: [['72', 'Screen · 72 DPI'], ['150', 'Document · 150 DPI'], ['300', 'Print · 300 DPI']], initial: '150' },
      { key: 'pages', label: 'Pages', kind: 'text', initial: '' },
    ],
    graph: (v) => chain('PDF to images', [['pdfimg', { dpi: +v.dpi, pages: String(v.pages).trim() }], out({ fmt: v.fmt, q: 90 })]),
  },
  {
    id: 'extract-text', title: 'Extract text', hint: 'Plain text from PDF or Word files. Scanned pages have no text.', media: ['pdf', 'doc'], fields: [],
    graph: () => chain('Extract text', ['text', 'archive']),
  },
  {
    id: 'convert-table', title: 'Convert table', hint: 'CSV, Excel and JSON rows. Excel files use their first sheet.', media: ['table'],
    fields: [{ key: 'fmt', label: 'Save as', kind: 'select', options: [['xlsx', 'Excel · XLSX'], ['csv', 'CSV · UTF-8'], ['json', 'JSON']], initial: 'xlsx' }],
    graph: (v) => chain('Convert table', [['table', { fmt: String(v.fmt) }], 'archive']),
  },
  {
    id: 'privacy', title: 'Remove metadata', hint: 'Removes GPS location, camera, author and editing details. Photos keep their pixels.',
    media: ['image', 'pdf', 'doc', 'table'], fields: [],
    fits: (name) => mediaOf(name) === 'image' || /\.(pdf|docx|xlsx)$/i.test(name),
    graph: () => chain('Remove metadata', ['strip', 'archive']),
  },
  {
    id: 'ocr', title: 'Make searchable', hint: 'Reads the text of scans and photos. Each image becomes a PDF.', media: ['image', 'pdf'],
    fields: [{ key: 'lang', label: 'Language', kind: 'select', options: languages, initial: 'eng' }],
    graph: (v) => chain('Searchable scans', [['ocr', { lang: String(v.lang) }], 'archive']),
  },
  {
    id: 'redact', title: 'Redact personal data', hint: 'Emails, phone, card and IBAN numbers, and the words you add.', media: ['pdf', 'image'],
    fields: [
      { key: 'words', label: 'Also hide', kind: 'text', initial: '' },
      { key: 'lang', label: 'Language of scans', kind: 'select', options: languages, initial: 'eng' },
    ],
    graph: (v) => chain('Redact', [['redact', { emails: true, phones: true, cards: true, words: String(v.words).trim(), lang: String(v.lang) }], 'archive']),
  },
  {
    id: 'faces', title: 'Hide faces', hint: 'Faces turned to the camera or in profile.', media: ['image'],
    fields: [{ key: 'style', label: 'Hide with', kind: 'select', options: faceStyles, initial: 'blur' }],
    graph: (v) => chain('Hide faces', [['faces', { style: v.style as 'blur' }], 'archive']),
  },
  {
    id: 'office', title: 'Convert to PDF', hint: 'Word, Excel, PowerPoint and OpenDocument files.', media: ['office', 'doc', 'table'],
    fits: (name) => !/\.json$/i.test(name),
    fields: [{ key: 'pdfa', label: 'Kind', kind: 'select', options: [['no', 'PDF'], ['yes', 'PDF/A for archives']], initial: 'no' }],
    graph: (v) => chain('Office to PDF', [['docpdf', { pdfa: v.pdfa === 'yes' }], 'archive']),
  },
  {
    id: 'pdfa', title: 'PDF/A for archives', hint: 'Long-term archive format, with fonts embedded.', media: ['pdf'], fields: [],
    graph: () => chain('PDF/A', ['pdfa', 'archive']),
  },
  {
    id: 'merge', title: 'Merge PDFs', hint: 'In the order shown. Drag files to reorder.', media: ['pdf'], min: 2, fields: [],
    graph: () => chain('Merge PDFs', ['merge', 'archive']),
  },
  {
    id: 'pages', title: 'Pick, reorder or rotate pages', hint: 'Write 3,1,2 to reorder, 2-4 to keep a range, 5-1 to reverse. Blank keeps all.', media: ['pdf'],
    fields: [
      { key: 'keep', label: 'Pages · blank for all', kind: 'text', initial: '' },
      { key: 'rotate', label: 'Turn pages', kind: 'select', options: [['0', 'Keep as they are'], ['90', '90° clockwise'], ['180', 'Upside down · 180°'], ['270', '90° counter-clockwise']], initial: '0' },
    ],
    graph: (v) => chain('PDF pages', [['pages', { keep: String(v.keep).trim(), rotate: +v.rotate as 0 }], 'archive']),
  },
  {
    id: 'split', title: 'Split pages', hint: 'One PDF per page.', media: ['pdf'], fields: [],
    graph: () => chain('Split pages', ['split', 'archive']),
  },
  {
    id: 'shrink', title: 'Compress PDF', hint: 'Recompress page content. Savings vary.', media: ['pdf'], fields: [],
    graph: () => chain('Compress PDF', ['shrink', 'archive']),
  },
  {
    id: 'extract', title: 'Extract ZIP', hint: 'All files in one flat folder.', media: ['zip'], fields: [],
    graph: () => chain('Extract ZIP', ['unpack', 'archive']),
  },
  {
    id: 'rename', title: 'Number and rename', hint: '{n} is 001, 002… in the order shown; {name} the old name.', media: ['any'], min: 2,
    fields: [{ key: 'pattern', label: 'Pattern', kind: 'text', initial: '{n}-{name}' }],
    graph: (v) => chain('Rename', [['rename', { pattern: String(v.pattern).trim() || '{n}' }], 'archive']),
  },
  {
    id: 'zip', title: 'Put in a ZIP', hint: 'One archive with every file.', media: ['any'], min: 2, fields: [],
    graph: () => chain('ZIP', ['archive']),
  },
];

const doc = (...paths: string[]) => paths.join(' ');
/** Group and icon of each action. */
const layout: Record<string, [ActionGroup, string]> = {
  'convert-image': ['Convert', icons.out!],
  resize: ['Edit', icons.size!],
  compress: ['Edit', doc('M4 14H10V20 M20 10H14V4 M14 10L21 3 M3 21L10 14')],
  watermark: ['Edit', icons.watermark!],
  grayscale: ['Edit', icons.mono!],
  rotate: ['Edit', icons.turn!],
  'to-pdf': ['Convert', icons.docpdf!],
  'convert-video': ['Convert', icons.video!],
  trim: ['Edit', doc('M6 3A3 3 0 1 1 6 9A3 3 0 1 1 6 3 M6 15A3 3 0 1 1 6 21A3 3 0 1 1 6 15 M8 8L20 19 M8 16L20 5')],
  'extract-audio': ['Extract', icons.audio!],
  gif: ['Convert', doc('M3 5H21V19H3Z M9 9.5V14.5 M13 9.5H15.5 M13 9.5V14.5 M13 12H15 M6.5 9.5H5.5V14.5H7V12')],
  pages: ['PDF', icons.pages!],
  normalize: ['Edit', doc('M3 12H5 M7 8V16 M11 4V20 M15 7V17 M19 10V14 M21 12H21.5')],
  cover: ['Extract', icons.frame!],
  'pdf-images': ['Convert', icons.pdfimg!],
  'extract-text': ['Extract', icons.text!],
  'convert-table': ['Convert', icons.table!],
  privacy: ['Privacy', icons.strip!],
  ocr: ['Extract', icons.ocr!],
  redact: ['Privacy', icons.redact!],
  faces: ['Privacy', icons.faces!],
  office: ['Convert', icons.docpdf!],
  pdfa: ['PDF', icons.pdfa!],
  merge: ['PDF', doc('M5 2H12V9H5Z M12 15H19V22H12Z M8.5 9V18H12 M15.5 15V6H12')],
  split: ['PDF', doc('M3 4H10V20H3Z M14 4H21V20H14Z M12 3V21')],
  shrink: ['PDF', doc('M5 2H14L19 7V22H5Z M14 2V7H19 M9 11L12 14L15 11 M9 18L12 15L15 18')],
  extract: ['Extract', icons.unpack!],
  rename: ['Organize', icons.rename!],
  zip: ['Organize', icons.archive!],
};

export const actions: Action[] = rawActions.map((a) => {
  const [group, icon] = layout[a.id] ?? ['Organize', documentIcon];
  return { ...a, group, icon };
});

/** Actions grouped for display, in the order of groupNames. */
export function grouped(list: Action[]): [ActionGroup, Action[]][] {
  return groupNames.map((g) => [g, list.filter((a) => a.group === g)] as [ActionGroup, Action[]]).filter(([, l]) => l.length);
}

// ---------- Which actions make sense for these files ----------

const sameFormat = (files: FileInfo[]) => {
  const formats = new Set(files.map((f) => formatOf(f.name)));
  return formats.size === 1 ? [...formats][0] : '';
};

/**
 * Reasons an action would be useless for these files, so it is not offered: nothing to remove,
 * nothing to split, no format to change. Only facts that are known count; unknown means offered.
 */
const useless: Record<string, (files: FileInfo[]) => boolean> = {
  // Photos with no EXIF, XMP, IPTC or text blocks: the file would come back unchanged.
  privacy: (files) => files.every((f) => f.facts?.metadata?.state === 'none'),
  // A single page cannot be split further.
  split: (files) => files.every((f) => f.facts?.pages === 1),
};

/** Select options that would change a file into the format it already has are taken away. */
const ownFormat = new Set(['convert-image', 'convert-table', 'extract-audio']);

/** The action as it applies to these files: format choices without the files' own format. */
export function refine(action: Action, files: FileInfo[]): Action {
  const own = ownFormat.has(action.id) ? sameFormat(files) : '';
  if (!own) return action;
  return {
    ...action,
    fields: action.fields.map((f) => {
      if (f.key !== 'fmt' || !f.options) return f;
      const options = f.options.filter(([v]) => v !== own);
      return { ...f, options, initial: options.some(([v]) => v === f.initial) ? f.initial : options[0]?.[0] ?? f.initial };
    }),
  };
}

/** Actions that work on every one of these files and are worth offering. */
export function actionsFor(files: FileInfo[]): Action[] {
  const types = new Set(files.map((f) => f.media));
  const names = files.map((f) => f.name);
  return actions.filter((a) => files.length >= (a.min ?? 1) && [...types].every((t) => a.media.includes('any') || a.media.includes(t))
    && (!a.fits || names.every(a.fits)) && !useless[a.id]?.(files))
    .map((a) => refine(a, files))
    // Every format choice was the file's own.
    .filter((a) => !a.fields.some((f) => f.key === 'fmt' && f.options?.length === 0));
}

export const initialValues = (a: Action): Values => Object.fromEntries(a.fields.map((f) => [f.key, f.initial]));
