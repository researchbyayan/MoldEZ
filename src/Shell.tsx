// MoldEZ workspace chrome, built on WormEZ 1.4's ribbon: title bar, brand, ribbon tabs with grouped tools that
// fold into dropdowns when space runs out, Quick Tools (left), Preview bar (right), panel tabs under the work
// area, and the status line with zoom. Styles: src/ribbon.css (copied from WormEZ) + moldez-ribbon.css.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { bridge, DEFAULT_DETECT, DEFAULT_PARAMS } from './api';
import { addSources, closeSeries, duplicateSession, newSeries, renameSeries, setDetect, setError, setPhotoEdit, reclean, removeFrame, saveEdits, setManualDish, setParams, setTiming, timeline, useStore } from './store';
import { editorCmd, getUI, Page, PanelTab, setUI, Tool, useUI } from './ui';
import { exportCsv, exportText, requestPdf } from './Results';
import { captureNow, liveRunning } from './Live';
import { HELP } from './help';

export const Fa = ({ i }: { i: string }) => <i className={'fas ' + i} aria-hidden="true" />;

/* ---------- ribbon building blocks ---------- */
type BtnProps = { icon: string; label: string; onClick?: () => void; on?: boolean; disabled?: boolean; big?: boolean; help?: string; title?: string; className?: string };
function Rb({ icon, label, onClick, on, disabled, big, help, title, className = '' }: BtnProps) {
  return <button type="button" className={'rb' + (big ? ' rb-big' : '') + (on && !disabled ? ' on' : '') + (className ? ' ' + className : '')} disabled={disabled}
    aria-pressed={on || undefined} title={title || label} data-help={help || label} onClick={onClick}><Fa i={icon} /><span>{label}</span></button>;
}
const FitCtx = createContext<{ folded: Set<string> }>({ folded: new Set() });
function Group({ label, children }: { label: string; children: ReactNode }) {
  const { folded } = useContext(FitCtx), [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const el = pop.current; if (!open || !el) return; el.style.left = '0'; el.style.right = 'auto'; if (el.getBoundingClientRect().right > window.innerWidth - 8) { el.style.left = 'auto'; el.style.right = '0'; } }, [open]);
  useEffect(() => { if (!open) return; const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; document.addEventListener('mousedown', off); document.addEventListener('keydown', key); return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', key); }; }, [open]);
  if (folded.has(label)) return <div ref={ref} className="rb-group rb-folded" role="group" aria-label={label} data-group={label}>
    <div className="rb-items"><button type="button" className={'rb' + (open ? ' on' : '')} aria-expanded={open} onClick={() => setOpen(o => !o)}><Fa i="fa-chevron-down" /><span>{label}</span></button></div><div className="rb-label">{label}</div>
    {open && <div ref={pop} className="rb-pop" role="dialog" aria-label={label} onClick={e => { if ((e.target as HTMLElement).closest('button')) setOpen(false); }}><div className="rb-items">{children}</div></div>}</div>;
  return <div className="rb-group" role="group" aria-label={label} data-group={label}><div className="rb-items">{children}</div><div className="rb-label">{label}</div></div>;
}
function NumField({ label, value, onChange, min, max, step, help }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; help?: string }) {
  return <label className="rb-field" data-help={help || label}><span>{label}</span><input type="number" key={value} defaultValue={value} min={min} max={max} step={step}
    onBlur={e => { const v = +e.target.value; if (Number.isFinite(v) && v !== value) onChange(v); }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /></label>;
}

const TABS = ['File', 'Mask', 'Cleanup', 'View', 'Live Tracking', 'Export'] as const; type Tab = typeof TABS[number];
const PAGE_TAB: Record<Page, Tab> = { home: 'File', review: 'Mask', results: 'Export', live: 'Live Tracking' };

function TopBar({ onSettings, onVideo }: { onSettings: () => void; onVideo: () => void }) {
  const series = useStore(s => s.series);
  const page = useUI(u => u.page), tool = useUI(u => u.tool), brush = useUI(u => u.brush), current = useUI(u => u.current);
  const showMask = useUI(u => u.showMask), showLabels = useUI(u => u.showLabels), showDish = useUI(u => u.showDish);
  const quick = useUI(u => u.quickTools), preview = useUI(u => u.previewBar), canUndo = useUI(u => u.canUndo), canRedo = useUI(u => u.canRedo);
  const [tab, setTab] = useState<Tab>(PAGE_TAB[page]);
  useEffect(() => setTab(PAGE_TAB[page]), [page]);
  const body = useRef<HTMLDivElement>(null), [folded, setFolded] = useState<Set<string>>(new Set()), [width, setWidth] = useState(0);
  useEffect(() => { const el = body.current; if (!el) return; const ro = new ResizeObserver(() => setWidth(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, []);
  useLayoutEffect(() => { setFolded(new Set()); }, [width, tab]);
  useLayoutEffect(() => { const el = body.current; if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const groups = [...el.querySelectorAll<HTMLElement>(':scope > .rb-group')].map(g => g.dataset.group || '').filter(g => g && !folded.has(g));
    if (groups.length > 1) setFolded(new Set([...folded, groups[groups.length - 1]])); });

  const has = !!series, frames = series ? timeline(series) : [], idx = frames.findIndex(f => f.frame.id === current), frame = frames[idx]?.frame;
  const onReview = has && page === 'review' && !!frame;
  const pick = async (kind: 'images' | 'folder') => { if (!has) return; const p = await bridge().pick(kind); if (p.length) { setUI({ page: 'review' }); await addSources(p); } };
  const tool_ = (t: Tool, icon: string, label: string, help: string) => <Rb big icon={icon} label={label} on={tool === t} disabled={!onReview} help={help} onClick={() => setUI({ tool: tool === t ? 'pan' : t })} />;
  const go = (p: Page) => setUI({ page: p });
  const p = series?.params ?? DEFAULT_PARAMS;
  const d = { ...DEFAULT_DETECT, ...series?.detect };
  const title = series ? (frame && page === 'review' ? `${series.name} — ${frame.name}` : series.name) : 'MoldEZ';

  return <header className="rx-top">
    <div className="rx-title">{series
      ? <input id="session-title" className="mz-title-input" defaultValue={series.name} key={series.id + series.name} aria-label="Session name" spellCheck={false}
          onBlur={e => { const v = e.target.value.trim(); if (v && v !== series.name) renameSeries(v); else e.target.value = series.name; }}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { (e.target as HTMLInputElement).value = series.name; (e.target as HTMLInputElement).blur(); } }} />
      : title}{series && frame && page === 'review' && <span className="mz-title-sub"> — {frame.name}</span>}</div>
    <div className="app-identity rx-brand">
      <strong className="app-wordmark mz-mark"><img className="brand-mascot" src="lib/mascot-nav.png" alt="MoldEZ" />
</strong>
    </div>
    <div className="rx-bar">
      <div className="rb-tabs" role="tablist">{TABS.map(t => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'sel' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
      <div className="rx-actions">
        <button type="button" className="top-icon" aria-label="Undo" title="Undo brush edit (⌘Z)" disabled={!canUndo} onClick={() => editorCmd.undo?.()}><Fa i="fa-undo" /></button>
        <button type="button" className="top-icon" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={() => editorCmd.redo?.()}><Fa i="fa-redo" /></button>
        <button type="button" className="top-icon" aria-label="Settings" title="Settings" onClick={onSettings}><Fa i="fa-cog" /></button>
      </div>
    </div>
    <FitCtx.Provider value={{ folded }}><div ref={body} className="ribbon rb-body" role="tabpanel" aria-label={tab}>
      {tab === 'File' && <>
        <Group label="Session"><Rb big icon="fa-plus-circle" label="New Session" help={HELP.newSeries} onClick={() => setUI({ naming: 'review' })} />
          <Rb big icon="fa-th-large" label="All Sessions" help={HELP.allSeries} on={page === 'home'} onClick={() => { closeSeries(); go('home'); }} /></Group>
        <Group label="Import"><Rb big icon="fa-images" label="Add Photos" disabled={!has} help={HELP.addPhotos} onClick={() => pick('images')} />
          <Rb big icon="fa-folder-open" label="Add Folder" disabled={!has} help={HELP.addFolder} onClick={() => pick('folder')} />
          <Rb big icon="fa-film" label="Time-Lapse Video" disabled={!has} help={HELP.video} onClick={onVideo} />
</Group>
        <Group label="Image"><Rb icon="fa-chevron-left" label="Previous" disabled={!onReview || idx <= 0} help={HELP.prev} onClick={() => setUI({ current: frames[idx - 1].frame.id })} />
          <Rb icon="fa-chevron-right" label="Next" disabled={!onReview || idx >= frames.length - 1} help={HELP.next} onClick={() => setUI({ current: frames[idx + 1].frame.id })} />
          <Rb icon="fa-trash-alt" label="Remove" disabled={!onReview} help={HELP.remove} onClick={() => frame && removeFrame(frame.id)} /></Group>
        <Group label="Photo"><Rb icon="fa-undo" label="Rotate Left" disabled={!onReview} help={HELP.rotate} onClick={() => { const e = frame?.edit ?? { rotate: 0, flip_h: false, flip_v: false }; frame && setPhotoEdit(frame.id, { ...e, rotate: (e.rotate + 3) % 4 }); }} />
          <Rb icon="fa-redo" label="Rotate Right" disabled={!onReview} help={HELP.rotate} onClick={() => { const e = frame?.edit ?? { rotate: 0, flip_h: false, flip_v: false }; frame && setPhotoEdit(frame.id, { ...e, rotate: (e.rotate + 1) % 4 }); }} />
          <Rb icon="fa-arrows-alt-h" label="Flip" disabled={!onReview} help={HELP.flip} on={!!frame?.edit?.flip_h} onClick={() => { const e = frame?.edit ?? { rotate: 0, flip_h: false, flip_v: false }; frame && setPhotoEdit(frame.id, { ...e, flip_h: !e.flip_h }); }} />
          <Rb icon="fa-arrows-alt-v" label="Flip Vertical" disabled={!onReview} help={HELP.flip} on={!!frame?.edit?.flip_v} onClick={() => { const e = frame?.edit ?? { rotate: 0, flip_h: false, flip_v: false }; frame && setPhotoEdit(frame.id, { ...e, flip_v: !e.flip_v }); }} />
          <Rb icon="fa-eraser" label="Reset Photo" disabled={!onReview || !frame?.edit} help={HELP.resetPhoto} onClick={() => frame && setPhotoEdit(frame.id, undefined)} /></Group>
      </>}
      {tab === 'Mask' && <>
        <Group label="Tools">{tool_('add', 'fa-paint-brush', 'Add Colony', HELP.add)}{tool_('erase', 'fa-eraser', 'Erase', HELP.erase)}{tool_('restore', 'fa-history', 'Restore Auto', HELP.restore)}</Group>
        <Group label={`Brush · ${brush}px`}><Rb icon="fa-minus-circle" label="Smaller" disabled={!onReview} help={HELP.brush} onClick={() => setUI({ brush: Math.max(2, Math.round(brush / 1.25)) })} />
          <Rb icon="fa-plus-circle" label="Larger" disabled={!onReview} help={HELP.brush} onClick={() => setUI({ brush: Math.min(240, Math.round(brush * 1.25)) })} /></Group>
        <Group label="Dish">{tool_('dish', 'fa-circle-notch', 'Adjust Dish', HELP.dish)}
          <Rb icon="fa-magic" label="Automatic Dish" disabled={!onReview || !frame?.manualDish} help={HELP.autoDish} onClick={() => frame && setManualDish(frame.id, undefined)} /></Group>
        <Group label="Edits"><Rb icon="fa-times-circle" label="Clear Edits" disabled={!onReview || !frame?.edited} help={HELP.clearEdits} onClick={() => frame && saveEdits(frame.id, null)} /></Group>
      </>}
      {tab === 'Cleanup' && <>
        <Group label="Detection"><NumField label="Sensitivity (%)" value={Math.round(p.sensitivity * 100)} min={5} max={95} help={HELP.sensitivity} onChange={v => setParams({ sensitivity: Math.min(0.95, Math.max(0.05, v / 100)) })} />
          <NumField label="Smallest colony (mm²)" value={p.min_area_mm2} min={0} step={0.1} help={HELP.minArea} onChange={v => setParams({ min_area_mm2: Math.max(0, v) })} /></Group>
        <Group label="Advanced Detection"><Rb icon="fa-sun" label="Contrast Boost" on={d.clahe} disabled={!has} help={HELP.clahe} onClick={() => setDetect({ clahe: !d.clahe })} />
          <NumField label="Boost limit" value={d.clahe_clip} min={0.5} max={10} step={0.5} help={HELP.clahe} onChange={v => setDetect({ clahe_clip: Math.min(10, Math.max(0.5, v)) })} />
          <NumField label="Boost tiles" value={d.clahe_tile} min={2} max={32} help={HELP.clahe} onChange={v => setDetect({ clahe_tile: Math.round(Math.min(32, Math.max(2, v))) })} />
          <NumField label="Dish confidence (%)" value={Math.round(d.dish_confidence * 100)} min={5} max={95} help={HELP.dishConf} onChange={v => setDetect({ dish_confidence: Math.min(0.95, Math.max(0.05, v / 100)) })} /></Group>
        <Group label="Mask"><Rb icon="fa-fill-drip" label="Fill Holes" on={p.fill_holes} disabled={!has} help={HELP.fill} onClick={() => setParams({ fill_holes: !p.fill_holes })} />
          <Rb icon="fa-lock" label="Never Shrink" on={p.keep_previous} disabled={!has} help={HELP.keep} onClick={() => setParams({ keep_previous: !p.keep_previous })} />
          <Rb icon="fa-sliders-h" label="All Settings" disabled={!has} help={HELP.allSettings} onClick={() => { go('review'); setUI({ panel: 'cleanup' }); }} /></Group>
        <Group label="Dish & Timing"><NumField label="Dish diameter (mm)" value={p.dish_mm} min={10} max={300} help={HELP.dishMm} onChange={v => setParams({ dish_mm: v })} />
          {series && <label className="rb-field" data-help={HELP.timing}><span>Image times</span><select value={series.timing.mode} onChange={e => setTiming({ ...series.timing, mode: e.target.value as 'auto' | 'interval' })}><option value="auto">Photo dates</option><option value="interval">Fixed interval</option></select></label>}
          {series?.timing.mode === 'interval' && <NumField label="Interval (min)" value={series.timing.intervalMin} min={1} help={HELP.timing} onChange={v => setTiming({ ...series.timing, intervalMin: Math.max(1, v) })} />}</Group>
        <Group label="Session"><Rb icon="fa-undo-alt" label="Reset Cleanup" disabled={!has} help={HELP.reset} onClick={() => setParams({ ...DEFAULT_PARAMS, dish_mm: p.dish_mm })} />
          <Rb icon="fa-sync" label="Re-run All" disabled={!has} help={HELP.rerun} onClick={() => reclean()} /></Group>
      </>}
      {tab === 'View' && <>
        <Group label="Overlays"><Rb icon="fa-adjust" label="Mask" on={showMask} help={HELP.showMask} onClick={() => setUI({ showMask: !showMask })} />
          <Rb icon="fa-hashtag" label="Colony Numbers" on={showLabels} help={HELP.labels} onClick={() => setUI({ showLabels: !showLabels })} />
          <Rb icon="fa-circle-notch" label="Dish Outline" on={showDish} help={HELP.dishOutline} onClick={() => setUI({ showDish: !showDish })} /></Group>
        <Group label="Framing"><Rb icon="fa-expand" label="Fit Dish" disabled={!onReview} help={HELP.fit} onClick={() => editorCmd.fit?.()} />
          <Rb icon="fa-search-plus" label="Zoom In" disabled={!onReview} help={HELP.zoom} onClick={() => editorCmd.zoomBy?.(1.4)} />
          <Rb icon="fa-search-minus" label="Zoom Out" disabled={!onReview} help={HELP.zoom} onClick={() => editorCmd.zoomBy?.(1 / 1.4)} /></Group>
        <Group label="Workspace"><Rb icon="fa-microscope" label="Review" on={page === 'review'} disabled={!has} onClick={() => go('review')} />
          <Rb icon="fa-chart-line" label="Results" on={page === 'results'} disabled={!has} onClick={() => go('results')} />
</Group>
        <Group label="Panels"><Rb icon="fa-columns" label="Quick Tools" on={quick} help={HELP.quick} onClick={() => setUI({ quickTools: !quick })} />
          <Rb icon="fa-columns" label="Preview Bar" on={preview} help={HELP.preview} onClick={() => setUI({ previewBar: !preview })} /></Group>
      </>}
      {tab === 'Live Tracking' && <>
        <Group label="Automation"><Rb big icon="fa-video" label="Live Tracking" on={page === 'live'} disabled={!has} help={HELP.live} onClick={() => go('live')} />
          <Rb big icon="fa-camera" label="Capture Now" disabled={!has || page !== 'live'} help={HELP.captureNow} onClick={() => captureNow().catch(() => {})} /></Group>
      </>}
      {tab === 'Export' && <>
        <Group label="Data"><Rb big icon="fa-file-csv" label="Images CSV" disabled={!has} help={HELP.imagesCsv} onClick={() => series && exportCsv(series, 'images')} />
          <Rb big icon="fa-file-csv" label="Colonies CSV" disabled={!has} help={HELP.coloniesCsv} onClick={() => series && exportCsv(series, 'colonies')} /></Group>
        <Group label="Report"><Rb big icon="fa-file-pdf" label="PDF Report" disabled={!has} help={HELP.pdf} onClick={() => { go('results'); requestPdf(); }} />
          <Rb big icon="fa-file-alt" label="Results Text" disabled={!has} help={HELP.text} onClick={() => series && exportText(series).catch(e => setError(e.message))} /></Group>
      </>}
    </div></FitCtx.Provider>
  </header>;
}

/* ---------- Quick Tools: compact icon palette, like an editing app's toolbar ---------- */
function QuickTools() {
  const series = useStore(s => s.series);
  const page = useUI(u => u.page), tool = useUI(u => u.tool), current = useUI(u => u.current), brush = useUI(u => u.brush), canUndo = useUI(u => u.canUndo), canRedo = useUI(u => u.canRedo);
  const showMask = useUI(u => u.showMask), showLabels = useUI(u => u.showLabels), showDish = useUI(u => u.showDish);
  const frames = series ? timeline(series) : [], idx = frames.findIndex(f => f.frame.id === current), frame = frames[idx]?.frame;
  const on = page === 'review' && !!frame;
  const ic = (label: string, icon: string, active: boolean, click: () => void, disabled = false, help?: string, key?: string) =>
    <button type="button" className={'qt-ic' + (active && !disabled ? ' on' : '')} disabled={disabled} aria-pressed={active} aria-label={label}
      title={key ? `${label} (${key})` : label} data-help={help || label} onClick={click}><Fa i={icon} /></button>;
  const t = (k: Tool, label: string, icon: string, help: string, key: string) => ic(label, icon, tool === k, () => setUI({ tool: tool === k ? 'pan' : k }), !on, help, key);
  return <nav className="rx-quick-inner mz-quick" aria-label="Quick tools">
    <div className="qt-group"><h3>Tools</h3><div className="qt-grid">
      {t('add', 'Add colony', 'fa-paint-brush', HELP.add, 'B')}{t('erase', 'Erase', 'fa-eraser', HELP.erase, 'E')}{t('restore', 'Restore auto', 'fa-history', HELP.restore, 'R')}
      {t('dish', 'Adjust dish', 'fa-circle-notch', HELP.dish, 'D')}</div></div>
    <div className="qt-group"><h3>Brush</h3><div className="qt-brush">
      {ic('Smaller brush', 'fa-minus', false, () => setUI({ brush: Math.max(2, Math.round(brush / 1.25)) }), !on, HELP.brush, '[')}
      <span className="qt-size" title="Brush size">{brush}</span>
      {ic('Larger brush', 'fa-plus', false, () => setUI({ brush: Math.min(240, Math.round(brush * 1.25)) }), !on, HELP.brush, ']')}</div></div>
    <div className="qt-group"><h3>History</h3><div className="qt-grid">
      {ic('Undo', 'fa-undo', false, () => editorCmd.undo?.(), !canUndo, HELP.undo, '⌘Z')}{ic('Redo', 'fa-redo', false, () => editorCmd.redo?.(), !canRedo, HELP.undo, '⇧⌘Z')}
      {ic('Clear edits', 'fa-times-circle', false, () => frame && saveEdits(frame.id, null), !on || !frame?.edited, HELP.clearEdits)}</div></div>
    <div className="qt-group"><h3>View</h3><div className="qt-grid">
      {ic('Zoom out', 'fa-search-minus', false, () => editorCmd.zoomBy?.(1 / 1.4), !on, HELP.zoom)}{ic('Fit dish', 'fa-expand', false, () => editorCmd.fit?.(), !on, HELP.fit, 'F')}{ic('Zoom in', 'fa-search-plus', false, () => editorCmd.zoomBy?.(1.4), !on, HELP.zoom)}
      {ic('Mask', 'fa-adjust', showMask, () => setUI({ showMask: !showMask }), false, HELP.showMask, 'M')}{ic('Colony numbers', 'fa-hashtag', showLabels, () => setUI({ showLabels: !showLabels }), false, HELP.labels)}{ic('Dish outline', 'fa-dot-circle', showDish, () => setUI({ showDish: !showDish }), false, HELP.dishOutline)}</div></div>
    {frames.length > 1 && page === 'review' &&     <div className="qt-group"><h3>Images</h3><div className="qt-pair"><button type="button" className="qt-chev" aria-label="Previous image" title="Previous image (←)" disabled={!on || idx <= 0} onClick={() => setUI({ current: frames[idx - 1].frame.id })}><Fa i="fa-chevron-left" /></button>
        <span className="qt-count">{idx + 1} of {frames.length}</span>
        <button type="button" className="qt-chev" aria-label="Next image" title="Next image (→)" disabled={!on || idx >= frames.length - 1} onClick={() => setUI({ current: frames[idx + 1].frame.id })}><Fa i="fa-chevron-right" /></button></div></div>}
  </nav>;
}
function message(series: any, frame: any, page: Page): { title?: string; text: string; needs?: boolean } {
  if (!series) return { text: 'Create a session to begin.' };
  if (!series.frames.length) return { text: 'Add dish photos, a folder, a time-lapse video, or start Live Tracking.' };
  const working = series.frames.filter((f: any) => f.status !== 'ready' && f.status !== 'error').length;
  if (working) return { title: 'Analysing', text: `${working} image${working > 1 ? 's' : ''} left. You can edit finished images meanwhile.` };
  if (page === 'review' && frame?.status === 'error') return { title: 'Analysis failed', text: frame.error, needs: true };
  if (page === 'review') return { text: 'Click a colony to select it. Paint with Add or Erase to fix the mask.' };
  return { text: 'All images analysed.' };
}

/* ---------- Preview bar ---------- */
function PreviewBar() {
  const series = useStore(s => s.series), page = useUI(u => u.page), current = useUI(u => u.current);
  const frame = series?.frames.find(f => f.id === current);
  const msg = message(series, frame, page);
  const [help, setHelp] = useState<{ label: string; what: string } | null>(null);
  useEffect(() => {
    const over = (e: MouseEvent) => {
      const el = (e.target as HTMLElement)?.closest?.('[data-help]') as HTMLElement | null;
      if (!el || el.closest('.rx-preview')) return;
      const label = el.querySelector('span')?.textContent || el.getAttribute('aria-label') || el.title || '';
      const what = el.dataset.help || '';
      setHelp(what && what !== label ? { label, what } : null);
    };
    document.addEventListener('mouseover', over); return () => document.removeEventListener('mouseover', over);
  }, []);
  return <aside className="rx-preview-inner" aria-label="Preview">
    <h3 className="rx-preview-head">Preview</h3>
    <div className={'rx-help' + (help ? ' on' : '')} aria-live="polite">{help ? <><h4>{help.label}</h4><p>{help.what}</p></> : <>{msg.title && <h4>{msg.title}</h4>}<p className={msg.needs ? 'error' : ''}>{msg.text}</p><p className="rx-help-idle">Point at any control to see what it does.</p></>}</div>

  </aside>;
}
/* ---------- panel tabs and status line ---------- */
export function PanelTabs({ tabs }: { tabs: { key: PanelTab; label: string; disabled?: boolean }[] }) {
  const tab = useUI(u => u.panel);
  return <div className="rb-tabs rx-tabs" role="tablist" aria-label="Panels">{tabs.map(t => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'sel' : ''} disabled={t.disabled} onClick={() => setUI({ panel: t.key })}>{t.label}</button>)}</div>;
}
function StatusBar() {
  const series = useStore(s => s.series), busy = useStore(s => s.busy), page = useUI(u => u.page), zoom = useUI(u => u.zoom);
  const working = series?.frames.filter(f => f.status !== 'ready' && f.status !== 'error').length ?? 0;
  const total = series?.frames.length ?? 0;
  const phrase = busy || (!series ? 'Create a session or open a recent one.' : !total ? 'Add dish photos or start Live Tracking to begin.'
    : working ? `Analysing ${total - working} of ${total}` : `${total} image${total > 1 ? 's' : ''} analysed · ${series.tracks} colon${series.tracks === 1 ? 'y' : 'ies'} tracked`);
  const live = liveRunning();
  const on = page === 'review';
  const pct = Math.round(zoom * 100);
  return <footer className="status-bar rx-status">
    <div className="sb-msg rx-status-left" role="status" aria-live="polite"><span>{phrase}</span>{(busy || working > 0) && <span className="working-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>}{live && <b className="sb-model">● Live capture running</b>}</div>
    <div className="rb-zoom rx-zoom">
      <button type="button" className="rb-icon" aria-label="Zoom out" disabled={!on} onClick={() => editorCmd.zoomBy?.(1 / 1.25)}><Fa i="fa-minus" /></button>
      <input type="range" min={25} max={1600} step={5} value={Math.min(1600, Math.max(25, pct))} disabled={!on} aria-label="Zoom" onChange={e => editorCmd.zoomTo?.(+e.target.value / 100)} />
      <button type="button" className="rb-icon" aria-label="Zoom in" disabled={!on} onClick={() => editorCmd.zoomBy?.(1.25)}><Fa i="fa-plus" /></button>
      <output>{on ? pct + '%' : '100%'}</output>
    </div>
  </footer>;
}

export function Shell({ children, panels, onSettings, onVideo }: { children: ReactNode; panels?: ReactNode; onSettings: () => void; onVideo: () => void }) {
  const quick = useUI(u => u.quickTools), preview = useUI(u => u.previewBar);
  useEffect(() => {
    const r = document.documentElement;
    r.classList.add('ribbon-ui', 'react-ui'); if (window.moldez) r.classList.add('desktop-app');
    r.dataset.quickTools = quick ? 'on' : 'off'; r.dataset.previewBar = preview ? 'on' : 'off';
  }, [quick, preview]);
  return <>
    <div className="rx-top-host"><TopBar onSettings={onSettings} onVideo={onVideo} /></div>
    <div className="shell"><div className="rx-shell">
      <div className="rx-row">
        <div className="rx-quick"><QuickTools /></div>
        <div className="rx-center mz">{children}</div>
        <div className="rx-preview"><PreviewBar /></div>
      </div>
      {panels && <div className="rx-panels">{panels}</div>}
    </div></div>
    <div className="rx-status-host"><StatusBar /></div>
  </>;
}
export { getUI };
