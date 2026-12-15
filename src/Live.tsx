// Live capture: photographs the dish from a connected camera on a schedule and adds each photo to the
// series, where it is analysed like any imported image. The session lives in a module-level controller so it
// keeps running while the user reviews or edits other images.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { bridge } from './api';
import { I } from './icons';
import { addFrameRecord, getState, setError, subscribeStore, timeline, useStore } from './store';
import { AU, fmtHours, fromA, nA } from './format';

type Alert = { on: boolean; amount: number; unit: 'mm2' | 'pct'; stop: boolean };
type Session = {
  running: boolean; seriesId: string; intervalMin: number; limit: number; taken: number;
  next: number; started: number; lastError: string; alert: Alert; alerted: boolean;
};
const loadAlert = (): Alert => { try { return { on: false, amount: 50, unit: 'mm2', stop: false, ...JSON.parse(localStorage.getItem('moldez.alert') || '{}') }; } catch { return { on: false, amount: 50, unit: 'mm2', stop: false }; } };

/** Area growth since the first analysed image of the session: mm² and % of the starting area. */
export function areaGrowth() {
  const s = getState().series; if (!s) return null;
  const done = timeline(s).filter(t => t.frame.result);
  if (done.length < 2) return null;
  const a0 = done[0].frame.result!.total_area_mm2, a1 = done[done.length - 1].frame.result!.total_area_mm2;
  return { mm2: a1 - a0, pct: a0 > 0 ? (a1 - a0) / a0 * 100 : null };
}
// Growth alert: checked whenever an analysis lands, so it fires even while another page is open.
subscribeStore(() => {
  if (!session?.running || session.alerted || !session.alert.on) return;
  const g = areaGrowth(); if (!g) return;
  const v = session.alert.unit === 'mm2' ? g.mm2 : g.pct;
  const limit = session.alert.unit === 'mm2' ? fromA(session.alert.amount) : session.alert.amount;
  if (v === null || v < limit) return;
  session.alerted = true;
  const msg = `Colony area has grown by ${session.alert.unit === 'mm2' ? nA(g.mm2) + ' ' + AU() : g.pct!.toFixed(1) + '%'}, past your ${session.alert.amount}${session.alert.unit === 'mm2' ? ' ' + AU() : '%'} alert.`;
  try { new Notification('MoldEZ growth alert', { body: msg }); } catch { /* notifications unavailable */ }
  setError(msg);
  if (session.alert.stop) stop(); else emit();
});
let stream: MediaStream | null = null;
let deviceId = localStorage.getItem('moldez.camera') || '';
let session: Session | null = null;
let timer = 0;
const subs = new Set<() => void>();
let snap: { session: Session | null; stream: MediaStream | null; deviceId: string } = { session, stream, deviceId };
const emit = () => { snap = { session: session && { ...session }, stream, deviceId }; subs.forEach(f => f()); };
const useLive = () => useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => snap);

async function openCamera(id: string) {
  if (!(await bridge().cameraAccess())) throw new Error('Camera access is off for MoldEZ. Allow it in System Settings › Privacy & Security › Camera.');
  stream?.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: id ? { exact: id } : undefined, width: { ideal: 4096 }, height: { ideal: 3072 } }, audio: false });
  deviceId = stream.getVideoTracks()[0]?.getSettings().deviceId || id;
  localStorage.setItem('moldez.camera', deviceId);
  emit();
}
function closeCamera() { if (session?.running) return; stream?.getTracks().forEach(t => t.stop()); stream = null; emit(); }

async function grab(): Promise<ArrayBuffer> {
  if (!stream) throw new Error('No camera');
  const track = stream.getVideoTracks()[0];
  const ImageCaptureCtor = (window as any).ImageCapture;
  let bmp: ImageBitmap;
  if (ImageCaptureCtor) bmp = await new ImageCaptureCtor(track).grabFrame();
  else {
    const v = document.createElement('video'); v.srcObject = stream; v.muted = true; await v.play();
    bmp = await createImageBitmap(v); v.pause();
  }
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0); bmp.close();
  const blob: Blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Capture failed')), 'image/jpeg', 0.94));
  return blob.arrayBuffer();
}

export const liveRunning = () => !!session?.running;

export async function captureNow() {
  const s = getState().series; if (!s) return;
  const bytes = await grab();
  const when = new Date();
  const name = `Capture ${when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  const r = await bridge().addCapture({ series: s.id, bytes, name });
  addFrameRecord(r, when.getTime(), 'camera');
}

function schedule() {
  clearTimeout(timer);
  if (!session?.running) return;
  timer = window.setTimeout(tick, Math.max(0, session.next - Date.now()));
}
async function tick() {
  if (!session?.running) return;
  if (getState().series?.id !== session.seriesId) { stop('The session was closed'); return; }
  try { await captureNow(); session.taken++; session.lastError = ''; }
  catch (e) { session.lastError = (e as Error).message; }
  if (session.limit > 0 && session.taken >= session.limit) { stop(); return; }
  session.next += session.intervalMin * 60000;
  if (session.next < Date.now()) session.next = Date.now() + session.intervalMin * 60000; // after sleep, don't burst
  emit(); schedule();
}
function start(intervalMin: number, limit: number, alert: Alert) {
  const s = getState().series; if (!s || !stream) return;
  session = { running: true, seriesId: s.id, intervalMin, limit, taken: 0, next: Date.now(), started: Date.now(), lastError: '', alert, alerted: false };
  bridge().keepAwake(true); emit(); schedule();
}
function stop(why?: string) {
  if (session) session.running = false;
  clearTimeout(timer); bridge().keepAwake(false);
  if (why) setError(why);
  emit();
}

export function Live() {
  const series = useStore(s => s.series)!;
  const live = useLive();
  const video = useRef<HTMLVideoElement>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [interval, setIntervalMin] = useState(() => +(localStorage.getItem('moldez.liveInterval') || 30));
  const [limit, setLimit] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState<Alert>(loadAlert);
  useEffect(() => { localStorage.setItem('moldez.alert', JSON.stringify(alert)); }, [alert]);
  const growth = areaGrowth();

  useEffect(() => { localStorage.setItem('moldez.liveInterval', String(interval)); }, [interval]);
  useEffect(() => {
    openCamera(deviceId).then(() => navigator.mediaDevices.enumerateDevices()).then(d => setDevices(d.filter(x => x.kind === 'videoinput'))).catch(e => setError(e.message));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); closeCamera(); };
  }, []);
  useEffect(() => { if (video.current && live.stream && video.current.srcObject !== live.stream) { video.current.srcObject = live.stream; video.current.play().catch(() => {}); } }, [live.stream]);

  const s = live.session;
  const running = !!s?.running && s.seriesId === series.id;
  const settings = live.stream?.getVideoTracks()[0]?.getSettings();
  const captures = timeline(series).filter(t => t.frame.timeSource === 'camera');
  const latest = captures[captures.length - 1]?.frame;
  const left = s && running ? Math.max(0, s.next - now) : 0;

  return (
    <div className="live">
      <section className="panel live-preview">
        <div className="panel-head"><h3>Camera</h3>
          {running && <span className="pill rec"><i />Capturing · next in {fmtCountdown(left)}</span>}
          <div className="grow" />
          {settings?.width && <span className="muted small">{settings.width} × {settings.height}</span>}
        </div>
        <div className="video-wrap">
          <video ref={video} muted playsInline />
          {!live.stream && <div className="mz-msg"><I.camera />Connecting to camera…</div>}
          <div className="guide" aria-hidden="true" />
        </div>
        <p className="muted small">Fit the whole dish inside the circle. Fix the camera and lighting for the whole session, and keep the lid free of condensation.</p>
      </section>

      <section className="panel live-controls">
        <div className="panel-head"><h3>Live Tracking</h3></div>
        <div className="side-body">
          <label className="field"><span>Camera</span>
            <select value={live.deviceId} disabled={running} onChange={e => openCamera(e.target.value).catch(err => setError(err.message))}>
              {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Camera'}</option>)}
            </select></label>
          <label className="field"><span>Photo every</span><div className="unit"><input type="number" min={1} max={1440} value={interval} disabled={running} onChange={e => setIntervalMin(Math.max(1, +e.target.value))} /><em>min</em></div></label>
          <label className="field"><span>Stop after</span><div className="unit"><input type="number" min={0} value={limit} disabled={running} onChange={e => setLimit(Math.max(0, +e.target.value))} /><em>{limit ? 'photos' : 'never'}</em></div></label>
          {limit > 0 && <p className="muted small">Runs for {fmtHours((limit - 1) * interval / 60)}.</p>}
          <h4 className="mz-sub">Growth Alert</h4>
          <label className="check"><input type="checkbox" checked={alert.on} disabled={running} onChange={e => setAlert(a => ({ ...a, on: e.target.checked }))} />Alert when colony area grows by</label>
          <div className="row">
            <div className="unit"><input type="number" min={0} step="any" value={alert.amount} disabled={running || !alert.on} onChange={e => setAlert(a => ({ ...a, amount: Math.max(0, +e.target.value) }))} /></div>
            <select value={alert.unit} disabled={running || !alert.on} onChange={e => setAlert(a => ({ ...a, unit: e.target.value as Alert['unit'] }))}>
              <option value="mm2">{AU()}</option><option value="pct">% of start</option></select>
          </div>
          <label className="check"><input type="checkbox" checked={alert.stop} disabled={running || !alert.on} onChange={e => setAlert(a => ({ ...a, stop: e.target.checked }))} />Stop the session when it does</label>
          {growth && <p className="muted small">Growth so far: {growth.mm2 >= 0 ? '+' : ''}{nA(growth.mm2)} {AU()}{growth.pct !== null ? ` (${growth.pct >= 0 ? '+' : ''}${growth.pct.toFixed(1)}%)` : ''}{running && s?.alerted ? ' · alert sent' : ''}</p>}
          <div className="row">
            {running
              ? <button className="danger" onClick={() => stop()}><I.stop size={16} />Stop Session</button>
              : <button className="primary" disabled={!live.stream} onClick={() => start(interval, limit, alert)}><I.play size={16} />Start Session</button>}
            <button disabled={!live.stream || busy} onClick={async () => { setBusy(true); try { await captureNow(); } catch (e) { setError((e as Error).message); } setBusy(false); }}><I.camera size={16} />Capture Now</button>
          </div>
          {running && s && <div className="session">
            <div><small>Photos</small><b>{s.taken}{s.limit ? ` / ${s.limit}` : ''}</b></div>
            <div><small>Running</small><b>{fmtHours((now - s.started) / 3.6e6)}</b></div>
            {s.lastError && <p className="error small"><I.alert size={14} />{s.lastError}</p>}
          </div>}
          <p className="muted small">The computer stays awake while a session runs. Each photo is analysed as soon as it is taken, and the growth curves update.</p>
          {latest?.result && <div className="latest">
            <h4>Latest Photo</h4>
            <div className="stats">
              <div><small>Coverage</small><b>{latest.result.coverage_pct.toFixed(2)}<em>%</em></b></div>
              <div><small>Colonies</small><b>{latest.result.colony_count}</b></div>
            </div>
          </div>}
        </div>
      </section>
    </div>
  );
}

function fmtCountdown(ms: number) {
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${String(x).padStart(2, '0')}s` : `${x}s`;
}
