import { createRoot } from 'react-dom/client';
import './wormez.css';
import './moldez.css';
import { App } from './App';

const MIN_SPLASH_MS = 1600;
const shown = performance.now();
const step = (p: number, text: string) => (window.moldez as any)?.boot?.(p, text);

/** Drives the splash window's bar; the main window appears once both models are loaded (or failed: it then shows the error). */
async function boot() {
  try {
    step(0.15, 'Starting engine');
    const info = await window.moldez?.info();
    if (info && (!info.models.dish || !info.models.colony)) throw new Error('Model weights are missing from the models folder');
    step(0.4, 'Loading dish and colony models');
    await window.moldez?.warm();
    step(0.9, 'Ready');
  } catch (e) {
    (window as any).__bootError = (e as Error).message;
  }
  const wait = Math.max(0, MIN_SPLASH_MS - (performance.now() - shown));
  setTimeout(() => { step(1, 'Ready'); window.dispatchEvent(new Event('moldez-ready')); }, wait);
}

createRoot(document.getElementById('root')!).render(<App />);
boot();

// Automation hook for the end-to-end test (tests/e2e.cjs): import paths and read results without file dialogs.
import { addSources, getState } from './store';
(window as any).__moldezTest = {
  add: (paths: string[]) => addSources(paths),
  done: () => { const s = getState().series; return !!s && s.frames.length > 0 && s.frames.every(f => f.status === 'ready' || f.status === 'error'); },
  summary: () => getState().series?.frames.map(f => ({ name: f.name, status: f.status, error: f.error, cov: f.result?.coverage_pct, n: f.result?.colony_count, dish: f.dish?.dish_source, tracks: f.tracks })),
};
