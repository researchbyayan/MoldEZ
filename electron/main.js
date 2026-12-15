// MoldEZ desktop shell. The window shows the React UI (MoldEZ.html + dist-ui); every heavy step runs in the
// Rust core (moldez-core), a long-lived child process spoken to in JSON lines. Image work files live in
// <userData>/series/<seriesId>/<frameId>/ and are shown in the page through file:// URLs.
const { app, BrowserWindow, screen, ipcMain, dialog, nativeTheme, shell, systemPreferences, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');

app.setName('MoldEZ');
if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'MoldEZ Dev'));
if (!app.isPackaged) process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

const ROOT = app.isPackaged ? path.join(process.resourcesPath, 'app') : path.join(__dirname, '..');
const MODELS = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '..', 'models');
const exe = n => process.platform === 'win32' ? n + '.exe' : n;
const BIN = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, process.platform === 'win32' ? 'bin-win' : 'bin');
const CORE = app.isPackaged ? path.join(BIN, exe('moldez-core')) : path.join(__dirname, '..', 'native', 'moldez-core', 'target', 'release', exe('moldez-core'));
const ORT = app.isPackaged ? path.join(process.resourcesPath, 'ort', process.platform === 'win32' ? 'onnxruntime.dll' : 'libonnxruntime.dylib')
  : path.join(__dirname, process.platform === 'win32' ? 'ort-win' : 'ort-mac', process.platform === 'win32' ? 'onnxruntime.dll' : 'libonnxruntime.dylib');
const seriesRoot = () => path.join(app.getPath('userData'), 'series');

// ---------- Rust core ----------
let core = null, pending = new Map(), nextId = 1, buffer = '';
function startCore() {
  if (core) return core;
  core = spawn(CORE, [], { env: { ...process.env, ORT_DYLIB_PATH: ORT }, stdio: ['pipe', 'pipe', 'pipe'] });
  core.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const p = pending.get(msg.id); if (!p) continue;
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.ok);
    }
  });
  core.stderr.on('data', d => console.error('[moldez-core]', String(d).trim()));
  const fail = why => { for (const p of pending.values()) p.reject(new Error(why)); pending.clear(); core = null; buffer = ''; };
  core.on('error', () => fail('The MoldEZ analysis engine is missing from this build'));
  core.on('exit', code => fail(`The analysis engine stopped (code ${code})`));
  return core;
}
function call(op, args) {
  const c = startCore(), id = nextId++;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); c.stdin.write(JSON.stringify({ id, op, ...args }) + '\n'); });
}

// ---------- helpers ----------
const IMAGE_EXT = /\.(jpe?g|png|tiff?|webp|bmp|heic|heif)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|avi|mkv|webm)$/i;
const safeId = s => /^[A-Za-z0-9_-]{1,64}$/.test(String(s)) ? String(s) : (() => { throw new Error('Bad id'); })();
const frameDir = (series, frame) => path.join(seriesRoot(), safeId(series), safeId(frame));
const run = (file, args) => new Promise((res, rej) => execFile(file, args, { maxBuffer: 64 << 20 }, (e, out, err) => e ? rej(new Error(String(err || e.message).trim())) : res(out)));

async function heicToJpeg(src, dest) {
  if (process.platform === 'darwin') { await run('/usr/bin/sips', ['-s', 'format', 'jpeg', src, '--out', dest]); return dest; }
  throw new Error('HEIC photos can only be opened on macOS. Export them as JPEG first.');
}

async function listImages(folder) {
  const out = [];
  async function walk(dir) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full); else if (IMAGE_EXT.test(e.name)) out.push(full);
    }
  }
  await walk(folder);
  return out;
}

// ---------- window ----------
let splash = null, mainWin = null;
/** Frameless, fully transparent splash: only the artwork's alpha shape, with the initializing bar under it. */
function createSplash() {
  splash = new BrowserWindow({ width: 640, height: 680, frame: false, transparent: true, resizable: false, movable: true, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, center: true, backgroundColor: '#00000000', webPreferences: { sandbox: true, contextIsolation: true } });
  splash.loadFile(path.join(__dirname, 'splash.html'));
  splash.once('ready-to-show', () => splash && splash.show());
  splash.on('closed', () => { splash = null; });
}
function bootProgress(p, text) {
  if (splash && !splash.isDestroyed()) splash.webContents.executeJavaScript(`set(${Number(p) || 0}, ${JSON.stringify(String(text || ''))})`).catch(() => {});
  if (p >= 1 && mainWin && !mainWin.isDestroyed()) {
    setTimeout(() => { mainWin.show(); mainWin.focus(); if (splash && !splash.isDestroyed()) splash.close(); }, 350);
  }
}
ipcMain.handle('moldez:boot', (_e, { p, text }) => bootProgress(p, text));

function createWindow() {
  const win = mainWin = new BrowserWindow({
    // Fit the screen's visible area (menu bar and Dock excluded) so the status bar is never hidden.
    ...(() => { const a = screen.getPrimaryDisplay().workArea; const width = Math.min(1440, a.width), height = Math.min(920, a.height);
      return { width, height, x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2) }; })(),
    minWidth: 1000, minHeight: 640, show: false,
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#ecedED',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 }, transparent: true, vibrancy: 'under-window', visualEffectState: 'active' }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#ecedED', symbolColor: '#3b3a34', height: 44 }, autoHideMenuBar: true }),
    title: 'MoldEZ', icon: path.join(__dirname, 'icon-1024.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.loadFile(path.join(ROOT, 'MoldEZ.html'));
  // Shown when the renderer reports the models are loaded (moldez:boot p=1); a fallback keeps it from staying hidden.
  setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) bootProgress(1); }, 30000);
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
}

// ---------- IPC ----------
ipcMain.handle('moldez:info', async () => ({
  version: app.getVersion(), platform: process.platform,
  models: { dish: fss.existsSync(path.join(MODELS, 'dish', 'weights.onnx')), colony: fss.existsSync(path.join(MODELS, 'colony', 'weights.onnx')) },
  dark: nativeTheme.shouldUseDarkColors,
}));
ipcMain.handle('moldez:warm', async () => {
  await call('warm', { model: path.join(MODELS, 'dish', 'weights.onnx') });
  await call('warm', { model: path.join(MODELS, 'colony', 'weights.onnx') });
  return true;
});

ipcMain.handle('moldez:pick', async (_e, kind) => {
  const props = kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'];
  const filters = kind === 'video' ? [{ name: 'Time-lapse video', extensions: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'] }]
    : kind === 'images' ? [{ name: 'Dish photos', extensions: ['jpg', 'jpeg', 'png', 'tif', 'tiff', 'webp', 'bmp', 'heic', 'heif'] }] : undefined;
  const r = await dialog.showOpenDialog({ properties: props, filters });
  if (r.canceled) return [];
  if (kind === 'folder') return listImages(r.filePaths[0]);
  return r.filePaths;
});

// Expands dropped paths: folders become their images; videos are reported separately.
ipcMain.handle('moldez:expand', async (_e, paths) => {
  const images = [], videos = [];
  for (const p of paths) {
    const st = await fs.stat(p).catch(() => null); if (!st) continue;
    if (st.isDirectory()) images.push(...await listImages(p));
    else if (IMAGE_EXT.test(p)) images.push(p); else if (VIDEO_EXT.test(p)) videos.push(p);
  }
  return { images, videos };
});

// Registers one source image as a frame: copies (or converts) it into the series folder.
ipcMain.handle('moldez:add-frame', async (_e, { series, source }) => {
  const id = crypto.randomUUID().slice(0, 12), dir = frameDir(series, id);
  await fs.mkdir(dir, { recursive: true });
  const st = await fs.stat(source);
  let dest;
  if (/\.(heic|heif)$/i.test(source)) dest = await heicToJpeg(source, path.join(dir, 'source.jpg'));
  else { dest = path.join(dir, 'source' + path.extname(source).toLowerCase()); await fs.copyFile(source, dest); }
  return { id, name: path.basename(source), source: dest, modified: st.mtimeMs };
});

// Saves a camera capture (JPEG bytes) as a new frame.
ipcMain.handle('moldez:add-capture', async (_e, { series, bytes, name }) => {
  const id = crypto.randomUUID().slice(0, 12), dir = frameDir(series, id);
  await fs.mkdir(dir, { recursive: true });
  const dest = path.join(dir, 'source.jpg');
  await fs.writeFile(dest, Buffer.from(bytes));
  return { id, name, source: dest, modified: Date.now() };
});

// Extracts one frame every `everySeconds` of video time with the bundled ffmpeg.
ipcMain.handle('moldez:video-frames', async (_e, { series, video, everySeconds }) => {
  const tmp = path.join(seriesRoot(), safeId(series), '_video-' + crypto.randomUUID().slice(0, 8));
  await fs.mkdir(tmp, { recursive: true });
  const every = Math.max(0.04, Number(everySeconds) || 1);
  await run(path.join(BIN, exe('ffmpeg')), ['-v', 'error', '-i', video, '-vf', `fps=1/${every}`, '-q:v', '2', path.join(tmp, 'f%05d.jpg')]);
  const files = (await fs.readdir(tmp)).filter(f => f.endsWith('.jpg')).sort();
  return { files: files.map(f => path.join(tmp, f)), every };
});

ipcMain.handle('moldez:analyze', async (_e, { series, frame, source, dish, detect, edit }) =>
  call('analyze', { image: source, out_dir: frameDir(series, frame), dish_model: path.join(MODELS, 'dish', 'weights.onnx'), colony_model: path.join(MODELS, 'colony', 'weights.onnx'), dish: dish || undefined, detect: detect || undefined, edit: edit || undefined }));

ipcMain.handle('moldez:clean', async (_e, { series, frame, params, previous }) =>
  call('clean', { dir: frameDir(series, frame), params, previous: previous ? frameDir(series, previous) : undefined }));

ipcMain.handle('moldez:track', async (_e, { series, frames }) => call('track', { dirs: frames.map(f => frameDir(series, f)) }));

ipcMain.handle('moldez:save-edits', async (_e, { series, frame, png }) => {
  const p = path.join(frameDir(series, frame), 'edits.png');
  if (png) await fs.writeFile(p, Buffer.from(png)); else await fs.rm(p, { force: true });
  return true;
});

ipcMain.handle('moldez:file-url', (_e, { series, frame, name }) => {
  if (!/^(crop\.jpg|overlay\.png|mask\.png|edits\.png|source\.[a-z]+)$/.test(name)) throw new Error('Bad file');
  return pathToFileURL(path.join(frameDir(series, frame), name)).href;
});

ipcMain.handle('moldez:remove-frame', async (_e, { series, frame }) => { await fs.rm(frameDir(series, frame), { recursive: true, force: true }); return true; });

// Series state (JSON written by the renderer) so work survives a restart.
ipcMain.handle('moldez:save-series', async (_e, { series, state }) => {
  const dir = path.join(seriesRoot(), safeId(series)); await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'series.json'), JSON.stringify(state));
  return true;
});
ipcMain.handle('moldez:list-series', async () => {
  const out = [];
  for (const d of await fs.readdir(seriesRoot()).catch(() => [])) {
    try { const s = JSON.parse(await fs.readFile(path.join(seriesRoot(), d, 'series.json'), 'utf8')); out.push({ id: d, name: s.name, frames: s.frames?.length || 0, updated: s.updated || 0 }); } catch {}
  }
  return out.sort((a, b) => b.updated - a.updated);
});
ipcMain.handle('moldez:load-series', async (_e, { series }) => JSON.parse(await fs.readFile(path.join(seriesRoot(), safeId(series), 'series.json'), 'utf8')));
ipcMain.handle('moldez:duplicate-series', async (_e, { series, name }) => {
  const from = path.join(seriesRoot(), safeId(series)), id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), to = path.join(seriesRoot(), id);
  await fs.cp(from, to, { recursive: true });
  // Image paths inside the session folder move with the copy.
  const text = (await fs.readFile(path.join(to, 'series.json'), 'utf8')).split(JSON.stringify(from).slice(1, -1)).join(JSON.stringify(to).slice(1, -1));
  const st = JSON.parse(text); st.id = id; st.name = name; st.created = st.updated = Date.now();
  await fs.writeFile(path.join(to, 'series.json'), JSON.stringify(st));
  return { id };
});
ipcMain.handle('moldez:delete-series', async (_e, { series }) => { await fs.rm(path.join(seriesRoot(), safeId(series)), { recursive: true, force: true }); return true; });

ipcMain.handle('moldez:save-file', async (_e, { name, data, filters }) => {
  const r = await dialog.showSaveDialog({ defaultPath: name, filters });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, typeof data === 'string' ? data : Buffer.from(data));
  return r.filePath;
});
ipcMain.handle('moldez:reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('moldez:camera-access', async () => {
  if (process.platform !== 'darwin') return true;
  const s = systemPreferences.getMediaAccessStatus('camera');
  return s === 'granted' || (s === 'not-determined' && systemPreferences.askForMediaAccess('camera'));
});

// Keeps the Mac awake while a live capture session runs.
let blocker = null;
ipcMain.handle('moldez:keep-awake', (_e, on) => { if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension'); if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; } return on; });

app.whenReady().then(() => { createSplash(); startCore(); createWindow(); });
app.on('window-all-closed', () => { core?.stdin.end(); app.quit(); });
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
