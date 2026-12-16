import { useEffect, useMemo, useState } from 'react';
import { bridge, DEFAULT_PARAMS, Frame, Params } from './api';
import { Editor } from './Editor';
import { setUI, useUI } from './ui';
import { PanelTabs, restoreAuto } from './Shell';
import { AreaTrend, Breakdown, ChartCard } from './Viz';
import { I } from './icons';
import { ImportBar } from './App';
import { reclean, removeFrame, saveEdits, setParams, setTiming, timeline, useStore } from './store';
import { AU, fmtHours, fromL, LU, nA, nL, toA, toL } from './format';
import { compareFrames, Results } from './Results';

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
    <div className="rx-tabs-host"><PanelTabs tabs={[{ key: 'images', label: `Images · ${items.length}` }, { key: 'charts', label: 'Visualization', disabled: !items.some(t => t.frame.result) }, { key: 'measure', label: 'Measurements', disabled: !item }, { key: 'compare', label: picked.length > 1 ? `Compare · ${picked.length}` : 'Compare', disabled: items.length < 2 }]} /></div>
    <div className="rx-panel-body"><section className="panel mz">
      {tab === 'images' ? <div className="strip-row">{items.map(({ frame, hours }, i) => <Thumb key={frame.id} series={series.id} frame={frame} hours={hours} index={i} on={frame.id === current} picked={picked.includes(frame.id)} onClick={e => (e.metaKey || e.shiftKey) ? pick(frame.id) : setUI({ current: frame.id, selected: null })} />)}<ImportBar compact /></div>
        : tab === 'charts' ? <Visualization series={series.id} rows={items.filter(t => t.frame.result)} current={current} />
        : tab === 'compare' ? <Compare ids={picked.length > 1 ? picked : undefined} />
        : item ? <><Measure frame={item.frame} hours={item.hours} selected={selected} onSelect={n => setUI({ selected: n })} /><h3 className="mz-section">Whole Session</h3><Results /></> : null}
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
    <div role="button" tabIndex={0} className={'mz-shot' + (on ? ' on' : '') + (picked ? ' picked' : '')} onClick={onClick} onKeyDown={e => e.key === 'Enter' && onClick(e as any)} aria-current={on} aria-pressed={picked} title="Click to view · ⌘-click to choose for Compare">
      <div className="mz-shot-img">
        {url ? <img src={url} alt="" /> : <div className="mz-shot-empty" />}
        {ov && <div className="mz-shot-ov" style={{ WebkitMaskImage: `url("${ov}")`, maskImage: `url("${ov}")` }} />}
        {st !== 'ready' && <span className={'mz-shot-state ' + st}>{st === 'error' ? <I.alert size={14} /> : <i className="spinner" />}</span>}
        {picked && <span className="mz-shot-pick"><i className="fas fa-check" /></span>}
        {frame.edited && <span className="mz-shot-edit" title="Edited by hand"><I.brush size={10} /></span>}
      </div>
      <div className="mz-shot-meta">
        <b><span className="mz-shot-n">{index + 1}</span>{fmtHours(hours)}</b>
        {frame.result ? <><span className="mz-shot-cov">{frame.result.coverage_pct.toFixed(1)}<em>%</em></span><small>{frame.result.colony_count} {frame.result.colony_count === 1 ? 'colony' : 'colonies'}</small></>
          : <small>{st === 'error' ? 'Failed' : 'Analysing…'}</small>}
      </div>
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
        <div><small>Colony area</small><b>{nA(r.total_area_mm2)}<em>{AU()}</em></b></div>
        <div><small>Elapsed</small><b>{fmtHours(hours)}</b></div>
      </div>
      <p className="muted small">{frame.name} · dish {frame.dish?.dish_source === 'manual' ? 'set by hand' : frame.dish?.dish_source === 'fallback' ? 'estimated' : 'found automatically'} · {(r.mm_per_px * 1000).toFixed(1)} µm/px
        {r.restored_px > 0 && <> · {nA(r.restored_px * r.mm_per_px ** 2)} {AU()} kept from previous image</>}</p>
      <table className="table">
        <thead><tr><th>#</th><th>Area {AU()}</th><th>Diam. {LU()}</th><th>Circ.</th></tr></thead>
        <tbody>
          {[...r.colonies].sort((a, b) => b.area_mm2 - a.area_mm2).map(c => (
            <tr key={c.id} className={selected === c.id ? 'on' : ''} onClick={() => onSelect(selected === c.id ? null : c.id)}>
              <td><span className="chip">{frame.tracks?.[c.id] ?? c.id}</span>{c.edited > 0.05 && <I.brush size={11} />}{frame.merged?.[c.id] && <small title="Grew into other colonies"> +{frame.merged[c.id].join(',')}</small>}</td>
              <td>{nA(c.area_mm2, 2)}</td><td>{nL(c.eq_diameter_mm, 2)}</td><td>{c.circularity.toFixed(2)}</td>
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
      <div><small>Area change</small><b>{c.total >= 0 ? '+' : ''}{nA(c.total, 2)}<em>{AU()}</em></b></div>
      <div><small>Growth rate</small><b>{c.rate === null ? '–' : nA(c.rate, 3)}<em>{AU()}/h</em></b></div>
      <div><small>Images</small><b>{c.rows.length}</b></div>
    </div>
    <table className="table">
      <thead><tr><th>From</th><th>To</th><th>Interval</th><th>Area change {AU()}</th><th>Coverage change</th><th>Rate {AU()}/h</th></tr></thead>
      <tbody>{c.steps.map((s, i) => <tr key={i}><td>{s.from}</td><td>{s.to}</td><td>{fmtHours(s.hours)}</td><td>{s.areaChange >= 0 ? '+' : ''}{nA(s.areaChange, 3)}</td>
        <td>{s.coverageChange >= 0 ? '+' : ''}{s.coverageChange.toFixed(2)}%</td><td>{s.rate === null ? '–' : nA(s.rate, 4)}</td></tr>)}</tbody>
    </table>
    {c.span === 0 && <p className="muted small">These images share one capture time, so rates can't be calculated. Set a fixed interval in Cleanup › Image times.</p>}
  </div>;
}

function Visualization({ series, rows, current }: { series: string; rows: { frame: Frame; hours: number }[]; current: string | null }) {
  const name = useStore(s => s.series?.name) ?? 'MoldEZ';
  if (!rows.length) return <p className="muted">Analysed images appear here.</p>;
  const cur = rows.find(r => r.frame.id === current) ?? rows[rows.length - 1], n = rows.indexOf(cur) + 1, r = cur.frame.result!;
  return <div className="mz-vizstack">
    <ChartCard title="Area Breakdown" sub={`Image ${n} of ${rows.length} · ${fmtHours(cur.hours)}`} name={`${name} - area breakdown #${n}`}
      rows={() => { const dish = r.coverage_pct > 0 ? r.total_area_mm2 * 100 / r.coverage_pct : 0; return [['part', 'percent', `area_${LU()}2`], ['culture', r.coverage_pct.toFixed(3), nA(r.total_area_mm2, 3)], ['clean', (100 - r.coverage_pct).toFixed(3), nA(dish - r.total_area_mm2, 3)], ['dish', '100', nA(dish, 3)]]; }}>
      <Breakdown frame={cur.frame} size={210} detail />
    </ChartCard>
    <ChartCard title="Area Trend" sub={`Culture area, ${AU()} · ${rows.length} image${rows.length === 1 ? '' : 's'}`} name={`${name} - area trend`}
      rows={() => [['analysis', 'image', 'elapsed_h', `culture_area_${LU()}2`, 'coverage_pct', 'colonies'], ...rows.map((t, i) => [i + 1, t.frame.name, t.hours.toFixed(3), nA(t.frame.result!.total_area_mm2, 3), t.frame.result!.coverage_pct.toFixed(3), t.frame.result!.colony_count])]}>
      <AreaTrend series={series} rows={rows} current={cur.frame.id} height={340} />
    </ChartCard>
  </div>;
}
