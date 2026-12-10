// Series state and the processing queue. One job runs at a time (the Rust core already uses every CPU core
// inside a job): analyse new frames, then re-clean frames whose settings or edits changed, in time order
// (the "never shrink" rule needs the previous frame's final mask), then re-match colonies across the series.
import { useSyncExternalStore } from 'react';
import { bridge, DEFAULT_DETECT, Detect, PhotoEdit, DEFAULT_PARAMS, Frame, newId, Params, parseTaken, Series, Circle } from './api';

type Job = { kind: 'analyze' | 'clean'; frame: Frame } | { kind: 'track' };
type State = { series: Series | null; busy: string; error: string };

let state: State = { series: null, busy: '', error: '' };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());
export const useStore = <T,>(pick: (s: State) => T) => useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => pick(state));
export const getState = () => state;
export const subscribeStore = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

let saveTimer = 0;
function setSeries(fn: (s: Series) => Series, save = true) {
  if (!state.series) return;
  state = { ...state, series: fn(state.series) };
  emit();
  if (save) { clearTimeout(saveTimer); saveTimer = window.setTimeout(persist, 400); }
}
function persist() {
  const s = state.series; if (!s) return;
  const clean: Series = { ...s, updated: Date.now(), frames: s.frames.map(f => ({ ...f, status: f.status === 'analyzing' ? 'queued' : f.status === 'cleaning' ? 'ready' : f.status })) };
  bridge().saveSeries({ series: s.id, state: clean }).catch(() => {});
}
const patchFrame = (id: string, p: Partial<Frame>) => setSeries(s => ({ ...s, frames: s.frames.map(f => f.id === id ? { ...f, ...p } : f) }));
export const setError = (error: string) => { state = { ...state, error }; emit(); };

// ---------- timing ----------
/** Frames in time order with elapsed hours since the first frame. */
export function timeline(s: Series): { frame: Frame; hours: number }[] {
  const sorted = [...s.frames].sort((a, b) => a.time - b.time || a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (s.timing.mode === 'interval') return sorted.map((frame, i) => ({ frame, hours: i * s.timing.intervalMin / 60 }));
  const t0 = sorted[0]?.time ?? 0;
  return sorted.map(frame => ({ frame, hours: (frame.time - t0) / 3.6e6 }));
}

// ---------- series lifecycle ----------
export function newSeries(name: string) {
  const now = Date.now();
  state = { ...state, series: { id: newId(), name, created: now, updated: now, frames: [], params: { ...DEFAULT_PARAMS }, timing: { mode: 'auto', intervalMin: 60 }, tracks: 0 }, error: '' };
  emit(); persist();
  // Keep names distinct: "Series Dec 9", "Series Dec 9 (2)", …
  const id = state.series!.id;
  bridge().listSeries().then(list => {
    const taken = new Set(list.filter(x => x.id !== id).map(x => x.name));
    if (!taken.has(name) || state.series?.id !== id) return;
    let n = 2; while (taken.has(`${name} (${n})`)) n++;
    renameSeries(`${name} (${n})`);
  }).catch(() => {});
}
export async function openSeries(id: string) {
  const s = await bridge().loadSeries({ series: id });
  s.params = { ...DEFAULT_PARAMS, ...s.params };
  s.frames = s.frames.map(f => ({ ...f, status: f.status === 'ready' || f.status === 'error' ? f.status : 'queued' }));
  state = { ...state, series: s, error: '' };
  emit(); pump();
}
export function closeSeries() { persist(); state = { ...state, series: null }; emit(); }
export const renameSeries = (name: string) => setSeries(s => ({ ...s, name }));
export function setTiming(t: Series['timing']) { setSeries(s => ({ ...s, timing: t })); markTrack(); }

// ---------- import ----------
export async function addSources(paths: string[], opts: { camera?: boolean; times?: number[] } = {}) {
  const s = state.series; if (!s) return;
  for (let i = 0; i < paths.length; i++) {
    state = { ...state, busy: `Importing ${i + 1} of ${paths.length}` }; emit();
    try {
      const r = await bridge().addFrame({ series: s.id, source: paths[i] });
      addFrameRecord(r, opts.times?.[i] ?? r.modified, opts.times ? 'interval' : 'file');
    } catch (e) { setError(`${paths[i].split(/[\\/]/).pop()}: ${(e as Error).message}`); }
  }
  state = { ...state, busy: '' }; emit();
  pump();
}
export function addFrameRecord(r: { id: string; name: string; source: string; modified: number }, time: number, timeSource: Frame['timeSource']) {
  setSeries(s => ({ ...s, frames: [...s.frames, { id: r.id, name: r.name, source: r.source, time, timeSource, status: 'queued', rev: 0 }] }));
  pump();
}
export async function removeFrame(id: string) {
  const s = state.series; if (!s) return;
  setSeries(x => ({ ...x, frames: x.frames.filter(f => f.id !== id) }));
  await bridge().removeFrame({ series: s.id, frame: id }).catch(() => {});
  markTrack(); pump();
}
export function setFrameTime(id: string, time: number) { patchFrame(id, { time, timeSource: 'file' }); markTrack(); }

// ---------- settings and edits ----------
let paramTimer = 0;
export function setParams(p: Partial<Params>) {
  setSeries(s => ({ ...s, params: { ...s.params, ...p } }));
  clearTimeout(paramTimer);
  paramTimer = window.setTimeout(() => reclean(), 220);
}
/** Marks frames for re-cleaning: all, or one frame (and later ones when "never shrink" chains them). */
export function reclean(fromId?: string) {
  const s = state.series; if (!s) return;
  const order = timeline(s).map(t => t.frame.id);
  const start = fromId ? order.indexOf(fromId) : 0;
  const ids = new Set(fromId && !s.params.keep_previous ? [fromId] : order.slice(Math.max(0, start)));
  ids.forEach(id => gens.set(id, (gens.get(id) || 0) + 1));
  setSeries(x => ({ ...x, frames: x.frames.map(f => ids.has(f.id) && f.dish ? { ...f, status: 'cleaning' } : f) }));
  pump();
}
export async function saveEdits(id: string, png: ArrayBuffer | null) {
  const s = state.series; if (!s) return;
  await bridge().saveEdits({ series: s.id, frame: id, png });
  patchFrame(id, { edited: !!png });
  reclean(id);
}
/** Rotate/flip one image (or reset with undefined). A hand-set dish no longer lines up, so it is dropped. */
export function setPhotoEdit(id: string, edit: PhotoEdit | undefined) { patchFrame(id, { edit, manualDish: undefined, status: 'queued' }); pump(); }
/** Detection settings apply to the whole session: every image is analysed again. */
export function setDetect(p: Partial<Detect>) {
  setSeries(s => ({ ...s, detect: { ...DEFAULT_DETECT, ...s.detect, ...p }, frames: s.frames.map(f => ({ ...f, status: 'queued' as const })) }));
  pump();
}
/** Makes a copy of the open session (images, settings and edits) and opens it. */
export async function duplicateSession() {
  const s = state.series; if (!s) return;
  const copy = await bridge().duplicateSeries({ series: s.id, name: `${s.name} copy` });
  await openSeries(copy.id);
}
export function setManualDish(id: string, dish: Circle | undefined) { patchFrame(id, { manualDish: dish, status: 'queued' }); pump(); }

// ---------- queue ----------
let running = false, trackDirty = false;
/** Re-clean requests per frame; a clean that finishes after a newer request leaves the frame queued. */
const gens = new Map<string, number>();
function markTrack() { trackDirty = true; pump(); }
function nextJob(): Job | null {
  const s = state.series; if (!s) return null;
  const order = timeline(s).map(t => t.frame);
  const a = order.find(f => f.status === 'queued'); if (a) return { kind: 'analyze', frame: a };
  const c = order.find(f => f.status === 'cleaning'); if (c) return { kind: 'clean', frame: c };
  return trackDirty ? { kind: 'track' } : null;
}
export async function pump() {
  if (running) return;
  running = true;
  try {
    for (let job = nextJob(); job; job = nextJob()) {
      const s = state.series!;
      if (job.kind === 'track') {
        trackDirty = false;
        const ready = timeline(s).map(t => t.frame).filter(f => f.status === 'ready' && f.result);
        if (!ready.length) continue;
        try {
          const r = await bridge().track({ series: s.id, frames: ready.map(f => f.id) });
          const byId = new Map(ready.map((f, i) => [f.id, r.frames[i]]));
          setSeries(x => ({ ...x, tracks: r.tracks, frames: x.frames.map(f => {
            const links = byId.get(f.id); if (!links) return f;
            return { ...f, tracks: Object.fromEntries(links.map(l => [l.label, l.track])), merged: Object.fromEntries(links.filter(l => l.merged_from.length).map(l => [l.label, l.merged_from])) };
          }) }));
        } catch (e) { setError((e as Error).message); }
        continue;
      }
      const f = job.frame;
      if (job.kind === 'analyze') {
        patchFrame(f.id, { status: 'analyzing', error: undefined });
        try {
          const dish = await bridge().analyze({ series: s.id, frame: f.id, source: f.source, dish: f.manualDish, detect: s.detect, edit: f.edit });
          const taken = parseTaken(dish.taken);
          patchFrame(f.id, { dish, status: 'cleaning', ...(taken && f.timeSource !== 'camera' && f.timeSource !== 'interval' ? { time: taken, timeSource: 'photo' } : {}) });
        } catch (e) { patchFrame(f.id, { status: 'error', error: (e as Error).message }); }
        continue;
      }
      // clean
      const cur = state.series!;
      const order = timeline(cur).map(t => t.frame);
      const i = order.findIndex(x => x.id === f.id);
      const prev = order.slice(0, i).reverse().find(x => x.result);
      const gen = gens.get(f.id) || 0;
      try {
        const result = await bridge().clean({ series: cur.id, frame: f.id, params: cur.params, previous: prev?.id });
        const now = state.series!.frames.find(x => x.id === f.id);
        if (now) patchFrame(f.id, { result, status: (gens.get(f.id) || 0) === gen ? 'ready' : 'cleaning', rev: (now.rev || 0) + 1 });
        trackDirty = true;
      } catch (e) { patchFrame(f.id, { status: 'error', error: (e as Error).message }); }
    }
  } finally { running = false; }
}
