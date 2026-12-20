/** Names, colors, icons and default settings of every node type. */
import shared from '../../../src/forkframe/nodes.json';
import type { FileStep, GraphNode, Media, NodeType } from './types';

// ---------- File types (shared with the server) ----------

type Spec = { accepts: (Media | 'any')[]; produces: Media | 'same' | 'any' | null };
const specs = shared.nodes as Record<NodeType, Spec>;
export const MEDIA = Object.keys(shared.media) as Media[];
const extensions = new Map(Object.entries(shared.media).flatMap(([m, list]) => list.map((e) => [e, m as Media])));

export const mediaLabels: Record<Media, string> = {
  image: 'Images', video: 'Video', audio: 'Audio', pdf: 'PDF', table: 'Tables', doc: 'Documents', office: 'Office files', zip: 'ZIP', file: 'Other files',
};

/** File type from the name, as the server decides it. */
export function mediaOf(name: string): Media {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return extensions.get(ext) ?? 'file';
}

export const accepts = (type: NodeType, media: Media) => {
  const list = specs[type].accepts;
  return list.includes('any') || list.includes(media);
};

/** File types a node hands on, given the types that reach it. */
export function passes(type: NodeType, incoming: Set<Media>): Set<Media> {
  const produced = specs[type].produces;
  const taken = [...incoming].filter((m) => accepts(type, m));
  if (produced === null || !taken.length) return new Set();
  if (produced === 'same') return new Set(taken);
  if (produced === 'any') return new Set(MEDIA);
  return new Set([produced]);
}

const nouns: Record<Media, string> = {
  image: 'images', video: 'video', audio: 'audio', pdf: 'PDF', table: 'tables', doc: 'documents', office: 'office files', zip: 'ZIP', file: 'other files',
};

/** The file types a node takes, for hints: "images", "video or audio". */
export function takes(type: NodeType): string {
  const list = specs[type].accepts;
  if (list.includes('any')) return 'any files';
  return list.map((m) => nouns[m as Media]).join(' or ');
}

/**
 * Category colors: muted inks that read on light and dark paper alike. They tint small icon chips
 * and ports only; everything else in the interface uses the theme variables of shared/base.css.
 */
const tone = {
  slate: '#6a84a3', ochre: '#a8823a', violet: '#8a76ad', rust: '#b06a50', moss: '#6e8f52', teal: '#4e8e86',
  plum: '#9a6f97', steel: '#76889a', clay: '#b0655f', sage: '#6b9179', sand: '#998466',
};

export const kinds: Record<NodeType, { name: string; color: string }> = {
  src: { name: 'Files', color: tone.slate },
  gate: { name: 'If / Else', color: tone.ochre },
  size: { name: 'Resize', color: tone.violet },
  crop: { name: 'Crop', color: tone.violet },
  turn: { name: 'Rotate 90°', color: tone.violet },
  flip: { name: 'Mirror', color: tone.violet },
  mono: { name: 'Grayscale', color: tone.ochre },
  bright: { name: 'Brightness', color: tone.ochre },
  contrast: { name: 'Contrast', color: tone.ochre },
  sat: { name: 'Saturation', color: tone.ochre },
  invert: { name: 'Invert', color: tone.ochre },
  bg: { name: 'Background', color: tone.rust },
  blur: { name: 'Blur', color: tone.slate },
  sharpen: { name: 'Sharpen', color: tone.slate },
  watermark: { name: 'Watermark', color: tone.plum },
  out: { name: 'Encode', color: tone.moss },
  frame: { name: 'Extract frame', color: tone.plum },
  video: { name: 'Video output', color: tone.plum },
  audio: { name: 'Audio output', color: tone.teal },
  unpack: { name: 'Extract ZIP', color: tone.steel },
  filter: { name: 'Filter', color: tone.steel },
  sort: { name: 'Sort', color: tone.steel },
  rename: { name: 'Rename', color: tone.steel },
  strip: { name: 'Remove metadata', color: tone.sage },
  topdf: { name: 'Image to PDF', color: tone.clay },
  merge: { name: 'Merge PDF', color: tone.clay },
  split: { name: 'Split PDF', color: tone.clay },
  shrink: { name: 'Compress PDF', color: tone.clay },
  pages: { name: 'PDF pages', color: tone.clay },
  pdfimg: { name: 'PDF to images', color: tone.clay },
  table: { name: 'Convert table', color: tone.teal },
  text: { name: 'Extract text', color: tone.sand },
  ocr: { name: 'Recognize text', color: tone.sand },
  redact: { name: 'Redact', color: tone.sage },
  faces: { name: 'Hide faces', color: tone.sage },
  docpdf: { name: 'Office to PDF', color: tone.clay },
  pdfa: { name: 'PDF/A', color: tone.clay },
  archive: { name: 'Save files', color: tone.moss },
};

/** File steps: default settings and the hint shown in the inspector. */
export const fileDefs: Record<FileStep, { params: Partial<GraphNode>; hint: string }> = {
  unpack: { params: {}, hint: 'Unpack one level of ZIP files. Folder names are removed.' },
  filter: { params: { extensions: '', contains: '' }, hint: 'Extensions are comma-separated. Leave blank for any type.' },
  sort: { params: { order: 'Name', reverse: false }, hint: 'Sort before renaming or merging pages.' },
  rename: { params: { pattern: '{n}-{name}' }, hint: 'Use {n} for a number and {name} for the original stem. Extensions stay intact.' },
  strip: { params: {}, hint: 'Removes camera, GPS location, author and editing details from images, PDF, DOCX and XLSX. JPEG, PNG and WebP pixels stay untouched; photos stay upright.' },
  topdf: { params: {}, hint: 'Convert each PNG, JPEG, WebP, GIF, AVIF or HEIC image to one PDF. Add Merge PDF to combine them.' },
  merge: { params: {}, hint: 'Combine PDF pages in the current file order.' },
  split: { params: {}, hint: 'Create one numbered PDF per page.' },
  shrink: { params: {}, hint: 'Recompress page content streams. Size savings vary.' },
  pages: { params: { keep: '', rotate: 0 }, hint: 'Keep, reorder or repeat pages of each PDF: 3, 1-2 puts page 3 first, 5-1 reverses five pages, blank keeps all. Rotate turns every kept page clockwise.' },
  pdfimg: { params: { dpi: 150, pages: '' }, hint: 'One PNG per page. 72 DPI suits screens, 150 documents, 300 print. Add image steps or Encode after it.' },
  table: { params: { fmt: 'xlsx' }, hint: 'Reads CSV, TSV, XLSX (first sheet) or JSON rows and writes them in another format. Numbers in CSV become numbers.' },
  text: { params: {}, hint: 'Plain UTF-8 text from PDF, DOCX, TXT or Markdown. Add Recognize text before it for scans.' },
  ocr: { params: { lang: 'eng' }, hint: 'Reads text in scans and photos with Tesseract on the server. Images become searchable PDFs; PDF pages without text get an invisible text layer. Choose every language the pages use.' },
  redact: { params: { emails: true, phones: true, cards: true, words: '', lang: 'eng' }, hint: 'Black boxes over what it finds. Pages with a find become images, so the text under the boxes is gone; comments, links and form fields are removed. Scans are read with Tesseract in the chosen language. Check the result before sharing.' },
  faces: { params: { style: 'blur' }, hint: 'Finds faces turned to the camera or in profile and hides them. Small, turned or covered faces can be missed: check photos that matter.' },
  docpdf: { params: { pdfa: false }, hint: 'Word, Excel, PowerPoint, OpenDocument, RTF, CSV and text files to PDF with LibreOffice on the server. PDF/A suits archives.' },
  pdfa: { params: {}, hint: 'Rewrites PDFs as PDF/A-2b with Ghostscript, for long-term archives. Fonts are embedded; encrypted PDFs must be unlocked first.' },
  archive: { params: {}, hint: 'Saves files as they arrive. Images keep their format with the steps applied. With several outputs, each gets a folder in the ZIP.' },
};

/** Tesseract languages offered for OCR and redaction. The Docker image has all of them. */
export const languages: [string, string][] = [
  ['eng', 'English'], ['rus+eng', 'Russian and English'], ['ukr+eng', 'Ukrainian and English'], ['deu+eng', 'German and English'],
  ['fra+eng', 'French and English'], ['spa+eng', 'Spanish and English'], ['ita+eng', 'Italian and English'],
  ['por+eng', 'Portuguese and English'], ['nld+eng', 'Dutch and English'], ['pol+eng', 'Polish and English'],
];
export const faceStyles: [string, string][] = [['blur', 'Blur'], ['pixel', 'Pixelate'], ['box', 'Black box']];

export const levels = ['bright', 'contrast', 'sat'] as const;
export const tuned: readonly NodeType[] = [...levels, 'sharpen'];
export const marks = ['tl', 'tr', 'bl', 'br', 'center', 'tile'] as const;
/** Formats the browser cannot encode; the server converts them from PNG. */
export const serverFormats = ['gif', 'avif'];
export const imageFormats = ['png', 'jpeg', 'webp', ...serverFormats];

/** Default settings for a new node of a given type. */
export function defaults(type: NodeType): Partial<GraphNode> {
  if (type === 'frame') return { start: 0 };
  if (type === 'video' || type === 'audio') return mediaSettings(type);
  if ((levels as readonly string[]).includes(type)) return { amount: 125 };
  if (type === 'sharpen') return { amount: 100 };
  if (type === 'blur') return { radius: 4 };
  if (type === 'watermark') return { text: '© Forkframe', size: 6, opacity: 60, color: '#ffffff', pos: 'br' };
  if (type === 'bg') return { color: '#ffffff' };
  if (type === 'size') return { w: 1200, h: 1200, fit: 'contain' };
  if (type === 'crop') return { left: 0, top: 0, w: 100, h: 100 };
  if (type === 'out') return { fmt: 'webp', q: 85 };
  if (type in fileDefs) return { ...fileDefs[type as FileStep].params };
  return {};
}

export function mediaSettings(type: 'video' | 'audio'): Partial<GraphNode> {
  return { start: 0, end: 0, fmt: type === 'audio' ? 'mp3' : 'mp4', width: 0, crf: 23, volume: 100, normalize: false, mute: false };
}

/** The node library, in display order, with extra search words. */
export const library: { group: string; types: NodeType[] }[] = [
  { group: 'Flow', types: ['src', 'gate'] },
  { group: 'Transform', types: ['size', 'crop', 'turn', 'flip'] },
  { group: 'Color', types: ['bright', 'contrast', 'sat', 'mono', 'invert', 'bg'] },
  { group: 'Effects', types: ['blur', 'sharpen', 'watermark'] },
  { group: 'Video & audio', types: ['frame', 'video', 'audio'] },
  { group: 'Files', types: ['unpack', 'filter', 'sort', 'rename', 'strip'] },
  { group: 'PDF', types: ['topdf', 'merge', 'split', 'pages', 'shrink', 'pdfimg'] },
  { group: 'Documents & tables', types: ['text', 'table', 'docpdf', 'pdfa'] },
  { group: 'Privacy & scans', types: ['ocr', 'redact', 'faces'] },
  { group: 'Output', types: ['out', 'archive'] },
];

export const aliases: Partial<Record<NodeType, string>> = {
  size: 'scale fit dimensions',
  crop: 'crop cut trim frame aspect',
  flip: 'flip horizontal',
  mono: 'black white',
  out: 'export jpeg jpg png webp convert compress',
  bg: 'fill transparency',
  blur: 'gaussian soften defocus',
  sharpen: 'unsharp mask detail crisp',
  watermark: 'text copyright logo stamp',
  archive: 'zip download keep',
  video: 'mp4 webm gif animated convert trim clip',
  audio: 'mp3 wav m4a extract sound music trim',
  frame: 'cover thumbnail screenshot still',
  topdf: 'pdf booklet',
  strip: 'metadata exif gps location privacy clean author anonymize',
  pdfimg: 'pdf png jpg pages render rasterize',
  pages: 'reorder rotate extract delete remove pages order reverse turn select',
  table: 'csv xlsx excel json spreadsheet convert',
  text: 'txt docx word pdf extract plain',
  ocr: 'ocr scan searchable tesseract recognize read',
  redact: 'redact blackout censor hide personal data gdpr email phone card iban privacy',
  faces: 'face blur pixelate anonymize privacy people gdpr',
  docpdf: 'word excel powerpoint docx xlsx pptx odt libreoffice convert pdf',
  pdfa: 'pdf/a archive archival long-term',
  gate: 'if else condition type route',
};

export const libraryName = (type: NodeType) =>
  type === 'src' ? 'Add file source' : type === 'size' ? 'Resize' : kinds[type].name;

/** SVG path data for the 24×24 icons. */
export const icons: Partial<Record<NodeType, string>> = {
  gate: 'M3 12H10L15 6H21 M10 12L15 18H21',
  filter: 'M3 4H21L14 12V19L10 21V12Z',
  sort: 'M4 5H20 M4 11H15 M4 17H10',
  rename: 'M5 4H19 M12 4V20 M8 20H16',
  archive: 'M3 4H21V9H3Z M5 9V20H19V9 M10 13H14',
  unpack: 'M4 13V21H20V13 M12 16V3 M7 8L12 3L17 8',
  strip: 'M12 3L20 6V12C20 16 16.5 19.5 12 21C7.5 19.5 4 16 4 12V6Z M9 12L11 14L15 10',
  pdfimg: 'M3 4H15V16H3Z M3 13L7 9L10 12L12 10L15 13 M18 8H21V20H9V19',
  pages: 'M3 8H13V21H3Z M7 8V4H17V17H13 M17 4Q21 4 21 8 M19 6.5L21 8.5L23 6.5',
  table: 'M3 4H21V20H3Z M3 9H21 M3 14H21 M9 4V20 M15 4V20',
  text: 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 11H16 M8 14H16 M8 17H13',
  ocr: 'M3 7V3H7 M17 3H21V7 M21 17V21H17 M7 21H3V17 M7 9H17 M7 12H17 M7 15H13',
  redact: 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 11H16V14H8Z M8 17H13',
  faces: 'M12 3A9 9 0 1 1 12 21A9 9 0 1 1 12 3 M9 10V10.5 M15 10V10.5 M8.5 15Q12 18 15.5 15',
  docpdf: 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 13L10 17L12 13L14 17L16 13',
  pdfa: 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 18L12 10L16 18 M9.5 15H14.5',
  frame: 'M3 4H21V20H3Z M10 8L16 12L10 16Z',
  audio: 'M3 11V13 M7 7V17 M12 3V21 M17 7V17 M21 10V14',
  video: 'M2 5H15V19H2Z M15 10L22 6V18L15 14',
  src: 'M3 4H21V20H3Z M3 17L9 11L13 15L16 12L21 17 M15 8h1',
  size: 'M4 9V4H9 M15 4H20V9 M20 15V20H15 M9 20H4V15 M9 15L15 9',
  crop: 'M6 2V18H22 M2 6H18V22',
  turn: 'M4 11A8 8 0 1 1 7 18 M4 4V11H11',
  flip: 'M12 3V21 M8 6L2 18H8Z M16 6L22 18H16Z',
  bright: 'M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M12 2V4 M12 20V22 M2 12H4 M20 12H22 M5 5L6 6 M18 18L19 19 M5 19L6 18 M18 6L19 5',
  contrast: 'M12 3A9 9 0 1 1 12 21A9 9 0 1 1 12 3V21 M15 5V19 M18 7V17',
  sat: 'M12 2Q5 10 5 14A7 7 0 0 0 19 14Q19 10 12 2 M9 14Q9 17 12 17',
  mono: 'M4 6H20V18H4Z M8 6V18 M12 6V18 M16 6V18',
  invert: 'M4 20L20 4 M4 14A9 9 0 0 1 14 4 M20 10A9 9 0 0 1 10 20',
  bg: 'M2 8L12 3L22 8L12 13Z M2 12L12 17L22 12 M2 16L12 21L22 16',
  blur: 'M12 3Q5 11 5 15A7 7 0 0 0 19 15Q19 11 12 3 M3 21H21 M6 18H18',
  sharpen: 'M12 2L22 20H2Z M12 9V14 M12 17V17.5',
  watermark: 'M4 4H20V20H4Z M7 15L9.5 9L12 15L14.5 9L17 15',
  out: 'M12 3V15 M6 9L12 15L18 9 M4 15V20H20V15',
};
export const documentIcon = 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 12H16 M8 16H14';
