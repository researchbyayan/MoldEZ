// Mark IV's data visualization: the area breakdown of one image and the culture-area trend across the session.
import { useEffect, useRef, useState } from 'react';
import { bridge, Frame } from './api';
import { setUI } from './ui';
import { AU, csv, fmtHours, nA, toA } from './format';

const PINK = '#e8005a', CLEAN = '#19c37d';

/** Culture vs clean dish area for one analysed image. */
export function Breakdown({ frame, size = 80, detail = false }: { frame: Frame; size?: number; detail?: boolean }) {
  const r = frame.result!; const cov = Math.min(100, r.coverage_pct);
  const dish = cov > 0 ? r.total_area_mm2 * 100 / cov : 0, clean = Math.max(0, dish - r.total_area_mm2);
  const R = 30, C = 2 * Math.PI * R;
  return <div className={'mz-donut' + (detail ? ' detail' : '')}>
    <svg viewBox="0 0 80 80" width={size} height={size} role="img" aria-label={`Culture ${cov.toFixed(1)} percent of the dish`}>
      <circle cx="40" cy="40" r={R} fill="none" stroke={CLEAN} strokeOpacity=".3" strokeWidth="11" />
      <circle className="mz-donut-arc" cx="40" cy="40" r={R} fill="none" stroke={PINK} strokeWidth="11" strokeDasharray={`${C * cov / 100} ${C}`} transform="rotate(-90 40 40)" />
      <text x="40" y={detail ? 41 : 44} textAnchor="middle" fontSize={detail ? 12 : 13} fontWeight="700" fill="currentColor">{cov.toFixed(detail ? 1 : 0)}%</text>
      {detail && <text x="40" y="52" textAnchor="middle" fontSize="6.5" fill="currentColor" fillOpacity=".55">culture</text>}
    </svg>
    <ul>
      <li><i style={{ background: PINK }} />Culture<b>{cov.toFixed(1)}%</b>{detail && <small>{nA(r.total_area_mm2)} {AU()}</small>}</li>
      <li><i style={{ background: CLEAN, opacity: .55 }} />Clean<b>{(100 - cov).toFixed(1)}%</b>{detail && <small>{nA(clean)} {AU()}</small>}</li>
      {detail && <li className="sum">Dish<b>{nA(dish)} {AU()}</b><small>{r.colony_count} {r.colony_count === 1 ? 'colony' : 'colonies'}</small></li>}
    </ul>
  </div>;
}

type Row = { frame: Frame; hours: number };
/** Culture area per analysed image, with a hover card (photo + numbers) on every point; click jumps to that image. */
export function AreaTrend({ series, rows, current, height = 230 }: { series: string; rows: Row[]; current: string | null; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, []);
  const [hover, setHover] = useState<number | null>(null);
  const [thumb, setThumb] = useState<Record<string, string>>({});
  useEffect(() => { rows.forEach(r => { if (!thumb[r.frame.id]) Promise.all([bridge().fileUrl({ series, frame: r.frame.id, name: 'crop.jpg' }), bridge().fileUrl({ series, frame: r.frame.id, name: 'overlay.png' })]).then(([c, o]) => setThumb(t => ({ ...t, [r.frame.id]: c, [r.frame.id + ':ov']: o + '?r=' + r.frame.rev }))); }); }, [rows.length, series]);
  const H = height, pad = { l: 56, r: 24, t: 20, b: 40 };
  const areas = rows.map(r => toA(r.frame.result!.total_area_mm2));
  const top = nice(Math.max(...areas, 1) * 1.1), ticks = [0, .25, .5, .75, 1].map(k => top * k);
  const x = (i: number) => pad.l + (rows.length > 1 ? i / (rows.length - 1) : .5) * (w - pad.l - pad.r);
  const y = (v: number) => H - pad.b - v / top * (H - pad.t - pad.b);
  const line = areas.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' ');
  const h = hover !== null ? rows[hover] : null;
  return <div className="mz-trend-box" ref={box} onMouseLeave={() => setHover(null)}>
    <svg width={w} height={H} role="img" aria-label="Culture area per image">
      <defs><linearGradient id="mz-trend-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={PINK} stopOpacity=".22" /><stop offset="1" stopColor={PINK} stopOpacity="0" /></linearGradient></defs>
      {ticks.map(t => <g key={t}><line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={t ? .08 : .25} />
        <text x={pad.l - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize="10.5" fill="currentColor" fillOpacity=".55">{+t.toFixed(2)}</text></g>)}
      <text x={pad.l - 8} y={8} textAnchor="end" fontSize="10.5" fill="currentColor" fillOpacity=".55">{AU()}</text>
      {rows.map((r, i) => <text key={i} x={x(i)} y={H - pad.b + 18} textAnchor="middle" fontSize="10.5" fill="currentColor" fillOpacity={i === hover ? .9 : .55}>#{i + 1}</text>)}
      <text x={w - pad.r} y={H - 3} textAnchor="end" fontSize="10.5" fill="currentColor" fillOpacity=".55">Analysis #</text>
      {rows.length > 1 && <path d={`${line} L${x(rows.length - 1)} ${y(0)} L${x(0)} ${y(0)}Z`} fill="url(#mz-trend-fill)" />}
      {rows.length > 1 && <path d={line} fill="none" stroke={PINK} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />}
      {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="currentColor" strokeOpacity=".2" strokeDasharray="3 3" />}
      {areas.map((v, i) => { const cur = rows[i].frame.id === current, on = i === hover;
        return <g key={i} style={{ cursor: 'pointer' }} onMouseEnter={() => setHover(i)} onClick={() => setUI({ current: rows[i].frame.id, selected: null })}>
          <circle cx={x(i)} cy={y(v)} r="14" fill="transparent" />
          <circle cx={x(i)} cy={y(v)} r={on ? 7 : cur ? 6 : 4.5} fill={cur || on ? PINK : '#fff'} stroke={PINK} strokeWidth="2.2" />
        </g>; })}
    </svg>
    {h && <div className="mz-trend-tip" style={{ left: x(hover!) + 16 + 220 > w ? x(hover!) - 16 - 220 : x(hover!) + 16, top: Math.min(Math.max(0, y(areas[hover!]) - 60), H - 130) }}>
      {thumb[h.frame.id] && <span className="mz-trend-thumb"><img src={thumb[h.frame.id]} alt="" />{thumb[h.frame.id + ':ov'] && <span className="mz-shot-ov" style={{ WebkitMaskImage: `url("${thumb[h.frame.id + ':ov']}")`, maskImage: `url("${thumb[h.frame.id + ':ov']}")` }} />}</span>}
      <div><b>#{hover! + 1} · {fmtHours(h.hours)}</b><span>{h.frame.name}</span>
        <dl><dt>Culture</dt><dd>{nA(h.frame.result!.total_area_mm2)} {AU()}</dd><dt>Coverage</dt><dd>{h.frame.result!.coverage_pct.toFixed(1)}%</dd><dt>Colonies</dt><dd>{h.frame.result!.colony_count}</dd>
          {hover! > 0 && <><dt>Change</dt><dd>{(areas[hover!] - areas[hover! - 1] >= 0 ? '+' : '') + (areas[hover!] - areas[hover! - 1]).toFixed(2)} {AU()}</dd></>}</dl></div>
    </div>}
  </div>;
}
function nice(v: number) { const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }

/** A titled chart card with download buttons (PNG of the chart, CSV of its numbers) at top right. */
export function ChartCard({ title, sub, name, rows, children }: { title: string; sub?: string; name: string; rows: () => unknown[][]; children: React.ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => { if (!menu) return; const off = (e: MouseEvent) => { if (!(e.target as Element).closest?.('.mz-viz-actions')) setMenu(false); }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off); }, [menu]);
  const png = async () => {
    const svg = body.current?.querySelector('svg'); if (!svg) return;
    const { svgToPng } = await import('./Results');
    const r = svg.getBoundingClientRect(); const url = await svgToPng(svg, Math.round(r.width), Math.round(r.height));
    const data = await (await fetch(url)).arrayBuffer();
    const p = await bridge().saveFile({ name: `${name}.png`, data, filters: [{ name: 'PNG image', extensions: ['png'] }] }); if (p) bridge().reveal(p);
  };
  const data = async () => { const p = await bridge().saveFile({ name: `${name}.csv`, data: csv(rows()), filters: [{ name: 'CSV', extensions: ['csv'] }] }); if (p) bridge().reveal(p); };
  return <section className="mz-vizcard">
    <header><div><h4>{title}</h4>{sub && <small>{sub}</small>}</div>
      <div className="mz-viz-actions">
        <button type="button" className={'mz-dl' + (menu ? ' on' : '')} title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(m => !m)}><i className="fas fa-download" /></button>
        {menu && <div className="mz-dl-menu" role="menu" onMouseLeave={() => setMenu(false)}>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); png(); }}><i className="fas fa-image" />Chart image <small>PNG</small></button>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); data(); }}><i className="fas fa-table" />Data <small>CSV</small></button>
        </div>}
      </div></header>
    <div ref={body} className="mz-vizcard-body">{children}</div>
  </section>;
}
