// Types shared with the Rust core (moldez-core) and the Electron bridge (electron/preload.js).

export type Circle = { x: number; y: number; r: number };
export type DishInfo = {
  source_width: number; source_height: number; dish: Circle; dish_crop: Circle;
  crop: { x: number; y: number; side: number };
  fit_iou: number | null; dish_source: 'model' | 'manual' | 'fallback'; warning: string; taken: string | null;
};
export type Params = {
  sensitivity: number; rim_margin: number; open_radius: number; close_radius: number; fill_holes: boolean;
  min_area_mm2: number; smooth: number; dish_mm: number; keep_previous: boolean;
};
export const DEFAULT_PARAMS: Params = {
  sensitivity: 0.5, rim_margin: 0.04, open_radius: 2, close_radius: 4, fill_holes: true,
  min_area_mm2: 0.5, smooth: 2, dish_mm: 90, keep_previous: false,
};
export type Colony = {
  id: number; area_px: number; area_mm2: number; cx: number; cy: number; bbox: [number, number, number, number];
  perimeter_mm: number; eq_diameter_mm: number; max_radius_mm: number; circularity: number; edited: number;
};
export type CleanResult = {
  colonies: Colony[]; colony_count: number; total_area_mm2: number; dish_area_mm2: number; coverage_pct: number;
  mm_per_px: number; restored_px: number; width: number; height: number;
};
export type TrackLink = { label: number; track: number; merged_from: number[] };

export type FrameStatus = 'queued' | 'analyzing' | 'cleaning' | 'ready' | 'error';
export type Frame = {
  id: string; name: string; source: string;
  /** Capture time, ms since epoch. */
  time: number;
  timeSource: 'photo' | 'file' | 'interval' | 'camera';
  status: FrameStatus; error?: string;
  dish?: DishInfo; manualDish?: Circle; result?: CleanResult;
  /** Colony label -> track id, from the last tracking pass. */
  tracks?: Record<number, number>;
  merged?: Record<number, number[]>;
  edited?: boolean;
  /** Basic photo edits applied before analysis (WormEZ's Prepare tools, for photos). */
  edit?: PhotoEdit;
  /** Bumped whenever the frame's files change, to refresh cached images. */
  rev: number;
};
export type Series = {
  id: string; name: string; created: number; updated: number;
  frames: Frame[]; params: Params;
  timing: { mode: 'auto' | 'interval'; intervalMin: number };
  tracks: number;
  /** Detection settings (MoldEZ 4's advanced settings). Changing them re-analyses every image. */
  detect?: Detect;
};
export type PhotoEdit = { rotate: number; flip_h: boolean; flip_v: boolean };
export type Detect = { clahe: boolean; clahe_clip: number; clahe_tile: number; dish_confidence: number };
export const DEFAULT_DETECT: Detect = { clahe: true, clahe_clip: 2, clahe_tile: 8, dish_confidence: 0.5 };

type Bridge = {
  info(): Promise<{ version: string; platform: string; models: { dish: boolean; colony: boolean }; dark: boolean }>;
  warm(): Promise<boolean>;
  pick(kind: 'images' | 'folder' | 'video'): Promise<string[]>;
  expand(paths: string[]): Promise<{ images: string[]; videos: string[] }>;
  pathOf(file: File): string;
  addFrame(a: { series: string; source: string }): Promise<{ id: string; name: string; source: string; modified: number }>;
  addCapture(a: { series: string; bytes: ArrayBuffer; name: string }): Promise<{ id: string; name: string; source: string; modified: number }>;
  videoFrames(a: { series: string; video: string; everySeconds: number }): Promise<{ files: string[]; every: number }>;
  analyze(a: { series: string; frame: string; source: string; dish?: Circle; detect?: Detect; edit?: PhotoEdit }): Promise<DishInfo>;
  clean(a: { series: string; frame: string; params: Params; previous?: string }): Promise<CleanResult>;
  track(a: { series: string; frames: string[] }): Promise<{ frames: TrackLink[][]; tracks: number }>;
  saveEdits(a: { series: string; frame: string; png: ArrayBuffer | null }): Promise<boolean>;
  fileUrl(a: { series: string; frame: string; name: string }): Promise<string>;
  removeFrame(a: { series: string; frame: string }): Promise<boolean>;
  saveSeries(a: { series: string; state: Series }): Promise<boolean>;
  listSeries(): Promise<{ id: string; name: string; frames: number; updated: number }[]>;
  loadSeries(a: { series: string }): Promise<Series>;
  deleteSeries(a: { series: string }): Promise<boolean>;
  duplicateSeries(a: { series: string; name: string }): Promise<{ id: string }>;
  saveFile(a: { name: string; data: string | ArrayBuffer; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  reveal(p: string): Promise<void>;
  cameraAccess(): Promise<boolean>;
  keepAwake(on: boolean): Promise<boolean>;
};
declare global { interface Window { moldez?: Bridge; jspdf?: any } }
export const bridge = (): Bridge => { if (!window.moldez) throw new Error('MoldEZ must run in its desktop app'); return window.moldez; };

/** Parses EXIF "YYYY-MM-DD HH:MM:SS" as local time. */
export function parseTaken(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) && +m[1] > 1990 ? t : null;
}

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
