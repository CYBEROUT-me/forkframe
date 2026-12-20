/** The workflow graph as it is saved, sent to the server and validated. */

/** File types. Nodes declare which they take in src/forkframe/nodes.json. */
export type Media = 'image' | 'video' | 'audio' | 'pdf' | 'table' | 'doc' | 'office' | 'zip' | 'file';

export type ImageStep =
  | 'size' | 'crop' | 'turn' | 'flip' | 'mono' | 'bright' | 'contrast' | 'sat' | 'invert' | 'bg'
  | 'blur' | 'sharpen' | 'watermark';
export type MediaStep = 'frame' | 'video' | 'audio';
export type FileStep = 'unpack' | 'filter' | 'sort' | 'rename' | 'strip' | 'topdf' | 'merge' | 'split' | 'shrink' | 'pages' | 'pdfimg'
  | 'table' | 'text' | 'ocr' | 'redact' | 'faces' | 'docpdf' | 'pdfa' | 'archive';
export type NodeType = 'src' | 'gate' | 'out' | ImageStep | MediaStep | FileStep;

export type Fit = 'contain' | 'cover';
export type Rule = 'wide' | 'portrait' | 'square' | 'width' | 'type';
export type Lane = 'if' | 'else';
export type MarkPosition = 'tl' | 'tr' | 'bl' | 'br' | 'center' | 'tile';
export type SortOrder = 'Name' | 'Size' | 'Extension';

/** One card. Fields beyond id/type/parent/x/y depend on the type. */
export interface GraphNode {
  id: number;
  type: NodeType;
  /** The input. Missing on a detached card (not connected, skipped by runs). */
  parent?: number;
  x: number;
  y: number;
  group?: string;
  lane?: Lane;
  /** Extra image sources keep their files in the session under this key. */
  slot?: string;
  // Resize: w and h in px. Crop: left, top, w and h in percent of the image at that step.
  w?: number;
  h?: number;
  left?: number;
  top?: number;
  fit?: Fit;
  /** Aspect ratio kept while editing Resize or Crop (editor only; absent is Free). */
  ratio?: '1:1' | '4:5' | '3:4' | '2:3' | '3:2' | '4:3' | '16:9' | '9:16' | '21:9';
  // Encode, video and audio outputs
  fmt?: string;
  q?: number;
  // Brightness, contrast, saturation, sharpen
  amount?: number;
  // Background and watermark
  color?: string;
  radius?: number;
  text?: string;
  size?: number;
  opacity?: number;
  pos?: MarkPosition;
  // If / Else
  rule?: Rule;
  limit?: number;
  media?: Media;
  // Media
  start?: number;
  end?: number;
  width?: number;
  crf?: number;
  volume?: number;
  normalize?: boolean;
  mute?: boolean;
  // Files
  extensions?: string;
  contains?: string;
  order?: SortOrder;
  reverse?: boolean;
  pattern?: string;
  // PDF to images
  dpi?: number;
  pages?: string;
  // PDF pages: pages to keep in order (as 3, 1-2 or 5-1) and a clockwise turn
  keep?: string;
  rotate?: 0 | 90 | 180 | 270;
  // Recognize text, Redact: Tesseract languages, as rus+eng
  lang?: string;
  emails?: boolean;
  phones?: boolean;
  cards?: boolean;
  words?: string;
  // Hide faces
  style?: 'blur' | 'pixel' | 'box';
  // Office to PDF
  pdfa?: boolean;
}

export interface Graph {
  version: 3;
  name: string;
  nodes: GraphNode[];
}

export type ImageJobStep =
  | { type: 'size'; w: number; h: number; fit: Fit }
  | { type: 'crop'; left: number; top: number; w: number; h: number }
  | { type: 'bright' | 'contrast' | 'sat' | 'sharpen'; amount: number }
  | { type: 'bg'; color: string }
  | { type: 'blur'; radius: number }
  | { type: 'watermark'; text: string; size: number; opacity: number; color: string; pos: MarkPosition }
  | { type: 'turn' | 'flip' | 'mono' | 'invert' };
