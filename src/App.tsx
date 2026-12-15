import { setUnit, useUnit } from './format';
import { useEffect, useRef, useState } from 'react';
import LiquidGlass from 'vitrio';
import { bridge } from './api';
import { I } from './icons';
import { addSources, newSeries, openSeries, setError, useStore, addFrameRecord } from './store';
import { ReviewPanels, ReviewStage } from './Review';
import { Shell } from './Shell';
import { getUI, Page, setUI, useUI } from './ui';
import { WorkScrollbar } from './WorkScrollbar';
import { useDialogFocus } from './useDialogFocus';
import { Results } from './Results';
import { Live } from './Live';


type Theme = 'system' | 'light' | 'dark';
const pref = (k: string, d: string) => { try { return localStorage.getItem('moldez.' + k) || d; } catch { return d; } };
const savePref = (k: string, v: string) => { try { localStorage.setItem('moldez.' + k, v); } catch {} };

/** Workspace glass, as in WormEZ: a liquid-glass lens over soft coloured lights behind the window. */
function WorkspaceGlass({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled || window.matchMedia('(prefers-reduced-transparency: reduce)').matches) return;
    const scene = document.createElement('div'); scene.className = 'vitrio-scene'; scene.setAttribute('aria-hidden', 'true');
    scene.innerHTML = '<span class="glass-light one"></span><span class="glass-light two"></span><span class="glass-light three"></span><span class="glass-streaks"></span>';
    document.body.appendChild(scene);
    const glass = new LiquidGlass({ background: scene, draggable: false, zIndex: 90, scale: 14, depth: 9, curvature: 1.7, chroma: .06, blur: 6, glow: .6, edge: 1, tint: 0 });
    for (const layer of ['.lqg-lens', '.lqg-glass']) { const all = document.querySelectorAll<HTMLElement>(layer); all[all.length - 1]?.setAttribute('data-surface', 'wormez-window'); }
    const align = () => { glass.set({ width: window.innerWidth, height: window.innerHeight, radius: 12 }); glass.moveTo(0, 0); };
    align(); window.addEventListener('resize', align);
    return () => { window.removeEventListener('resize', align); glass.destroy(); scene.remove(); };
  }, [enabled]);
  return null;
}

export function App() {
  const series = useStore(s => s.series);
  const error = useStore(s => s.error);
  const page = useUI(u => u.page), naming = useUI(u => u.naming);
  const [settings, setSettings] = useState(false);
  const [video, setVideo] = useState<string | null>(null);
  const [bootError, setBootError] = useState('');
  const [theme, setTheme] = useState<Theme>(() => { const t = pref('theme', 'light'); return t === 'light' || t === 'dark' ? t : 'system'; });
  const [glass, setGlass] = useState(() => pref('glass', 'on') !== 'off');

  useEffect(() => { const r = document.documentElement; if (theme === 'system') r.removeAttribute('data-theme'); else r.dataset.theme = theme; savePref('theme', theme); }, [theme]);
  useEffect(() => { document.documentElement.dataset.glass = glass ? 'on' : 'off'; savePref('glass', glass ? 'on' : 'off'); }, [glass]);
  useEffect(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('ui-booting')));
    const on = () => setBootError((window as any).__bootError || '');
    window.addEventListener('moldez-ready', on); return () => window.removeEventListener('moldez-ready', on);
  }, []);
  useEffect(() => { if (!series) setUI({ page: 'home' }); else if (getUI().page === 'home') setUI({ page: 'review' }); }, [series?.id]);

  useEffect(() => { setError(''); }, [page]);
  const pickVideo = async () => { const p = await bridge().pick('video'); if (p[0]) setVideo(p[0]); };
  const view = !series || page === 'home' ? <Home /> : page === 'results' ? <div className="page"><Results /></div> : page === 'live' ? <div className="page"><Live /></div> : <ReviewStage />;
  const unit = useUnit();
  return <>
    <WorkScrollbar /><WorkspaceGlass enabled={glass} />
    <Shell key={unit} onSettings={() => setSettings(true)} onVideo={pickVideo} panels={series && page === 'review' ? <ReviewPanels /> : undefined}>
      {(error || bootError) && <div className="mz-alert" role="alert"><i className="fas fa-exclamation-circle" aria-hidden="true" /><span>{bootError || error}</span>
        {!bootError && <button type="button" className="btn ghost" onClick={() => setError('')}>Dismiss</button>}</div>}
      {view}
    </Shell>
    {video && series && <VideoDialog path={video} series={series.id} close={() => setVideo(null)} />}
    {naming && <NameDialog next={naming} close={() => setUI({ naming: false })} />}
    {settings && <Settings theme={theme} setTheme={setTheme} glass={glass} setGlass={setGlass} close={() => setSettings(false)} />}
  </>;
}

function Home() {
  const [list, setList] = useState<{ id: string; name: string; frames: number; updated: number }[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirmMany, setConfirmMany] = useState(false);
  const toggle = (id: string) => { setConfirmMany(false); setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  const stopSelecting = () => { setSelecting(false); setPicked(new Set()); setConfirmMany(false); };
  const [editing, setEditing] = useState<string | null>(null);
  const renameTo = async (id: string, name: string) => {
    setEditing(null); name = name.trim(); if (!name) return;
    const st = await bridge().loadSeries({ series: id }); await bridge().saveSeries({ series: id, state: { ...st, name } }); load();
  };
  const duplicate = async (x: { id: string; name: string }) => { await bridge().duplicateSeries({ series: x.id, name: `${x.name} copy` }); load(); };
  const removePicked = async () => { for (const id of picked) await bridge().deleteSeries({ series: id }).catch(() => {}); stopSelecting(); load(); };
  const load = () => bridge().listSeries().then(setList).catch(() => {});
  useEffect(() => { load(); }, []);
  const create = () => setUI({ naming: 'review' });
  return (
    <section className="panel stage"><div className="home-list">
      <section className="hero">
        <HeroShow create={create} live={() => setUI({ naming: 'live' })} />
      </section>
      <div className="recent-head">
        <h2 className="section">Recent Sessions{list.length > 0 && <span className="count">{list.length}</span>}</h2>
        {list.length > 0 && (selecting
          ? <div className="row">
              <span className="muted small">{picked.size} selected</span>
              <button className="sm" onClick={() => setPicked(picked.size === list.length ? new Set() : new Set(list.map(s => s.id)))}>{picked.size === list.length ? 'Select None' : 'Select All'}</button>
              {confirmMany
                ? <button className="danger sm" onClick={removePicked}>Delete {picked.size} Permanently</button>
                : <button className="sm danger-ghost" disabled={!picked.size} onClick={() => setConfirmMany(true)}><I.trash size={15} />Delete</button>}
              <button className="sm" onClick={stopSelecting}>Done</button>
            </div>
          : <button className="btn ghost sm" onClick={() => setSelecting(true)}><i className="far fa-check-square" aria-hidden="true" />Select</button>)}
      </div>
      {list.length === 0 ? <p className="muted">No sessions yet.</p> : (
        <div className="series-grid">
          {list.map(s => {
            const on = picked.has(s.id);
            const open = () => selecting ? toggle(s.id) : openSeries(s.id).catch(e => setError(e.message));
            return <div key={s.id} className={'series-card' + (on ? ' picked' : '')} role={selecting ? 'checkbox' : 'button'} aria-checked={selecting ? on : undefined} tabIndex={0}
              onClick={e => { if (e.metaKey || e.shiftKey) { setSelecting(true); toggle(s.id); } else open(); }} onKeyDown={e => (e.key === 'Enter' || (selecting && e.key === ' ')) && (e.preventDefault(), open())}>
              {selecting ? <span className={'pick' + (on ? ' on' : '')} aria-hidden="true">{on && <i className="fas fa-check" />}</span> : <I.dish size={22} />}
              <div className="grow">{editing === s.id
                ? <input className="mz-title-input" autoFocus defaultValue={s.name} onClick={e => e.stopPropagation()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') renameTo(s.id, e.currentTarget.value); if (e.key === 'Escape') setEditing(null); }} onBlur={e => renameTo(s.id, e.currentTarget.value)} />
                : <b>{s.name}</b>}<small>{s.frames} image{s.frames === 1 ? '' : 's'} · {new Date(s.updated).toLocaleString()}</small></div>
              {!selecting && (confirm === s.id
                ? <span className="card-actions show"><button className="sm" onClick={e => { e.stopPropagation(); setConfirm(null); }}>Cancel</button><button className="danger sm" onClick={e => { e.stopPropagation(); bridge().deleteSeries({ series: s.id }).then(load); setConfirm(null); }}>Delete</button></span>
                : <span className="card-actions" onClick={e => e.stopPropagation()}>
                    <button className="icon" title="Rename" aria-label="Rename session" onClick={() => setEditing(s.id)}><i className="fas fa-pen" /></button>
                    <button className="icon" title="Duplicate" aria-label="Duplicate session" onClick={() => duplicate(s).catch(e => setError(e.message))}><i className="far fa-clone" /></button>
                    <button className="icon danger-icon" title="Delete" aria-label="Delete session" onClick={() => setConfirm(s.id)}><I.trash size={15} /></button>
                  </span>)}
            </div>;
          })}
        </div>
      )}
    </div></section>
  );
}

/** Drop zone and import buttons. Shown in Review when a series has no images, and as a compact bar otherwise. */
export function ImportBar({ compact }: { compact?: boolean }) {
  const series = useStore(s => s.series)!;
  const [drag, setDrag] = useState(false);
  const [video, setVideo] = useState<string | null>(null);
  const take = async (paths: string[]) => {
    const { images, videos } = await bridge().expand(paths);
    if (images.length) await addSources(images);
    if (videos[0]) setVideo(videos[0]);
  };
  const pick = async (kind: 'images' | 'folder' | 'video') => {
    const p = await bridge().pick(kind);
    if (kind === 'video') { if (p[0]) setVideo(p[0]); } else if (p.length) await addSources(p);
  };
  return (
    <div className={(compact ? 'importbar' : 'dropzone') + (drag ? ' drag' : '')}
      onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={e => { e.preventDefault(); setDrag(false); take([...e.dataTransfer.files].map(f => bridge().pathOf(f))); }}>
      {!compact && <><div className="drop">Drop dish photos here</div><div className="hint">or a folder · or a time-lapse video</div></>}
      <div className="row">
        <button className={compact ? 'sm' : 'primary'} onClick={() => pick('images')}><I.photos size={16} />Add Photos</button>
        <button className={compact ? 'sm' : ''} onClick={() => pick('folder')}><I.folder size={16} />Add Folder</button>
        <button className={compact ? 'sm' : ''} onClick={() => pick('video')}><I.film size={16} />Time-Lapse Video</button>
      </div>
      {video && <VideoDialog path={video} series={series.id} close={() => setVideo(null)} />}
    </div>
  );
}

// Home hero: three full slides (copy, buttons and an animated demo) that swipe every 5 s.
function HeroShow({ create, live }: { create: () => void; live: () => void }) {
  const slides = [
    { title: 'Begin Here', text: 'Import dish photos or a time-lapse. The dish is found and every colony outlined for you.',
      buttons: <button className="primary hero-cta" onClick={create}><I.plus />New Session</button>, demo: <DemoDetect /> },
    { title: 'Watch It Grow', text: 'Area, coverage and colony count are charted across every image, ready to export.',
      buttons: <button className="primary hero-cta" onClick={create}><i className="fas fa-chart-line" />Track a Dish</button>, demo: <DemoChart /> },
    { title: 'Live Tracking', text: 'Photograph the dish on a schedule and get an alert the moment growth passes your mark.',
      buttons: <button className="primary hero-cta" onClick={live}><i className="fas fa-video" />Start Live Tracking</button>, demo: <DemoLive /> },
  ];
  const [i, setI] = useState(0), [hold, setHold] = useState(false);
  useEffect(() => { if (hold) return; const t = setTimeout(() => setI(n => (n + 1) % slides.length), 8000); return () => clearTimeout(t); }, [i, hold]);
  // Play the demo animations at 60% speed so each step reads clearly within the 8 s slide.
  useEffect(() => { const r = requestAnimationFrame(() => document.querySelectorAll('.hs-slide.on .demo, .hs-slide.on .demo *').forEach(el => el.getAnimations().forEach(a => { a.playbackRate = 0.6; }))); return () => cancelAnimationFrame(r); }, [i]);
  return <div className="hero-show" onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)}>
    <div className="hs-track" style={{ transform: `translateX(-${i * 100}%)` }}>
      {slides.map((sl, n) => <div className={'hs-slide' + (n === i ? ' on' : '')} key={sl.title} aria-hidden={n !== i}>
        <div className="hero-copy"><h1>{sl.title}</h1><p>{sl.text}</p><div className="row">{sl.buttons}</div></div>
        <div className="hs-glass">{n === i && sl.demo}</div>
      </div>)}
    </div>
    <div className="fs-dots">{slides.map((sl, n) => <button key={sl.title} aria-label={sl.title} className={n === i ? 'on' : ''} onClick={() => setI(n)} />)}</div>
    {!hold && <span key={i} className="fs-progress" />}
  </div>;
}
const SVGP = { className: 'demo', viewBox: '0 0 240 170', shapeRendering: 'geometricPrecision', textRendering: 'geometricPrecision', fontFamily: "Lexend, system-ui, sans-serif", 'aria-hidden': true } as const;
const COLONY = 'M92 66 Q104 46 126 50 Q140 40 152 58 Q170 70 160 90 Q166 108 146 114 Q130 130 110 118 Q86 120 88 98 Q74 82 92 66Z';
// 1 · Detection: plate, agar, textured colony, scan sweep, dish ring, mask, a brush fix and the measurement.
const DemoDetect = () => <svg {...SVGP}>
  <defs><linearGradient id="dd-scan" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#ffffff" stopOpacity="0" /><stop offset="1" stopColor="#ffffff" stopOpacity=".55" /></linearGradient>
    <filter id="dd-shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#000" floodOpacity=".18" /></filter>
    <clipPath id="dd-clip"><circle cx="120" cy="85" r="70" /></clipPath></defs>
  <image href="lib/demo-dish.png" x="50" y="15" width="140" height="140" filter="url(#dd-shadow)" />
  <g clipPath="url(#dd-clip)">
    <rect className="dd-scan" x="50" y="-30" width="140" height="30" fill="url(#dd-scan)" />
    <image className="d-mask" href="lib/demo-mask.png" x="50" y="15" width="140" height="140" />
  </g>
  <circle className="d-ring" cx="120" cy="85" r="71" fill="none" stroke="#19c37d" strokeWidth="2.2" />
  {[[120, 14], [191, 85], [120, 156], [49, 85]].map(([x, y], n) => <circle key={n} className="dd-tick" style={{ animationDelay: `${1.3 + n * 0.08}s` }} cx={x} cy={y} r="3" fill="#fff" stroke="#19c37d" strokeWidth="1.5" />)}
  <g className="dd-label"><line x1="150" y1="52" x2="192" y2="32" stroke="#1f2a24" strokeWidth="1" /><circle cx="150" cy="52" r="2" fill="#1f2a24" />
    <rect x="180" y="18" width="54" height="20" rx="6" fill="#fff" stroke="#e3e6e4" /><text x="207" y="32" textAnchor="middle" fontSize="9.5" fill="#1f2a24">Colony 1</text></g>
  <g className="d-chip"><rect x="6" y="138" width="112" height="26" rx="8" fill="#fff" stroke="#e3e6e4" />
    <text x="16" y="155" fontSize="10.5" fill="#4f5d55">Coverage</text><text x="111" y="155" textAnchor="end" fontSize="12" fontWeight="700" fill="#1f2a24">38.0%</text></g>
  <path className="d-cursor" d="M0 0 L0 16 L4 12 L8 20 L11 19 L7 11 L13 11Z" fill="#111" stroke="#fff" strokeWidth="1.2" />
</svg>;
// 2 · Growth: three colony curves draw in turn, a hover crosshair sweeps with a live tooltip, then the summary.
const DemoChart = () => {
  const xs = [36, 78, 120, 162, 204];
  const lines = [{ c: '#2f5f3e', y: [128, 116, 94, 64, 40] }, { c: '#3f9a68', y: [132, 126, 112, 96, 80] }, { c: '#a3b8a9', y: [134, 132, 126, 118, 110] }];
  const path = (y: number[]) => `M${xs[0]} ${y[0]} ` + xs.slice(1).map((x, k) => `C${xs[k] + 20} ${y[k]} ${x - 20} ${y[k + 1]} ${x} ${y[k + 1]}`).join(' ');
  return <svg {...SVGP}>
    <defs><linearGradient id="dc-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#2f5f3e" stopOpacity=".22" /><stop offset="1" stopColor="#2f5f3e" stopOpacity="0" /></linearGradient></defs>
    <rect x="6" y="6" width="228" height="158" rx="12" fill="#fff" stroke="#dfe8e2" />
    <text x="18" y="24" fontSize="11.5" fill="#2f5f3e">Colony area</text><text x="18" y="36" fontSize="8.5" fill="#7d8b82">mm² · 5 images</text>
    {[40, 64, 88, 112, 136].map((y, n) => <g key={y}><line x1="36" x2="214" y1={y} y2={y} stroke="#2f5f3e" strokeOpacity={n === 4 ? 0.25 : 0.07} /><text x="30" y={y + 3} textAnchor="end" fontSize="7" fill="#7d8b82">{(4 - n) * 15}</text></g>)}
    {xs.map((x, n) => <text key={x} x={x} y="150" textAnchor="middle" fontSize="7" fill="#7d8b82">{n * 24}h</text>)}
    <path className="c-area" d={path(lines[0].y) + ' L204 136 L36 136Z'} fill="url(#dc-fill)" />
    {lines.map((l, n) => <path key={n} className="c-line" style={{ animationDelay: `${0.2 + n * 0.45}s` }} d={path(l.y)} fill="none" stroke={l.c} strokeWidth={n ? 1.8 : 2.6} strokeLinecap="round" strokeDasharray={n === 2 ? undefined : undefined} />)}
    {xs.map((x, k) => <circle key={k} className="c-dot" style={{ animationDelay: `${0.5 + k * 0.35}s` }} cx={x} cy={lines[0].y[k]} r="3.6" fill="#fff" stroke="#2f5f3e" strokeWidth="2" />)}
    <g className="c-hover"><line x1="0" x2="0" y1="40" y2="136" stroke="#3f9a68" strokeDasharray="3 3" />
      <g transform="translate(-68 -2)"><rect x="0" y="44" width="62" height="34" rx="6" fill="#2f5f3e" /><text x="7" y="58" fontSize="8.5" fill="#cfe6d8">72 h</text><text x="7" y="71" fontSize="10.5" fontWeight="700" fill="#fff">41.8 mm²</text></g></g>
    <g className="c-legend">{lines.map((l, n) => <g key={n} transform={`translate(${130 + n * 34} 20)`}><rect width="8" height="3" y="-3" rx="1.5" fill={l.c} /><text x="11" y="0" fontSize="7.5" fill="#4f5d55">C{n + 1}</text></g>)}</g>
    <g className="c-label"><rect x="40" y="44" width="80" height="34" rx="8" fill="#eef7f1" stroke="#cfe6d8" /><text x="48" y="58" fontSize="8" fill="#4f5d55">Growth rate</text><text x="48" y="72" fontSize="10.5" fontWeight="700" fill="#3f9a68">+0.58 mm²/h</text></g>
  </svg>;
};
// 3 · Live: camera rig over the plate, shutter flashes, time-lapse strip fills, sparkline crosses the alert line, notification lands.
const DemoLive = () => <svg {...SVGP}>
  <defs><radialGradient id="dl-agar" cx="45%" cy="40%" r="65%"><stop offset="0" stopColor="#f6ecc4" /><stop offset="1" stopColor="#dcc88c" /></radialGradient>
    <radialGradient id="dl-col" r="60%"><stop offset="0" stopColor="#c9a3c9" /><stop offset="1" stopColor="#4f4277" /></radialGradient></defs>
  <rect x="6" y="6" width="150" height="108" rx="12" fill="#1f2a24" />
  <rect x="12" y="12" width="138" height="96" rx="8" fill="#28362f" />
  <image href="lib/demo-dish.png" x="43" y="22" width="76" height="76" />
  <circle cx="81" cy="60" r="36" fill="none" stroke="#3f9a68" strokeWidth="1.6" />
  {[[16, 16, 1], [146, 16, -1]].map(([x, y, d], n) => <path key={n} d={`M${x} ${y + 10} V${y} H${x + 10 * d}`} fill="none" stroke="#cfe6d8" strokeWidth="1.5" />)}
  {[[16, 104, 1], [146, 104, -1]].map(([x, y, d], n) => <path key={n} d={`M${x} ${y - 10} V${y} H${x + 10 * d}`} fill="none" stroke="#cfe6d8" strokeWidth="1.5" />)}
  <rect className="l-flash" x="12" y="12" width="138" height="96" rx="8" fill="#fff" />
  <circle className="l-rec" cx="24" cy="24" r="3.5" fill="#e05a4f" /><text x="32" y="27" fontSize="8" fill="#fff">REC</text>
  <text className="l-count" x="146" y="27" textAnchor="end" fontSize="8" fill="#cfe6d8">30:00</text>
  <g>{[0, 1, 2, 3].map(n => <g key={n} transform={`translate(${8 + n * 37} 122)`}><g className="l-thumb" style={{ animationDelay: `${0.6 + n * 0.55}s` }}>
    <rect width="33" height="33" rx="6" fill="#fff" stroke="#dfe8e2" /><image href="lib/demo-dish.png" x="3.5" y="3.5" width="26" height="26" style={{ filter: `saturate(${0.35 + n * 0.22})` }} />
    <text x="16.5" y="44" textAnchor="middle" fontSize="7" fill="#7d8b82">{n * 30}m</text></g></g>)}</g>
  <g transform="translate(164 6)"><rect width="70" height="108" rx="10" fill="#fff" stroke="#dfe8e2" />
    <text x="8" y="16" fontSize="9" fill="#2f5f3e">Area</text>
    <line x1="8" x2="62" y1="44" y2="44" stroke="#e05a4f" strokeDasharray="3 2" /><text x="8" y="40" fontSize="7" fill="#e05a4f">alert · 50 mm²</text>
    <path className="l-spark" d="M8 96 C20 94 26 88 34 76 S50 46 62 30" fill="none" stroke="#3f9a68" strokeWidth="2" strokeLinecap="round" />
    <circle className="l-hit" cx="52" cy="44" r="4" fill="#e05a4f" stroke="#fff" strokeWidth="1.5" /></g>
  <g className="l-toast"><rect x="104" y="124" width="130" height="38" rx="10" fill="#fff" stroke="#dfe8e2" /><circle cx="122" cy="143" r="9" fill="#2f5f3e" />
    <path className="l-bell" d="M118 146 h8 l-1.2 -2 v-3 a2.8 2.8 0 0 0 -5.6 0 v3z M121 147.5 a1.2 1.2 0 0 0 2 0" fill="#fff" />
    <text x="136" y="140" fontSize="9.5" fontWeight="700" fill="#1d2a22">Growth alert</text><text x="136" y="153" fontSize="8" fill="#55635a">+50 mm² reached · 1:30</text></g>
</svg>;

function NameDialog({ close, next }: { close: () => void; next: Page }) {
  const [name, setName] = useState(`Session ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
  const ok = () => { const n = name.trim(); if (!n) return; close(); newSeries(n); setUI({ page: next }); };
  return <div className="settings-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section className="settings-modal name-modal" role="dialog" aria-modal="true" aria-label="Name this session">
      <h3>Name This Session</h3>
      <p className="muted small">Use something you'll recognise later, like the strain, plate or date.</p>
      <input autoFocus value={name} onFocus={e => e.currentTarget.select()} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') close(); }} />
      <div className="row end"><button className="btn ghost" onClick={close}>Cancel</button><button className="primary" disabled={!name.trim()} onClick={ok}><I.plus size={15} />Create Session</button></div>
    </section></div>;
}

function VideoDialog({ path, series, close }: { path: string; series: string; close: () => void }) {
  const [every, setEvery] = useState(1);
  const [realMin, setRealMin] = useState(30);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await bridge().videoFrames({ series, video: path, everySeconds: every });
      const t0 = Date.now() - r.files.length * realMin * 60000;
      for (let i = 0; i < r.files.length; i++) {
        const f = await bridge().addFrame({ series, source: r.files[i] });
        addFrameRecord({ ...f, name: `${path.split(/[\\/]/).pop()} · frame ${i + 1}` }, t0 + i * realMin * 60000, 'interval');
      }
      close();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <div className="settings-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal mz settings-modal video-modal" role="dialog" aria-label="Import time-lapse video">
        <h3>Import Time-Lapse Video</h3>
        <p className="muted">{path.split(/[\\/]/).pop()}</p>
        <label className="field"><span>Take one frame every</span><div className="unit"><input type="number" min={0.04} step={0.5} value={every} onChange={e => setEvery(+e.target.value)} /><em>s of video</em></div></label>
        <label className="field"><span>Real time between frames</span><div className="unit"><input type="number" min={1} value={realMin} onChange={e => setRealMin(+e.target.value)} /><em>min</em></div></label>
        <div className="row end"><button onClick={close}>Cancel</button><button className="primary" disabled={busy} onClick={go}>{busy ? 'Extracting…' : 'Import Frames'}</button></div>
      </div>
    </div>
  );
}

function Settings({ theme, setTheme, glass, setGlass, close }: { theme: Theme; setTheme: (t: Theme) => void; glass: boolean; setGlass: (v: boolean) => void; close: () => void }) {
  const unit = useUnit();
  const [tab, setTab] = useState<'appearance' | 'about'>('appearance');
  const [ver, setVer] = useState('');
  const quick = useUI(u => u.quickTools), preview = useUI(u => u.previewBar);
  const panel = useRef<HTMLElement>(null);
  useDialogFocus(true, panel, close);
  useEffect(() => { bridge().info().then(i => setVer(i.version)).catch(() => {}); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  return <div className="settings-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}><section ref={panel} className="settings-modal" role="dialog" aria-modal="true" aria-label="Settings">
    <header><strong>Settings</strong><button type="button" className="settings-close" onClick={close} aria-label="Close settings"><i className="fas fa-times" aria-hidden="true" /></button></header>
    <div className="settings-layout"><nav aria-label="Settings sections">
      <button type="button" className={tab === 'appearance' ? 'selected' : ''} aria-current={tab === 'appearance' ? 'page' : undefined} onClick={() => setTab('appearance')}><i className="fas fa-palette" aria-hidden="true" /> Appearance</button>
      <button type="button" className={tab === 'about' ? 'selected' : ''} aria-current={tab === 'about' ? 'page' : undefined} onClick={() => setTab('about')}><i className="fas fa-info-circle" aria-hidden="true" /> About</button></nav>
      <div className="settings-content">{tab === 'appearance' ? <><h2>Appearance</h2>
        <h3 className="settings-group-heading">Window and theme</h3>
        <div className="settings-row"><div><strong>Theme</strong><small>Choose the workspace colors.</small></div><div className="settings-options" role="group" aria-label="Appearance theme">{(['system', 'light', 'dark'] as const).map(c => <button key={c} type="button" aria-pressed={theme === c} onClick={() => setTheme(c)}>{c[0].toUpperCase() + c.slice(1)}</button>)}</div></div>
        <label className="settings-row settings-toggle"><span><strong>Glass surfaces</strong><small>Soft translucent controls around the image.</small></span><input type="checkbox" checked={glass} onChange={e => setGlass(e.target.checked)} /></label>
        <h3 className="settings-group-heading">Measurements</h3>
        <div className="settings-row"><div><strong>Units</strong><small>Lengths and areas are shown, typed and exported in this unit.</small></div><div className="settings-options" role="group" aria-label="Measurement units">{(['mm', 'cm'] as const).map(u => <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)}>{u === 'mm' ? 'mm · mm²' : 'cm · cm²'}</button>)}</div></div>
        <h3 className="settings-group-heading">Workspace</h3>
        <label className="settings-row settings-toggle"><span><strong>Quick Tools bar</strong><small>Shortcuts and the message box on the left of the image.</small></span><input type="checkbox" checked={quick} onChange={e => setUI({ quickTools: e.target.checked })} /></label>
        <label className="settings-row settings-toggle"><span><strong>Preview bar</strong><small>Workflow and the dish overview on the right of the image.</small></span><input type="checkbox" checked={preview} onChange={e => setUI({ previewBar: e.target.checked })} /></label>
      </> : <div className="about-panel">
        <div className="about-heading"><div className="app-identity about-identity"><img className="brand-wordmark ink" src="lib/wordmark-ink.png" alt="MoldEZ" style={{ height: 34 }} /><img className="brand-wordmark light" src="lib/wordmark-light.png" alt="" style={{ height: 34 }} /><span className="app-tagline">Culture analysis</span></div><span className="about-version">Version {ver}</span></div>
        <div className="about-group"><h3>Developed by</h3><strong>Mohammed Ayan Mahmood</strong></div>
        <div className="about-group"><h3>Research mentors</h3><p>Dr. Abu S. Mahfujur (Kafi) Rahman · Dr. Hajeewaka C. Mendis · Truman State University</p></div>
        <div className="about-group"><h3>Privacy</h3><p>Runs fully offline. Images never leave this computer.</p></div>
        <div className="about-group"><h3>Open source</h3><p>Third-party components retain their own licenses.</p><details className="about-licenses"><summary>Credits & licenses</summary><ul><li>Vitrio 0.1.2 · MIT</li><li>Glisse 0.5.0 · MIT</li><li>React 19 · MIT</li><li>Font Awesome Free 5.15.4 · CC BY 4.0 / OFL 1.1 / MIT</li><li>ONNX Runtime 1.23.2 · MIT</li><li>jsPDF · MIT</li></ul></details></div>
      </div>}</div></div>
  </section></div>;
}
