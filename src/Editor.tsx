// Mask editor. Shows the dish crop with the cleaned colony mask, and lets the user correct it:
//  Add brush paints colony, Erase brush removes it, Restore brush returns pixels to the automatic result,
//  Dish tool moves/resizes the dish outline (re-runs the model with that dish). Edits are kept as a 1024×1024
//  layer (red = add, green = erase) that the Rust core applies after its automatic cleanup.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bridge, Frame } from './api';
import { I } from './icons';
import { saveEdits, setManualDish } from './store';
import { editorCmd, setUI, Tool, useUI } from './ui';

const N = 1024;
// Brand magenta: contrasts with green/teal/white growth and yellow or clear agar alike.
const MASK_RGB = '232,0,90';

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('image')); i.src = url; });
}
function tinted(img: HTMLImageElement, rgb: string) {
  const c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d')!; x.drawImage(img, 0, 0, N, N);
  x.globalCompositeOperation = 'source-in'; x.fillStyle = `rgb(${rgb})`; x.fillRect(0, 0, N, N);
  // The fill in overlay.png is faint; stack it so the mask reads clearly at the default opacity (edges stay solid).
  x.globalCompositeOperation = 'source-over'; const once = document.createElement('canvas'); once.width = once.height = N;
  once.getContext('2d')!.drawImage(c, 0, 0); x.drawImage(once, 0, 0); x.drawImage(once, 0, 0);
  return c;
}

export function Editor({ series, frame }: { series: string; frame: Frame }) {
  const tool = useUI(u => u.tool), brush = useUI(u => u.brush), showMask = useUI(u => u.showMask), opacity = useUI(u => u.opacity);
  const showLabels = useUI(u => u.showLabels), showDish = useUI(u => u.showDish), selected = useUI(u => u.selected);
  const setTool = (t: Tool) => setUI({ tool: t });
  const setBrush = (f: (b: number) => number) => setUI({ brush: f(brush) });
  const setShowMask = (f: (b: boolean) => boolean) => setUI({ showMask: f(showMask) });
  const onSelect = (n: number | null) => setUI({ selected: n });
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [crop, setCrop] = useState<HTMLImageElement | null>(null);
  const [overlay, setOverlay] = useState<HTMLCanvasElement | null>(null);
  const edits = useRef<HTMLCanvasElement>(document.createElement('canvas'));
  const [editRev, setEditRev] = useState(0);
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [spacePan, setSpacePan] = useState(false);
  const undo = useRef<ImageData[]>([]), redo = useRef<ImageData[]>([]);
  const drag = useRef<{ kind: 'pan' | 'paint' | 'dish-move' | 'dish-size'; sx: number; sy: number; v: typeof view; last?: { x: number; y: number } } | null>(null);
  // Fresh brush strokes show in blue/red only until the mask is rebuilt; then they read as ordinary mask.
  const [fresh, setFresh] = useState(false);
  useEffect(() => { setFresh(false); }, [frame.rev]);
  // Edits cleared elsewhere (or restored): empty the local layer so old strokes are not saved back.
  useEffect(() => { if (!frame.edited) { edits.current.getContext('2d')!.clearRect(0, 0, N, N); setEditRev(r => r + 1); } }, [frame.edited]);
  const [dishDraft, setDishDraft] = useState<{ x: number; y: number; r: number } | null>(null);

  // Load images for this frame / revision.
  useEffect(() => {
    let alive = true;
    const u = (name: string) => bridge().fileUrl({ series, frame: frame.id, name }).then(x => `${x}?v=${frame.rev}-${Date.now() % 1e6}`);
    (async () => {
      // Nothing exists on disk until the first analysis writes it.
      if (frame.dish) { try { const c = await loadImage(await u('crop.jpg')); if (alive) setCrop(c); } catch { if (alive) setCrop(null); } } else setCrop(null);
      if (frame.result) { try { const o = await loadImage(await u('overlay.png')); if (alive) setOverlay(tinted(o, MASK_RGB)); } catch { if (alive) setOverlay(null); } } else setOverlay(null);
    })();
    return () => { alive = false; };
  }, [series, frame.id, frame.rev, !!frame.dish, !!frame.result]);

  // Edits layer: reload only when switching frames.
  useEffect(() => {
    const e = edits.current; e.width = e.height = N;
    e.getContext('2d')!.clearRect(0, 0, N, N);
    undo.current = []; redo.current = []; setUI({ canUndo: false, canRedo: false });
    setEditRev(r => r + 1);
    if (!frame.edited) return;
    let alive = true;
    bridge().fileUrl({ series, frame: frame.id, name: 'edits.png' }).then(u => loadImage(u + '?t=' + Date.now())).then(img => {
      if (!alive) return; e.getContext('2d')!.drawImage(img, 0, 0); setEditRev(r => r + 1);
    }).catch(() => {});
    return () => { alive = false; };
  }, [series, frame.id]);

  // Fit on frame change and resize.
  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const fit = useCallback(() => { const s = Math.min(size.w, size.h) / N * 0.96; setView({ s, x: (size.w - N * s) / 2, y: (size.h - N * s) / 2 }); }, [size.w, size.h]);
  useEffect(fit, [fit, frame.id]);

  // Keep the image in the frame: never smaller than fit, centred when it fits, edges pinned when zoomed in.
  useEffect(() => {
    const fitS = Math.min(size.w, size.h) / N * 0.96, sc = Math.max(view.s, fitS), W = N * sc;
    const pin = (p: number, frame: number) => W <= frame ? (frame - W) / 2 : Math.min(0, Math.max(frame - W, p));
    const nx = pin(view.x, size.w), ny = pin(view.y, size.h);
    if (sc !== view.s || Math.abs(nx - view.x) > 0.5 || Math.abs(ny - view.y) > 0.5) setView({ s: sc, x: nx, y: ny });
  }, [view, size.w, size.h]);
  const dish = dishDraft ?? frame.dish?.dish_crop ?? null;

  // Edit preview (add = blue, erase = red), rebuilt only when the edits change.
  const editPreview = useMemo(() => {
    const d = edits.current.getContext('2d')!.getImageData(0, 0, N, N).data;
    const t = new ImageData(N, N);
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      if (d[i] > 127) { t.data[i] = 59; t.data[i + 1] = 130; t.data[i + 2] = 246; t.data[i + 3] = 110; }
      else if (d[i + 1] > 127) { t.data[i] = 239; t.data[i + 1] = 68; t.data[i + 2] = 68; t.data[i + 3] = 110; }
    }
    const c = document.createElement('canvas'); c.width = c.height = N; c.getContext('2d')!.putImageData(t, 0, 0);
    return c;
  }, [editRev]);

  // Draw.
  useEffect(() => {
    const c = canvas.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr;
    const x = c.getContext('2d')!;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, size.w, size.h);
    x.save(); x.translate(view.x, view.y); x.scale(view.s, view.s);
    x.imageSmoothingQuality = 'high';
    if (crop) x.drawImage(crop, 0, 0, N, N); else { x.fillStyle = '#222'; x.fillRect(0, 0, N, N); }
    if (showMask && overlay) { x.globalAlpha = opacity; x.drawImage(overlay, 0, 0); x.globalAlpha = 1; }
    if (showMask && fresh) x.drawImage(editPreview, 0, 0);
    if (dish && (showDish || tool === 'dish')) {
      x.setLineDash(tool === 'dish' ? [10 / view.s, 7 / view.s] : []); x.lineWidth = 2.4 / view.s;
      x.strokeStyle = tool === 'dish' ? 'rgba(255,214,10,.95)' : 'rgba(25,195,125,.95)';
      x.beginPath(); x.arc(dish.x, dish.y, dish.r, 0, Math.PI * 2); x.stroke(); x.setLineDash([]);
      if (tool === 'dish') { x.fillStyle = 'rgba(255,214,10,.95)'; x.beginPath(); x.arc(dish.x + dish.r, dish.y, 7 / view.s, 0, Math.PI * 2); x.fill(); x.beginPath(); x.arc(dish.x, dish.y, 5 / view.s, 0, Math.PI * 2); x.fill(); }
    }
    // Colony labels (track ids when available).
    if (showLabels && frame.result) {
      x.font = `600 ${12 / view.s}px Lexend, system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
      for (const col of frame.result.colonies) {
        const id = frame.tracks?.[col.id] ?? col.id;
        if (selected === col.id) {
          const [x0, y0, x1, y1] = col.bbox;
          x.strokeStyle = 'rgba(255,214,10,.95)'; x.lineWidth = 2 / view.s;
          x.strokeRect(x0 - 4, y0 - 4, x1 - x0 + 9, y1 - y0 + 9);
        }
        if (col.area_px < 40) continue;
        const r = 10 / view.s;
        x.fillStyle = selected === col.id ? 'rgba(255,214,10,.95)' : 'rgba(15,20,18,.72)';
        x.beginPath(); x.arc(col.cx, col.cy, r, 0, Math.PI * 2); x.fill();
        x.fillStyle = selected === col.id ? '#111' : '#fff'; x.fillText(String(id), col.cx, col.cy + 0.5 / view.s);
      }
    }
    x.restore();
    if (cursor && (tool === 'add' || tool === 'erase' || tool === 'restore') && !spacePan) {
      x.strokeStyle = tool === 'add' ? 'rgb(59,130,246)' : tool === 'erase' ? 'rgb(239,68,68)' : 'rgba(255,255,255,.9)';
      x.lineWidth = 1.5; x.beginPath(); x.arc(cursor.x, cursor.y, brush / 2 * view.s, 0, Math.PI * 2); x.stroke();
      x.strokeStyle = 'rgba(0,0,0,.35)'; x.lineWidth = 1; x.beginPath(); x.arc(cursor.x, cursor.y, brush / 2 * view.s + 1.5, 0, Math.PI * 2); x.stroke();
    }
  }, [crop, overlay, view, size, showMask, opacity, editPreview, dish, tool, cursor, brush, frame.result, frame.tracks, selected, spacePan, showLabels, showDish]);

  const toCrop = (ev: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: (ev.clientX - r.left - view.x) / view.s, y: (ev.clientY - r.top - view.y) / view.s, sx: ev.clientX - r.left, sy: ev.clientY - r.top };
  };
  const paint = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const x = edits.current.getContext('2d')!;
    x.save();
    x.globalCompositeOperation = tool === 'restore' ? 'destination-out' : 'source-over';
    x.strokeStyle = x.fillStyle = tool === 'add' ? 'rgb(255,0,0)' : 'rgb(0,255,0)';
    x.lineWidth = brush; x.lineCap = 'round';
    x.imageSmoothingEnabled = false;
    x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke();
    x.restore();
    setEditRev(r => r + 1); setFresh(true);
  };
  const commitEdits = async () => {
    const e = edits.current, d = e.getContext('2d')!.getImageData(0, 0, N, N).data;
    let any = false;
    for (let i = 3; i < d.length; i += 4) if (d[i] >= 128) { any = true; break; }
    if (!any) { await saveEdits(frame.id, null); return; }
    const blob: Blob = await new Promise(r => e.toBlob(b => r(b!), 'image/png'));
    await saveEdits(frame.id, await blob.arrayBuffer());
  };
  const syncUndo = () => setUI({ canUndo: undo.current.length > 0, canRedo: redo.current.length > 0 });
  const pushUndo = () => { undo.current.push(edits.current.getContext('2d')!.getImageData(0, 0, N, N)); if (undo.current.length > 25) undo.current.shift(); redo.current = []; syncUndo(); };
  const doUndo = (stack: 'undo' | 'redo') => {
    const from = stack === 'undo' ? undo.current : redo.current, to = stack === 'undo' ? redo.current : undo.current;
    const img = from.pop(); if (!img) return;
    const x = edits.current.getContext('2d')!;
    to.push(x.getImageData(0, 0, N, N)); x.putImageData(img, 0, 0);
    setEditRev(r => r + 1); commitEdits(); syncUndo();
  };

  /** Restore Auto: drop every brush edit on this image in one step (undoable). */
  const restoreAll = () => {
    const x = edits.current.getContext('2d')!;
    pushUndo(); x.clearRect(0, 0, N, N); setEditRev(r => r + 1); commitEdits(); setUI({ tool: 'pan' });
  };
  const onDown = (ev: React.PointerEvent) => {
    (ev.target as Element).setPointerCapture(ev.pointerId);
    const p = toCrop(ev);
    const panning = tool === 'pan' || spacePan || ev.button === 1;
    if (panning) { drag.current = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, v: view }; return; }
    if (tool === 'dish' && dish) {
      const d = Math.hypot(p.x - dish.x, p.y - dish.y);
      drag.current = { kind: Math.abs(d - dish.r) < 22 / view.s ? 'dish-size' : 'dish-move', sx: p.x, sy: p.y, v: view };
      setDishDraft({ ...dish }); return;
    }
    if (tool === 'add' || tool === 'erase' || tool === 'restore') {
      pushUndo(); drag.current = { kind: 'paint', sx: p.x, sy: p.y, v: view, last: p }; paint(p, p); return;
    }
  };
  const onMove = (ev: React.PointerEvent) => {
    const p = toCrop(ev);
    setCursor({ x: p.sx, y: p.sy });
    const d = drag.current; if (!d) {
      if (!ev.buttons && frame.result && tool === 'pan') {
        const hit = frame.result.colonies.find(c => p.x >= c.bbox[0] && p.x <= c.bbox[2] && p.y >= c.bbox[1] && p.y <= c.bbox[3]);
        canvas.current!.style.cursor = hit ? 'pointer' : 'grab';
      }
      return;
    }
    if (d.kind === 'pan') setView({ ...d.v, x: d.v.x + ev.clientX - d.sx, y: d.v.y + ev.clientY - d.sy });
    else if (d.kind === 'paint') { paint(d.last!, p); d.last = p; }
    else if (d.kind === 'dish-move' && dishDraft) { setDishDraft({ ...dishDraft, x: dishDraft.x + p.x - d.sx, y: dishDraft.y + p.y - d.sy }); d.sx = p.x; d.sy = p.y; }
    else if (d.kind === 'dish-size' && dishDraft) setDishDraft({ ...dishDraft, r: Math.max(40, Math.hypot(p.x - dishDraft.x, p.y - dishDraft.y)) });
  };
  const onUp = (ev: React.PointerEvent) => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (d.kind === 'paint') commitEdits();
    if (d.kind === 'pan' && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 4 && frame.result) {
      const p = toCrop(ev);
      const hit = frame.result.colonies.filter(c => p.x >= c.bbox[0] && p.x <= c.bbox[2] && p.y >= c.bbox[1] && p.y <= c.bbox[3]).sort((a, b) => a.area_px - b.area_px)[0];
      onSelect(hit ? hit.id : null);
    }
    if ((d.kind === 'dish-move' || d.kind === 'dish-size') && dishDraft && frame.dish) {
      const k = frame.dish.crop.side / N;
      setManualDish(frame.id, { x: frame.dish.crop.x + dishDraft.x * k, y: frame.dish.crop.y + dishDraft.y * k, r: dishDraft.r * k });
      setDishDraft(null);
    }
  };
  // The wheel scrolls the page; only a trackpad pinch (ctrlKey) zooms. Use + / − or the zoom slider otherwise.
  const onWheel = (ev: React.WheelEvent) => {
    if (!ev.ctrlKey) return;
    const r = canvas.current!.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const f = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0018));
    const s = Math.min(16, Math.max(0.15, view.s * f));
    setView({ s, x: mx - (mx - view.x) * s / view.s, y: my - (my - view.y) * s / view.s });
  };

  // Keyboard shortcuts.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,select')) return;
      if (e.code === 'Space') { setSpacePan(true); e.preventDefault(); return; }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(e.shiftKey ? 'redo' : 'undo'); return; }
      if (mod) return;
      const k = e.key.toLowerCase();
      if (k === 'b') setTool('add'); else if (k === 'e') setTool('erase'); else if (k === 'r') restoreAll();
      else if (k === 'h' || k === 'v' || k === 'escape') setTool('pan'); else if (k === 'd') setTool('dish'); else if (k === 'f') fit();
      else if (k === 'm') setShowMask(v => !v);
      else if (e.key === '[') setBrush(b => Math.max(2, Math.round(b / 1.25)));
      else if (e.key === ']') setBrush(b => Math.min(240, Math.round(b * 1.25)));
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpacePan(false); };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  });
  // Publish zoom and the visible region; register commands for the ribbon, Quick Tools and status line.
  const fitScale = Math.min(size.w, size.h) / N * 0.96;
  useEffect(() => {
    setUI({ zoom: view.s / fitScale, visible: { x: -view.x / view.s, y: -view.y / view.s, w: size.w / view.s, h: size.h / view.s } });
  }, [view, size, fitScale]);
  useEffect(() => {
    const zoomAt = (s: number) => { const c = { x: size.w / 2, y: size.h / 2 }; setView(v => ({ s, x: c.x - (c.x - v.x) * s / v.s, y: c.y - (c.y - v.y) * s / v.s })); };
    editorCmd.restoreAuto = restoreAll;
    editorCmd.undo = () => doUndo('undo'); editorCmd.redo = () => doUndo('redo'); editorCmd.fit = fit;
    editorCmd.zoomTo = z => zoomAt(Math.min(16, Math.max(0.15, z * fitScale)));
    editorCmd.zoomBy = f => setView(v => { const s = Math.min(16, Math.max(0.15, v.s * f)); const c = { x: size.w / 2, y: size.h / 2 }; return { s, x: c.x - (c.x - v.x) * s / v.s, y: c.y - (c.y - v.y) * s / v.s }; });
    editorCmd.panTo = (cx, cy) => setView(v => ({ ...v, x: size.w / 2 - cx * v.s, y: size.h / 2 - cy * v.s }));
  });
  useEffect(() => () => { editorCmd.restoreAuto = editorCmd.undo = editorCmd.redo = editorCmd.fit = editorCmd.zoomTo = editorCmd.zoomBy = editorCmd.panTo = undefined; setUI({ visible: null }); }, []);

  const busy = frame.status !== 'ready' && frame.status !== 'error';
  const cur = spacePan || tool === 'pan' ? (drag.current?.kind === 'pan' ? 'grabbing' : 'grab') : tool === 'dish' ? 'move' : 'none';
  return (
    <div className="editor">
      <div className="mz-stage" ref={wrap}>
        <canvas ref={canvas} style={{ cursor: cur }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setCursor(null)} onWheel={onWheel} />
        {!crop && /\.(jpe?g|png|webp|bmp|tiff?)$/i.test(frame.source) && <img className="mz-pending" src={'file://' + frame.source.split('/').map(encodeURIComponent).join('/')} alt="" />}
        {busy && <div className="mz-busy"><i className="spinner" />{frame.status === 'analyzing' ? 'Finding dish and colonies…' : frame.status === 'cleaning' ? 'Cleaning mask…' : 'Waiting…'}</div>}
        {frame.status === 'error' && <div className="mz-msg error"><I.alert />{frame.error}</div>}
        {frame.dish?.dish_source === 'fallback' && tool !== 'dish' && <div className="mz-note"><I.alert size={15} />Dish not found
          <button className="sm" onClick={() => setTool('dish')}>Set Dish</button></div>}
        {frame.manualDish && tool === 'dish' && <div className="mz-note right"><span>Manual dish outline</span><button className="sm" onClick={() => setManualDish(frame.id, undefined)}>Use Automatic</button></div>}
      </div>
    </div>
  );
}
