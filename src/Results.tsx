import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { bridge, Series } from './api';
import { I } from './icons';
import { timeline, useStore, setError, setTiming } from './store';
import { AU, csv, fmtHours, LU, nA, nL, slope, toA, toL } from './format';

export const PALETTE = ['#2f7ed8', '#e8005a', '#14a36b', '#f08c00', '#7c4ddb', '#0aa3c2', '#d6336c', '#5c940d', '#c2410c', '#475569'];
type Metric = 'coverage' | 'area' | 'count' | 'colony_area' | 'colony_radius';
const METRICS: { key: Metric; label: string; unit: () => string }[] = [
  { key: 'coverage', label: 'Coverage', unit: () => '%' }, { key: 'area', label: 'Total Area', unit: AU }, { key: 'count', label: 'Colony Count', unit: () => '' },
  { key: 'colony_area', label: 'Area Per Colony', unit: AU }, { key: 'colony_radius', label: 'Radius Per Colony', unit: LU },
];

export type TrackStat = { track: number; points: { h: number; area: number; radius: number }[]; first: number; last: number; areaRate: number | null; radialRate: number | null; final: number };

export function analyse(series: Series) {
  const rows = timeline(series).filter(t => t.frame.result);
  const tracks = new Map<number, TrackStat>();
  for (const { frame, hours } of rows) {
    for (const c of frame.result!.colonies) {
      const t = frame.tracks?.[c.id] ?? c.id;
      if (!tracks.has(t)) tracks.set(t, { track: t, points: [], first: hours, last: hours, areaRate: null, radialRate: null, final: 0 });
      const s = tracks.get(t)!;
      // Track stats are in display units (mm or cm, set in Settings).
      s.points.push({ h: hours, area: toA(c.area_mm2), radius: toL(c.eq_diameter_mm / 2) }); s.last = hours; s.final = toA(c.area_mm2);
    }
  }
  for (const s of tracks.values()) {
    const xs = s.points.map(p => p.h);
    const a = slope(xs, s.points.map(p => p.area)), r = slope(xs, s.points.map(p => p.radius));
    s.areaRate = a === null ? null : a * 24; s.radialRate = r === null ? null : r * 24;
  }
  return { rows, tracks: [...tracks.values()].sort((a, b) => b.final - a.final) };
}

export async function exportCsv(series: Series, kind: 'images' | 'colonies') {
  const { rows } = analyse(series);
    const l = LU(), a = l + '2';
    const data = kind === 'images'
      ? csv([['image', 'time', 'elapsed_h', 'coverage_pct', 'colony_count', `total_area_${a}`, `dish_area_${a}`, 'dish', 'edited'],
        ...rows.map(r => [r.frame.name, new Date(r.frame.time).toISOString(), r.hours.toFixed(3), r.frame.result!.coverage_pct, r.frame.result!.colony_count, +toA(r.frame.result!.total_area_mm2).toFixed(6), +toA(r.frame.result!.dish_area_mm2).toFixed(6), r.frame.dish?.dish_source, r.frame.edited ? 'yes' : 'no'])])
      : csv([['image', 'elapsed_h', 'colony', `area_${a}`, `eq_diameter_${l}`, `max_radius_${l}`, `perimeter_${l}`, 'circularity', `centroid_x_${l}`, `centroid_y_${l}`, 'hand_edited_fraction', 'merged_with'],
        ...rows.flatMap(r => r.frame.result!.colonies.map(c => [r.frame.name, r.hours.toFixed(3), r.frame.tracks?.[c.id] ?? c.id, +toA(c.area_mm2).toFixed(6), +toL(c.eq_diameter_mm).toFixed(5), +toL(c.max_radius_mm).toFixed(5), +toL(c.perimeter_mm).toFixed(5), c.circularity,
          toL((c.cx - (r.frame.dish?.dish_crop.x ?? 512)) * r.frame.result!.mm_per_px).toFixed(4), toL((c.cy - (r.frame.dish?.dish_crop.y ?? 512)) * r.frame.result!.mm_per_px).toFixed(4), c.edited, (r.frame.merged?.[c.id] || []).join(' ')]))]);
    const p = await bridge().saveFile({ name: `${series.name} - ${kind}.csv`, data, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (p) bridge().reveal(p);
}

/** Ribbon "PDF Report": Results is shown first (it owns the chart), then builds the report. */
export function requestPdf() { setTimeout(() => window.dispatchEvent(new Event('moldez-pdf')), 120); }

/** MoldEZ 4's "Compare Selected": growth between consecutive chosen images (time, area change, rate). */
export function compareFrames(series: Series, ids?: string[]) {
  const rows = timeline(series).filter(t => t.frame.result && (!ids || ids.includes(t.frame.id)));
  const steps = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i], dt = Math.max(0, b.hours - a.hours), da = b.frame.result!.total_area_mm2 - a.frame.result!.total_area_mm2;
    steps.push({ from: a.frame.name, to: b.frame.name, hours: dt, areaChange: da, rate: dt > 0 ? da / dt : null,
      coverageChange: b.frame.result!.coverage_pct - a.frame.result!.coverage_pct });
  }
  const first = rows[0], last = rows[rows.length - 1];
  const span = rows.length > 1 ? last.hours - first.hours : 0;
  const total = rows.length > 1 ? last.frame.result!.total_area_mm2 - first.frame.result!.total_area_mm2 : 0;
  return { rows, steps, span, total, rate: span > 0 ? total / span : null };
}

export async function exportText(series: Series) {
  const { rows, steps, span, total, rate } = compareFrames(series);
  const f = (n: number, d = 2) => n.toFixed(d);
  let out = `MoldEZ results\nSession: ${series.name}\nExported: ${new Date().toLocaleString()}\nDish diameter: ${nL(series.params.dish_mm)} ${LU()}\n\n=== IMAGES ===\n\n`;
  for (const r of rows) { const x = r.frame.result!;
    out += `${r.frame.name}\n  Time: ${new Date(r.frame.time).toLocaleString()} (${fmtHours(r.hours)})\n  Coverage: ${f(x.coverage_pct)}%\n  Colonies: ${x.colony_count}\n  Colony area: ${nA(x.total_area_mm2, 3)} ${AU()}\n  Dish area: ${nA(x.dish_area_mm2, 1)} ${AU()}\n\n`; }
  if (steps.length) {
    out += `=== GROWTH BETWEEN IMAGES ===\n\n`;
    for (const s of steps) out += `From ${s.from} -> ${s.to}:\n  Time interval: ${f(s.hours)} hours\n  Area change: ${nA(s.areaChange, 3)} ${AU()}\n  Growth rate: ${s.rate === null ? '—' : nA(s.rate, 4) + ' ' + AU() + '/hour'}\n\n`;
    out += `Overall: ${nA(total, 3)} ${AU()} over ${f(span)} hours${rate === null ? '' : ` (${nA(rate, 4)} ${AU()}/hour)`}\n`;
  }
  const p = await bridge().saveFile({ name: `${series.name} - results.txt`, data: out, filters: [{ name: 'Text', extensions: ['txt'] }] });
  if (p) bridge().reveal(p);
}

export function Results() {
  const series = useStore(s => s.series)!;
  const [metric, setMetric] = useState<Metric>('coverage');
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const { rows, tracks } = useMemo(() => analyse(series), [series]);
  const shownTracks = tracks.slice(0, 10);

  const lines = useMemo(() => {
    if (metric === 'colony_area' || metric === 'colony_radius')
      return shownTracks.map((t, i) => ({ name: `Colony ${t.track}`, color: PALETTE[i % PALETTE.length], pts: t.points.map(p => ({ x: p.h, y: metric === 'colony_area' ? p.area : p.radius })) }));
    const pick = (r: NonNullable<typeof rows[0]['frame']['result']>) => metric === 'coverage' ? r.coverage_pct : metric === 'area' ? toA(r.total_area_mm2) : r.colony_count;
    return [{ name: METRICS.find(m => m.key === metric)!.label, color: '#3f6b4a', pts: rows.map(r => ({ x: r.hours, y: pick(r.frame.result!) })) }];
  }, [metric, rows, shownTracks]);

  const first = rows[0]?.frame.result, last = rows[rows.length - 1]?.frame.result;
  const span = rows.length ? rows[rows.length - 1].hours : 0;
  const covRate = rows.length > 1 ? slope(rows.map(r => r.hours), rows.map(r => r.frame.result!.coverage_pct)) : null;

  useEffect(() => { const on = () => exportPdf(series, svg.current).catch(e => setError(e.message)); window.addEventListener('moldez-pdf', on); return () => window.removeEventListener('moldez-pdf', on); }, [series]);

  if (!rows.length) return <div className="center-pane"><div className="empty"><I.chart size={34} /><h2>No results yet</h2><p className="muted">Add images in Review &amp; Edit. Growth curves appear once they are analysed.</p></div></div>;

  return (
    <div className="mz-results">
      <div className="kpis">
        <Kpi label="Images" value={String(rows.length)} sub={fmtHours(span) + ' span'} />
        <Kpi label="Final coverage" value={last!.coverage_pct.toFixed(1) + '%'} sub={`from ${first!.coverage_pct.toFixed(1)}%`} />
        <Kpi label="Coverage growth" value={covRate === null ? '—' : (covRate * 24).toFixed(2) + '%'} sub="per day" />
        <Kpi label="Colonies tracked" value={String(tracks.length)} sub={`${last!.colony_count} in last image`} />
        <Kpi label="Fastest radial growth" value={tracks.some(t => t.radialRate !== null) ? Math.max(...tracks.map(t => t.radialRate ?? -Infinity)).toFixed(2) : '—'} sub={`${LU()} per day`} />
      </div>

      {rows.length > 1 && span === 0 && <div className="notice"><I.alert size={16} /><span>These images all have the same capture time, so growth rates can't be calculated. Set the time between photos.</span>
        <button className="sm" onClick={() => setTiming({ mode: 'interval', intervalMin: series.timing.intervalMin })}>Use Fixed Interval ({series.timing.intervalMin} min)</button></div>}
      <section className="panel chart-panel">
        <div className="panel-head">
          <div className="seg">{METRICS.map(m => <button key={m.key} className={metric === m.key ? 'on' : ''} onClick={() => setMetric(m.key)}>{m.label}</button>)}</div>
        </div>
        <Chart ref={svg} lines={lines} unit={METRICS.find(m => m.key === metric)!.unit()} hover={hover} setHover={setHover} />
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Colony Growth</h3><span className="muted small">Rates are least-squares fits over every image where the colony appears.</span></div>
        <table className="table wide">
          <thead><tr><th>Colony</th><th>First seen</th><th>Last seen</th><th>Images</th><th>Final area {AU()}</th><th>Area growth {AU()}/day</th><th>Radial growth {LU()}/day</th></tr></thead>
          <tbody>{tracks.map((t, i) => (
            <tr key={t.track}><td><span className="chip" style={i < 10 && (metric === 'colony_area' || metric === 'colony_radius') ? { background: PALETTE[i], color: '#fff' } : {}}>{t.track}</span></td>
              <td>{fmtHours(t.first)}</td><td>{fmtHours(t.last)}</td><td>{t.points.length}</td><td>{t.final.toFixed(2)}</td>
              <td>{t.areaRate === null ? '—' : t.areaRate.toFixed(2)}</td><td>{t.radialRate === null ? '—' : t.radialRate.toFixed(3)}</td></tr>))}</tbody>
        </table>
      </section>
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="kpi panel"><small>{label}</small><b>{value}</b><span>{sub}</span></div>;
}

type Line = { name: string; color: string; pts: { x: number; y: number }[] };
function niceTicks(max: number, n = 5) {
  if (max <= 0) return [0, 1];
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw)!;
  const out = []; for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(10));
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

export const Chart = forwardRef<SVGSVGElement, { lines: Line[]; unit: string; hover: number | null; setHover: (h: number | null) => void; width?: number; height?: number }>(
  function Chart({ lines, unit, hover, setHover, width: fixedWidth, height = 320 }, ref) {
    const box = useRef<HTMLDivElement>(null);
    const [measured, setMeasured] = useState(900);
    useEffect(() => { const el = box.current; if (!el || fixedWidth) return; const ro = new ResizeObserver(() => setMeasured(Math.max(320, el.clientWidth - 28))); ro.observe(el); return () => ro.disconnect(); }, [fixedWidth]);
    const width = fixedWidth ?? measured;
    const pad = { l: 56, r: 18, t: 30, b: 38 };
    const xmax = Math.max(1, ...lines.flatMap(l => l.pts.map(p => p.x)));
    const yt = niceTicks(Math.max(0, ...lines.flatMap(l => l.pts.map(p => p.y))));
    const ymax = yt[yt.length - 1] || 1;
    // Long sessions read better in days; ticks are drawn in the display unit, positions stay in hours.
    const days = xmax > 72, k = days ? 24 : 1;
    const xt = niceTicks(xmax / k, 6).map(v => v * k);
    const xs = (x: number) => pad.l + x / (xt[xt.length - 1] || 1) * (width - pad.l - pad.r);
    const ys = (y: number) => height - pad.b - y / ymax * (height - pad.t - pad.b);
    const allX = [...new Set(lines.flatMap(l => l.pts.map(p => p.x)))].sort((a, b) => a - b);
    const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width * width;
      let best: number | null = null, bd = Infinity;
      for (const v of allX) { const d = Math.abs(xs(v) - x); if (d < bd) { bd = d; best = v; } }
      setHover(bd < 40 ? best : null);
    };
    return (
      <div className="chart" ref={box}>
        <svg ref={ref} width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="Growth chart" fontFamily="Lexend, 'Segoe UI', system-ui, sans-serif">
          {yt.map(v => <g key={'y' + v}><line x1={pad.l} x2={width - pad.r} y1={ys(v)} y2={ys(v)} stroke="currentColor" strokeOpacity={v === 0 ? 0.25 : 0.08} />
            <text x={pad.l - 8} y={ys(v)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill="currentColor" fillOpacity={0.55}>{v}</text></g>)}
          {xt.map(v => <text key={'x' + v} x={xs(v)} y={height - pad.b + 18} textAnchor="middle" fontSize={11} fill="currentColor" fillOpacity={0.55}>{+(v / k).toFixed(2)}</text>)}
          <text x={width - pad.r} y={height - 4} textAnchor="end" fontSize={11} fill="currentColor" fillOpacity={0.55}>{days ? 'days' : 'hours'}</text>
          {unit && <text x={pad.l - 8} y={12} textAnchor="end" fontSize={11} fill="currentColor" fillOpacity={0.55}>{unit}</text>}
          {hover !== null && <line x1={xs(hover)} x2={xs(hover)} y1={pad.t} y2={height - pad.b} stroke="currentColor" strokeOpacity={0.25} />}
          {lines.map(l => <g key={l.name}>
            <polyline points={l.pts.map(p => `${xs(p.x)},${ys(p.y)}`).join(' ')} fill="none" stroke={l.color} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
            {l.pts.map(p => <circle key={p.x} cx={xs(p.x)} cy={ys(p.y)} r={p.x === hover ? 4.5 : l.pts.length > 40 ? 0 : 2.8} fill={l.color} stroke="var(--surface, #fff)" strokeWidth={1.2} />)}
          </g>)}
        </svg>
        {hover !== null && <div className="tip" style={{ left: `${xs(hover) / width * 100}%` }}>
          <b>{fmtHours(hover)}</b>
          {lines.map(l => { const p = l.pts.find(q => q.x === hover); return p ? <div key={l.name}><i style={{ background: l.color }} />{l.name}: {+p.y.toFixed(3)} {unit}</div> : null; })}
        </div>}
        {lines.length > 1 && <div className="legend">{lines.map(l => <span key={l.name}><i style={{ background: l.color }} />{l.name}</span>)}</div>}
      </div>
    );
  });

// ---------- PDF report ----------
export async function svgToPng(svg: SVGSVGElement, w: number, h: number): Promise<string> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('width', String(w)); clone.setAttribute('height', String(h)); clone.setAttribute('color', '#222');
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
  const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement('canvas'); c.width = w * 2; c.height = h * 2;
  const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return c.toDataURL('image/png');
}
async function framePng(series: string, frame: string): Promise<string> {
  const load = async (name: string) => { const u = await bridge().fileUrl({ series, frame, name }); return new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u + '?r=' + Date.now(); }); };
  const [crop, ov] = await Promise.all([load('crop.jpg'), load('overlay.png')]);
  const c = document.createElement('canvas'); c.width = c.height = 600; const x = c.getContext('2d')!;
  x.drawImage(crop, 0, 0, 600, 600);
  const t = document.createElement('canvas'); t.width = t.height = 600; const tx = t.getContext('2d')!;
  tx.drawImage(ov, 0, 0, 600, 600); tx.globalCompositeOperation = 'source-in'; tx.fillStyle = 'rgb(25,195,125)'; tx.fillRect(0, 0, 600, 600);
  x.globalAlpha = 0.6; x.drawImage(t, 0, 0);
  return c.toDataURL('image/jpeg', 0.88);
}

async function exportPdf(series: Series, chart: SVGSVGElement | null) {
  const J = window.jspdf?.jsPDF; if (!J) throw new Error('PDF library missing');
  const { rows, tracks } = analyse(series);
  const doc = new J({ unit: 'mm', format: 'a4' });
  const W = 210, M = 16;
  doc.setFillColor(232, 0, 90); doc.rect(0, 0, W, 4, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text('MoldEZ Growth Report', M, 20);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(90);
  doc.text(`${series.name} · ${rows.length} images · generated ${new Date().toLocaleString()}`, M, 27);
  const p = series.params;
  doc.text(`Dish ${nL(p.dish_mm)} ${LU()} · sensitivity ${Math.round(p.sensitivity * 100)}% · speck removal ${p.open_radius}px · gap bridging ${p.close_radius}px · min colony ${nA(p.min_area_mm2, 2)} ${AU()}${p.keep_previous ? ' · never-shrink on' : ''}`, M, 32, { maxWidth: W - 2 * M });
  doc.setTextColor(20);
  const last = rows[rows.length - 1].frame.result!, first = rows[0].frame.result!;
  const kp = [['Final coverage', `${last.coverage_pct.toFixed(2)} %`], ['Initial coverage', `${first.coverage_pct.toFixed(2)} %`], ['Colonies tracked', String(tracks.length)], ['Time span', fmtHours(rows[rows.length - 1].hours)]];
  kp.forEach(([k, v], i) => { const x = M + i * 45; doc.setFontSize(8); doc.setTextColor(110); doc.text(k.toUpperCase(), x, 42); doc.setFontSize(14); doc.setTextColor(20); doc.text(v, x, 49); });
  let y = 56;
  if (chart) { const cw = chart.viewBox.baseVal.width || 900, ch = chart.viewBox.baseVal.height || 320; const png = await svgToPng(chart, cw, ch); const hh = (W - 2 * M) * ch / cw; doc.addImage(png, 'PNG', M, y, W - 2 * M, hh); y += hh + 6; }
  const a = await framePng(series.id, rows[0].frame.id), b = await framePng(series.id, rows[rows.length - 1].frame.id);
  const s = (W - 2 * M - 6) / 2;
  doc.addImage(a, 'JPEG', M, y, s, s); doc.addImage(b, 'JPEG', M + s + 6, y, s, s);
  doc.setFontSize(9); doc.text(`First image · ${fmtHours(rows[0].hours)}`, M, y + s + 5); doc.text(`Last image · ${fmtHours(rows[rows.length - 1].hours)}`, M + s + 6, y + s + 5);
  doc.addPage(); y = 18;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text('Colony Growth', M, y); y += 8;
  const head = ['Colony', 'First seen', 'Last seen', 'Images', `Final ${AU()}`, `${AU()}/day`, `Radial ${LU()}/day`], cx = [M, M + 20, M + 45, M + 70, M + 90, M + 118, M + 146];
  const row = (cells: string[], bold = false) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(9); cells.forEach((c, i) => doc.text(c, cx[i], y)); y += 6; if (y > 280) { doc.addPage(); y = 18; } };
  row(head, true);
  tracks.forEach(t => row([String(t.track), fmtHours(t.first), fmtHours(t.last), String(t.points.length), t.final.toFixed(2), t.areaRate?.toFixed(2) ?? '—', t.radialRate?.toFixed(3) ?? '—']));
  y += 6; doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text('Images', M, y); y += 8;
  const cx2 = [M, M + 80, M + 105, M + 130, M + 155]; const row2 = (cells: string[], bold = false) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(9); cells.forEach((c, i) => doc.text(c, cx2[i], y, { maxWidth: i === 0 ? 76 : 24 })); y += 6; if (y > 280) { doc.addPage(); y = 18; } };
  row2(['Image', 'Elapsed', 'Coverage %', 'Colonies', `Area ${AU()}`], true);
  rows.forEach(r => row2([r.frame.name, fmtHours(r.hours), r.frame.result!.coverage_pct.toFixed(2), String(r.frame.result!.colony_count), nA(r.frame.result!.total_area_mm2)]));
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140); doc.text(`MoldEZ · Truman State University · page ${i} of ${n}`, M, 290); }
  const out = doc.output('arraybuffer') as ArrayBuffer;
  const path = await bridge().saveFile({ name: `${series.name} - MoldEZ report.pdf`, data: out, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (path) bridge().reveal(path);
}
