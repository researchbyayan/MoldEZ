import { useEffect, useMemo, useState } from 'react';
import { bridge, DEFAULT_PARAMS, Frame, Params } from './api';
import { Editor } from './Editor';
import { setUI, useUI } from './ui';
import { PanelTabs } from './Shell';
import { I } from './icons';
import { ImportBar } from './App';
import { reclean, removeFrame, saveEdits, setParams, setTiming, timeline, useStore } from './store';
import { fmtHours } from './format';
import { compareFrames } from './Results';

/** Centre stage: the mask editor on the current image, or the import drop zone when the series is empty. */
export function ReviewStage() {
  const series = useStore(s => s.series)!;
  const items = useMemo(() => timeline(series), [series]);
  const current = useUI(u => u.current);
  useEffect(() => { if (!current || !items.some(i => i.frame.id === current)) setUI({ current: items[0]?.frame.id ?? null, selected: null }); }, [items, current]);
  const idx = items.findIndex(i => i.frame.id === current), item = items[idx];
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,select')) return;
      const n = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? items[idx + 1] : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? items[idx - 1] : null;
      if (n) { setUI({ current: n.frame.id, selected: null }); e.preventDefault(); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [items, idx]);
  return <section className="panel stage">
    <div className="stage-header"><div className="file-label">{item ? item.frame.name : series.name}</div><div className="frame-counter">{items.length ? `${idx + 1} / ${items.length} · ${fmtHours(item?.hours ?? 0)}` : 'No images'}</div></div>
    <div className="canvas-wrap" id="canvasWrap">{item ? <Editor series={series.id} frame={item.frame} /> : <ImportBar />}</div>
  </section>;
}

/** Panels under the work area (WormEZ's panel tabs): Images, Mask Cleanup, Measurements. */
export function ReviewPanels() {
  const series = useStore(s => s.series)!;
  const items = useMemo(() => timeline(series), [series]);
  const tab = useUI(u => u.panel), current = useUI(u => u.current), selected = useUI(u => u.selected), picked = useUI(u => u.picked);
  const pick = (id: string) => setUI({ picked: picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id] });
  const item = items.find(i => i.frame.id === current);
  return <>
    <div className="rx-tabs-host"><PanelTabs tabs={[{ key: 'images', label: `Images · ${items.length}` }, { key: 'cleanup', label: 'Mask Cleanup' }, { key: 'measure', label: 'Measurements', disabled: !item }, { key: 'compare', label: picked.length > 1 ? `Compare · ${picked.length}` : 'Compare', disabled: items.length < 2 }]} /></div>
    <div className="rx-panel-body"><section className="panel mz">
      {tab === 'images' ? <div className="strip-row">{items.map(({ frame, hours }, i) => <Thumb key={frame.id} series={series.id} frame={frame} hours={hours} index={i} on={frame.id === current} picked={picked.includes(frame.id)} onClick={e => (e.metaKey || e.shiftKey) ? pick(frame.id) : setUI({ current: frame.id, selected: null })} />)}<ImportBar compact /></div>
        : tab === 'cleanup' ? <Cleanup frame={item?.frame} />
        : tab === 'compare' ? <Compare ids={picked.length > 1 ? picked : undefined} />
        : item ? <Measure frame={item.frame} hours={item.hours} selected={selected} onSelect={n => setUI({ selected: n })} /> : null}
    </section></div>
  </>;
}

function Thumb({ series, frame, hours, index, on, picked, onClick }: { series: string; frame: Frame; hours: number; index: number; on: boolean; picked?: boolean; onClick: (e: React.MouseEvent) => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!frame.dish) { setUrl(''); return; }
    bridge().fileUrl({ series, frame: frame.id, name: 'crop.jpg' }).then(u => setUrl(u + '?v=' + (frame.dish?.crop.x ?? 0)));
  }, [series, frame.id, frame.dish?.crop.x]);
  const [ov, setOv] = useState('');
  useEffect(() => { if (frame.result) bridge().fileUrl({ series, frame: frame.id, name: 'overlay.png' }).then(u => setOv(u + '?v=' + frame.rev)); }, [series, frame.id, frame.rev]);
  const st = frame.status;
  return (
    <button className={'thumb' + (on ? ' on' : '') + (picked ? ' picked' : '')} onClick={onClick} aria-current={on} aria-pressed={picked} title="Click to view · ⌘-click to choose for Compare">
      <div className="thumb-img">
        {url ? <img src={url} alt="" /> : <div className="thumb-empty" />}
        {ov && <div className="thumb-ov" style={{ WebkitMaskImage: `url("${ov}")`, maskImage: `url("${ov}")` }} />}
        {st !== 'ready' && <span className={'thumb-state ' + st}>{st === 'error' ? <I.alert size={14} /> : <i className="spinner" />}</span>}
        {picked && <span className="thumb-pick"><i className="fas fa-check" /></span>}
        {frame.edited && <span className="thumb-edit" title="Edited by hand"><I.brush size={11} /></span>}
      </div>
      <div className="thumb-meta">
        <b>{index + 1}. {fmtHours(hours)}</b>
        <small>{frame.result ? `${frame.result.coverage_pct.toFixed(1)}% · ${frame.result.colony_count} col.` : st === 'error' ? 'Failed' : 'Analysing…'}</small>
      </div>
    </button>
  );
}

type SliderDef = { key: keyof Params; label: string; help: string; min: number; max: number; step: number; fmt: (v: number) => string };
const SLIDERS: SliderDef[] = [
  { key: 'sensitivity', label: 'Sensitivity', help: 'Higher includes fainter, thinner growth at colony edges.', min: 0.05, max: 0.95, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
  { key: 'open_radius', label: 'Remove specks', help: 'Clears dust, condensation dots and thin strands.', min: 0, max: 12, step: 0.5, fmt: v => v ? `${v}px` : 'Off' },
  { key: 'close_radius', label: 'Bridge gaps', help: 'Joins broken pieces of the same colony.', min: 0, max: 16, step: 0.5, fmt: v => v ? `${v}px` : 'Off' },
  { key: 'smooth', label: 'Smooth outlines', help: 'Rounds jagged edges without changing area.', min: 0, max: 8, step: 0.5, fmt: v => v ? `${v}px` : 'Off' },
  { key: 'min_area_mm2', label: 'Smallest colony', help: 'Drops detections smaller than this area.', min: 0, max: 20, step: 0.1, fmt: v => `${v.toFixed(1)} mm²` },
  { key: 'rim_margin', label: 'Ignore dish rim', help: 'Excludes the rim band, where glare causes false hits.', min: 0, max: 0.2, step: 0.005, fmt: v => `${(v * 100).toFixed(1)}%` },
];

function Cleanup({ frame }: { frame?: Frame }) {
  const series = useStore(s => s.series)!;
  const p = series.params;
  const changed = (Object.keys(DEFAULT_PARAMS) as (keyof Params)[]).some(k => p[k] !== DEFAULT_PARAMS[k]);
  return (
    <div className="cleanup">
      <p className="muted small">Applies to every image in this session. Brush edits are kept on top.</p>
      {SLIDERS.map(s => (
        <label key={s.key} className="mz-slider" title={s.help}>
          <div className="mz-slider-head"><span>{s.label}</span><em>{s.fmt(p[s.key] as number)}</em></div>
          <input type="range" min={s.min} max={s.max} step={s.step} value={p[s.key] as number} onChange={e => setParams({ [s.key]: +e.target.value } as Partial<Params>)} />
          <small>{s.help}</small>
        </label>
      ))}
      <label className="switch"><input type="checkbox" checked={p.fill_holes} onChange={e => setParams({ fill_holes: e.target.checked })} /><i /><div><span>Fill colony holes</span><small>Pale centres and spore rings count as colony.</small></div></label>
      <label className="switch"><input type="checkbox" checked={p.keep_previous} onChange={e => setParams({ keep_previous: e.target.checked })} /><i /><div><span>Colonies never shrink</span><small>Keeps area found in the previous image, so glare or focus changes don't erase growth.</small></div></label>

      <h4>Dish &amp; Timing</h4>
      <label className="field"><span>Dish inner diameter</span><div className="unit"><input type="number" min={10} max={300} step={1} value={p.dish_mm} onChange={e => setParams({ dish_mm: +e.target.value || 90 })} /><em>mm</em></div></label>
      <div className="field"><span>Image times</span>
        <div className="seg"><button className={series.timing.mode === 'auto' ? 'on' : ''} onClick={() => setTiming({ ...series.timing, mode: 'auto' })}>Photo Dates</button>
          <button className={series.timing.mode === 'interval' ? 'on' : ''} onClick={() => setTiming({ ...series.timing, mode: 'interval' })}>Fixed Interval</button></div>
      </div>
      {series.timing.mode === 'interval' && <label className="field"><span>Every</span><div className="unit"><input type="number" min={1} value={series.timing.intervalMin} onChange={e => setTiming({ ...series.timing, intervalMin: Math.max(1, +e.target.value) })} /><em>min</em></div></label>}

      <div className="row wrap">
        <button className="sm" disabled={!changed} onClick={() => setParams({ ...DEFAULT_PARAMS, dish_mm: p.dish_mm })}>Reset Cleanup</button>
        <button className="sm" onClick={() => reclean()}>Re-run All</button>
      </div>
      {frame && <>
        <h4>This Image</h4>
        <div className="row wrap">
          <button className="sm" disabled={!frame.edited} onClick={() => saveEdits(frame.id, null)}><I.restore size={15} />Clear Brush Edits</button>
          <button className="sm danger-ghost" onClick={() => removeFrame(frame.id)}><I.trash size={15} />Remove Image</button>
        </div>
        <p className="muted small keys">Keys: B add · E erase · R restore · D dish · H pan · Space drag · [ ] brush · ⌘Z undo · ← → images</p>
      </>}
    </div>
  );
}

function Measure({ frame, hours, selected, onSelect }: { frame: Frame; hours: number; selected: number | null; onSelect: (n: number | null) => void }) {
  const r = frame.result;
  if (!r) return <p className="muted">{frame.status === 'error' ? frame.error : 'Measurements appear when the analysis finishes.'}</p>;
  return (
    <div className="measure">
      <div className="stats">
        <div><small>Coverage</small><b>{r.coverage_pct.toFixed(2)}<em>%</em></b></div>
        <div><small>Colonies</small><b>{r.colony_count}</b></div>
        <div><small>Colony area</small><b>{r.total_area_mm2.toFixed(1)}<em>mm²</em></b></div>
        <div><small>Elapsed</small><b>{fmtHours(hours)}</b></div>
      </div>
      <p className="muted small">{frame.name} · dish {frame.dish?.dish_source === 'manual' ? 'set by hand' : frame.dish?.dish_source === 'fallback' ? 'estimated' : 'found automatically'} · {(r.mm_per_px * 1000).toFixed(1)} µm/px
        {r.restored_px > 0 && <> · {Math.round(r.restored_px * r.mm_per_px ** 2 * 10) / 10} mm² kept from previous image</>}</p>
      <table className="table">
        <thead><tr><th>#</th><th>Area mm²</th><th>Diam. mm</th><th>Circ.</th></tr></thead>
        <tbody>
          {[...r.colonies].sort((a, b) => b.area_mm2 - a.area_mm2).map(c => (
            <tr key={c.id} className={selected === c.id ? 'on' : ''} onClick={() => onSelect(selected === c.id ? null : c.id)}>
              <td><span className="chip">{frame.tracks?.[c.id] ?? c.id}</span>{c.edited > 0.05 && <I.brush size={11} />}{frame.merged?.[c.id] && <small title="Grew into other colonies"> +{frame.merged[c.id].join(',')}</small>}</td>
              <td>{c.area_mm2.toFixed(2)}</td><td>{c.eq_diameter_mm.toFixed(2)}</td><td>{c.circularity.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** MoldEZ 4's Compare Selected, as a panel: growth between consecutive chosen images (all images when none are chosen). */
function Compare({ ids }: { ids?: string[] }) {
  const series = useStore(s => s.series)!;
  const c = useMemo(() => compareFrames(series, ids), [series, ids]);
  if (c.rows.length < 2) return <p className="muted">Analysed images appear here once there are two or more.</p>;
  return <div className="measure">
    <p className="muted small">{ids ? `${ids.length} chosen images.` : 'All images.'} ⌘-click images in the Images tab to compare only those.{ids && <> <button className="sm" onClick={() => setUI({ picked: [] })}>Compare All</button></>}</p>
    <div className="stats">
      <div><small>Time span</small><b>{fmtHours(c.span)}</b></div>
      <div><small>Area change</small><b>{c.total >= 0 ? '+' : ''}{c.total.toFixed(2)}<em>mm²</em></b></div>
      <div><small>Growth rate</small><b>{c.rate === null ? '—' : c.rate.toFixed(3)}<em>mm²/h</em></b></div>
      <div><small>Images</small><b>{c.rows.length}</b></div>
    </div>
    <table className="table">
      <thead><tr><th>From</th><th>To</th><th>Interval</th><th>Area change mm²</th><th>Coverage change</th><th>Rate mm²/h</th></tr></thead>
      <tbody>{c.steps.map((s, i) => <tr key={i}><td>{s.from}</td><td>{s.to}</td><td>{fmtHours(s.hours)}</td><td>{s.areaChange >= 0 ? '+' : ''}{s.areaChange.toFixed(3)}</td>
        <td>{s.coverageChange >= 0 ? '+' : ''}{s.coverageChange.toFixed(2)}%</td><td>{s.rate === null ? '—' : s.rate.toFixed(4)}</td></tr>)}</tbody>
    </table>
    {c.span === 0 && <p className="muted small">These images share one capture time, so rates can't be calculated. Set a fixed interval in Cleanup › Image times.</p>}
  </div>;
}
