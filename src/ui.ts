// Workspace UI state shared by the ribbon, Quick Tools, Preview bar, status line and the mask editor.
// Kept apart from the series store: none of it is saved with the series.
import { useSyncExternalStore } from 'react';

export type Tool = 'pan' | 'add' | 'erase' | 'restore' | 'dish';
export type Page = 'home' | 'review' | 'results' | 'live';
export type PanelTab = 'images' | 'cleanup' | 'measure' | 'compare' | 'charts';

type UI = {
  page: Page; panel: PanelTab; tool: Tool; brush: number; showMask: boolean; showLabels: boolean; showDish: boolean; opacity: number;
  /** Editor view: scale relative to fit (1 = fit), plus the visible crop rectangle (0–1024 crop pixels) for the overview. */
  zoom: number; visible: { x: number; y: number; w: number; h: number } | null;
  current: string | null; selected: number | null; status: string;
  /** Images chosen for Compare (Cmd/Shift-click in the Images panel). */
  picked: string[];
  quickTools: boolean; previewBar: boolean; canUndo: boolean; canRedo: boolean;
  /** The New Session naming dialog is open. */
  naming: false | Page;
};
const saved = (k: string, d: string) => localStorage.getItem('moldez.' + k) ?? d;
let ui: UI = {
  page: 'home', panel: 'images', tool: 'pan', brush: +saved('brush', '22'), showMask: true, showLabels: true, showDish: true, opacity: 0.55,
  zoom: 1, visible: null, current: null, selected: null, status: '', picked: [],
  quickTools: saved('quickTools', 'on') === 'on', previewBar: saved('previewBar', 'on') === 'on', canUndo: false, canRedo: false, naming: false as false | Page,
};
const subs = new Set<() => void>();
export function setUI(p: Partial<UI>) {
  ui = { ...ui, ...p };
  if ('brush' in p) localStorage.setItem('moldez.brush', String(ui.brush));
  if ('quickTools' in p) localStorage.setItem('moldez.quickTools', ui.quickTools ? 'on' : 'off');
  if ('previewBar' in p) localStorage.setItem('moldez.previewBar', ui.previewBar ? 'on' : 'off');
  subs.forEach(f => f());
}
export const getUI = () => ui;
export const useUI = <T,>(pick: (u: UI) => T) => useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => pick(ui));

/** Commands the mounted editor registers, so ribbon buttons can reach it. */
export const editorCmd: { undo?: () => void; redo?: () => void; fit?: () => void; zoomTo?: (z: number) => void; zoomBy?: (f: number) => void; panTo?: (x: number, y: number) => void; restoreAuto?: () => void } = {};
