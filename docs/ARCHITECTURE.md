# MoldEZ: System Architecture and Features

MoldEZ is a desktop app that measures fungal colonies on Petri dishes. You give it photos of a dish. It finds the dish, outlines every colony, measures each one, follows the colonies from photo to photo, and produces charts, tables and reports.

The app runs fully offline. Both detection models run on the computer, and no photo leaves the machine.

---

## 1. System architecture

### 1.1 The big picture

MoldEZ is split into three parts that each do one job:

```
┌──────────────────────────────────────────────────────────────────────┐
│  USER INTERFACE  (React 19 + TypeScript, built with Vite)            │
│  src/*.tsx  ·  dist-ui/moldez-ui.js                                  │
│  Toolbar, image viewer, brush editor, charts, tables, PDF/CSV export │
└───────────────▲───────────────────────────────────┬──────────────────┘
                │ results, file URLs                │ window.moldez.*  (preload bridge)
                │                                   ▼
┌───────────────┴──────────────────────────────────────────────────────┐
│  DESKTOP SHELL  (Electron 31, electron/main.js)                      │
│  Windows, file dialogs, session storage on disk, camera permission,  │
│  video frame extraction (bundled ffmpeg), HEIC conversion            │
└───────────────▲───────────────────────────────────┬──────────────────┘
                │ one JSON reply per line           │ one JSON request per line (stdin)
                │ (stdout)                          ▼
┌───────────────┴──────────────────────────────────────────────────────┐
│  ANALYSIS ENGINE  (Rust, native/moldez-core)                         │
│  ONNX Runtime models → dish fitting → mask cleanup → measurement     │
│  → colony tracking                                                   │
│  models/dish/weights.onnx   models/colony/weights.onnx               │
└──────────────────────────────────────────────────────────────────────┘
```

- **User interface (React):** draws everything you see and keeps the session state in memory. It never touches the file system or the models directly.
- **Desktop shell (Electron):** the go-between. It opens files, stores sessions, starts the analysis engine and passes messages between the interface and the engine.
- **Analysis engine (Rust):** does all the heavy work: running the models, finding the dish, cleaning the mask, measuring colonies and matching them over time.

### 1.2 How the parts talk to each other

**Interface ↔ Electron.**
- `electron/preload.js` exposes a small, fixed set of functions to the page as `window.moldez`. Examples are `addFrame`, `analyze`, `clean`, `track`, `saveSeries` and `saveFile`.
- Each function maps to one `ipcMain.handle('moldez:…')` handler in `electron/main.js`.
- The page runs with `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`. It can only call these functions and cannot run arbitrary system code.

**Electron ↔ Rust engine.**
- The engine is started once, as a long-lived child process: the `moldez-core` executable.
- Electron writes one JSON request per line to its input, for example `{"id": 7, "op": "clean", "dir": "...", "params": {...}}`.
- The engine answers with one JSON line on its output, carrying the same `id`: either `{"ok": ...}` or `{"error": "..."}`.
- Requests are matched to replies by `id`, so several can be in flight at once.
- If the engine stops, every waiting request fails with a clear message, and the engine is restarted on the next call.

| Engine operation | What it does |
|---|---|
| `analyze` | Runs the dish model, fits the dish edge, crops a square around the dish, runs the colony model on the crop |
| `clean` | Turns colony probabilities into a clean mask, applies hand edits, measures every colony |
| `track` | Matches colonies across all images of a session |
| `warm` | Loads a model into memory ahead of time so the first analysis is quick |
| `version` | Reports the engine version |

### 1.3 The analysis pipeline, step by step

1. **Import.**
   - Photos are copied into the session folder.
   - HEIC photos are converted to JPEG, using `sips` on macOS.
   - Videos are cut into still frames with the bundled `ffmpeg`, at one frame every N seconds.
   - Photo dates are read so they can serve as time stamps.
2. **Find the dish** (`analyze.rs`, `dishfit.rs`).
   - The photo is converted to grayscale, resized to 512 × 512 and normalised (`prep.rs`).
   - The dish model outputs a dish mask.
   - The engine finds dish-sized regions, fills their holes and fits an ellipse to the region.
   - Regions cut off by the frame edge, or not shaped like an ellipse, are rejected.
3. **Crop.**
   - The photo is cropped to a 1024 × 1024 square centred on the dish, with a 4% margin.
   - Every later step works on this crop. So every image in a time-lapse shares the same dish-centred frame, even if the camera moved slightly.
4. **Find the colonies.**
   - The colony model runs on the crop. Contrast Boost (CLAHE) is applied first when turned on.
   - The result is a probability map, `prob.png`.
5. **Clean the mask** (`clean.rs`, `mask.rs`):
   1. Probabilities are scaled up to the crop size smoothly (bilinear), so edges are not blocky.
   2. Pixels above `1 − Sensitivity` count as colony.
   3. Only pixels inside the dish are kept, minus the *Ignore dish rim* band.
   4. *Bridge gaps* (morphological closing), then *Remove specks* (morphological opening).
   5. *Fill holes*, if on.
   6. Colonies smaller than *Smallest colony* are dropped.
   7. *Smooth outlines*.
   8. *Never shrink*, if on, adds back area from the previous image.
   9. Hand edits (`edits.png`) are applied last, on top of everything.
6. **Measure.**
   - The scale is mm per pixel = plate diameter ÷ fitted dish width in pixels.
   - Each colony gets:
     - area (mm²);
     - equivalent diameter, 2·√(area/π);
     - maximum radius;
     - perimeter, corrected for pixel staircase edges;
     - circularity, 4π·area/perimeter²;
     - centre point.
   - Each image gets total colony area, dish area and coverage %.
7. **Track** (`track.rs`). Colonies are matched to the previous image by pixel overlap:
   - A colony takes the number of the old colony it overlaps most.
   - If two colonies claim the same old colony, the larger overlap wins.
   - A colony overlapping several old ones (colonies that grew together) keeps the largest one's number and records the merge.
   - A colony with no overlap is matched to the nearest centre point within a short distance, or else gets a new number.
8. **Analyse over time** (in the interface, `Results.tsx`).
   - Time comes from photo dates, or from a fixed interval you set.
   - Growth rates are least-squares line fits through every image in which a colony appears:
     - area growth in mm²/day;
     - radial growth in mm/day.

### 1.4 The detection models

| | Dish finder | Colony segmenter |
|---|---|---|
| File | `models/dish/weights.onnx` (≈17 MB) | `models/colony/weights.onnx` (≈17 MB) |
| Type | DeepLabV3+ semantic segmentation | DeepLabV3+ semantic segmentation |
| Trained on | Grayscale dish photos (Roboflow dataset, version 4) | Grayscale, CLAHE-equalised photos |
| Input | 512 × 512, 3-channel, ImageNet-normalised | Same |
| Runtime | ONNX Runtime, loaded through the Rust `ort` library | Same |

- **History.** These are the same two models Mark IV used through Roboflow's online service. They now ship inside the app and run locally, so no internet, account or API key is needed.
- **Input preparation.** The app prepares each photo exactly the way the models were trained.
- **Accuracy of that preparation.** It was checked against the colony dataset's hand-drawn masks. With ImageNet normalisation the overlap score (IoU) was 0.96, against 0.68 without it.
- **Loading.** ONNX Runtime ships with the app as `libonnxruntime.dylib` on macOS or `onnxruntime.dll` on Windows. Each model is loaded once and kept in memory.

### 1.5 Where data is stored

Each session is a folder on disk, inside the app's user-data folder:

```
<userData>/series/<sessionId>/
├── series.json            session name, settings, image list, times, results
└── <imageId>/
    ├── source.jpg         the imported photo
    ├── crop.jpg           1024 × 1024 dish-centred crop
    ├── dish.json          fitted dish ellipse (photo and crop coordinates)
    ├── prob.png           colony probabilities from the model
    ├── edits.png          hand edits (added and erased pixels), if any
    ├── mask.png           final colony mask
    ├── labels.png         one number per colony (16-bit)
    └── overlay.png        coloured fill and outline used for display
```

- Sessions are saved automatically and listed on the home screen.
- All measurements are stored in millimetres. The mm / cm setting only changes how numbers are shown, typed and exported.

### 1.6 Source code map

| Path | Role |
|---|---|
| `electron/main.js` | Electron main process: windows, splash, IPC handlers, engine process, storage, ffmpeg |
| `electron/preload.js` | The safe bridge (`window.moldez`) between page and main process |
| `electron/splash.html` | Start-up splash with a loading bar |
| `src/main.tsx`, `src/App.tsx` | App start, home screen, session naming, settings |
| `src/Shell.tsx` | Toolbar (ribbon), quick tools, preview bar, cleanup slider panel |
| `src/Review.tsx` | Review page and bottom tabs (Images, Visualization, Measurements, Compare) |
| `src/Editor.tsx` | Image viewer and editor: zoom, pan, brush, eraser, dish adjust, undo/redo |
| `src/Results.tsx` | Session-wide analysis, growth fits, charts, CSV/text/PDF export |
| `src/Viz.tsx` | Area Breakdown and Area Trend charts, chart download menu |
| `src/Live.tsx` | Live Tracking: timed camera capture and growth alerts |
| `src/store.ts`, `src/ui.ts` | Session state and interface state (small stores using `useSyncExternalStore`) |
| `src/format.ts` | Number formatting and mm/cm conversion |
| `src/help.ts` | Help text shown in the preview bar when pointing at a control |
| `native/moldez-core/src/main.rs` | Engine entry point: the JSON-lines loop |
| `…/analyze.rs` | Dish detection, crop and colony model pass |
| `…/dishfit.rs` | Ellipse fitting of the dish rim |
| `…/prep.rs` | Model input preparation (grayscale, resize, normalise, CLAHE) |
| `…/onnx.rs` | ONNX Runtime wrapper and model cache |
| `…/clean.rs`, `…/mask.rs` | Mask cleanup and colony measurement |
| `…/track.rs` | Colony matching across images |
| `…/imageio.rs` | Image loading (orientation, formats) |

### 1.7 Technology

| Layer | Technology |
|---|---|
| Desktop shell | Electron 31 |
| Interface | React 19, TypeScript, Vite (one bundled script and stylesheet) |
| Charts | Hand-written SVG (no chart library) |
| PDF | jsPDF |
| Engine | Rust: `ort` (ONNX Runtime), `image`, `ndarray`, `serde_json` |
| Models | DeepLabV3+ in ONNX format |
| Video | Bundled ffmpeg / ffprobe |
| Font and icons | Lexend; Font Awesome 5 |

---

## 2. Features

### 2.1 Layout

The window is arranged like an office app:

- a **toolbar (ribbon)** across the top, with tabs;
- **quick tools** on the left;
- the **image** in the middle;
- a **preview bar** on the right;
- **tabs** under the image for images, charts, measurements and comparisons.

Pointing at any control shows a short explanation in the preview bar.

### 2.2 Home and sessions

- Each experiment is a **session**, with its own images, settings, edits and results.
- The home screen shows a short animated tour, and a list of **recent sessions** that can be opened, renamed, copied or deleted.
- When you create a session, the app asks you to name it straight away.
- Everything is saved automatically.

### 2.3 Importing images (File tab)

- **Add Photos:** JPEG, PNG, TIFF, WebP, BMP or HEIC.
- **Add Folder:** every image in a folder.
- **Time-Lapse Video:** takes one still frame every chosen number of seconds from MP4, MOV, AVI, MKV or WebM files.
- **Previous / Next / Remove:** move between images or remove one.
- **Photo:** rotate or flip a photo before it is analysed.

### 2.4 Image viewer

- Shows the dish crop with the colony mask (pink), the dish outline (green) and colony numbers.
- **Zoom** with + / − or the zoom slider in the status bar, or pinch on a trackpad.
- The mouse wheel scrolls the page, not the image.
- The image always stays inside its frame.

### 2.5 Checking and correcting (Mask tab and quick tools)

- **Add Colony / Erase:** paint the mask by hand.
  - New strokes show in **blue** while the mask is rebuilt, then turn **pink** like the rest of the mask.
  - Smaller / Larger (or the [ and ] keys) change the brush size.
- **Restore Auto:** removes every hand edit on this image in one click.
- **Adjust Dish:** drag or resize the dish outline if the model got it wrong. **Automatic Dish** puts the detected outline back.
- **Undo / Redo** cover every edit.
- **Keyboard shortcuts:**

  | Key | Action |
  |---|---|
  | B | Add colony |
  | E | Erase |
  | R | Restore auto |
  | D | Adjust dish |
  | H, or hold Space | Pan |
  | ⌘Z | Undo |
  | ← / → | Previous / next image |

### 2.6 Cleanup settings (Cleanup tab)

The groups appear in this order:

| Group | Settings |
|---|---|
| **Dish & Timing** | **Plate diameter**, which sets the scale for every measurement. Image times: from photo dates, or a fixed interval in minutes. |
| **Detection** | **Sensitivity**: how faint growth can be and still count. **Smallest colony**: drops tiny detections. |
| **Advanced Detection** | **Contrast Boost** (CLAHE) with Boost limit and Boost tiles, for uneven lighting. **Dish confidence**. |
| **Mask** | **Fill Holes**: pale centres and spore rings count as colony. **Never Shrink**: keeps area from the previous image, so glare or focus changes don't erase growth. |
| **Refine** | Remove specks · Bridge gaps · Smooth outlines · Ignore dish rim |
| **Fine-Tune** | **All Sliders**: opens every cleanup setting as a slider panel under the toolbar. You can drag a slider and watch the mask update, with a one-line explanation under each. |
| **Session** | **Reset Cleanup**: back to defaults; hand edits are kept. **Re-run All**: applies the settings to every image again. |

All cleanup settings apply to every image in the session, and hand edits stay on top.

### 2.7 View tab

- Turn overlays on or off: **Mask**, **Colony Numbers**, **Dish Outline**.
- **Fit Dish**, **Zoom In** and **Zoom Out**.
- Show or hide the **Quick Tools** and **Preview Bar** panels.

### 2.8 Preview bar

- Shows help for the control under the pointer, and app messages.
- Always shows a small **Area Breakdown** for the current image: the share of the dish covered by culture versus clean dish.

### 2.9 Images tab

- One card per image, with a square thumbnail of the dish, its time, coverage % and colony count. Click a card to open that image.
- Buttons to add photos, a folder or a time-lapse video.

### 2.10 Visualization tab

Two large charts, one above the other:

- **Area Breakdown:**
  - A donut of culture versus clean dish for the current image.
  - Shows the area of each part, the dish area and the colony count.
- **Area Trend:**
  - Culture area for every image in the session.
  - Pointing at a dot shows a card with a thumbnail, culture area, coverage, colonies and the change since the previous image.
  - Clicking a dot opens that image.
- **Downloads:** each chart has a **download button** (⬇) at the top right. It offers the chart as a **PNG image** or its numbers as a **CSV table**.

### 2.11 Measurements tab

**This image:**
- Coverage, colony count, colony area, elapsed time, and the scale (µm per pixel).
- One table row per colony: area, diameter and circularity. Merged colonies are listed.

**Whole Session:**
- **Summary figures:** number of images and time span, final coverage, coverage growth per day, colonies tracked, and fastest radial growth.
- **A chart over time** that can switch between:
  - coverage;
  - total area;
  - colony count;
  - area per colony;
  - radius per colony.
- **Colony Growth table:** for every colony, when it was first and last seen, how many images it appears in, its final area, and its **area growth (mm²/day)** and **radial growth (mm/day)**. Both growth rates come from a least-squares line fit.

### 2.12 Compare tab

Compares two images side by side, with the change in area and the growth rate between them. It needs at least two analysed images, so it is greyed out with only one image.

### 2.13 Live Tracking

- Uses a connected camera to take a photo at a set interval, for a set number of photos.
- Each photo is analysed as it arrives.
- A **growth alert** can be set to fire when culture area grows past a chosen amount.
- The computer is kept awake while tracking runs.

### 2.14 Exporting (Export tab)

- **PDF Report:**
  - summary;
  - charts;
  - the colony growth table;
  - a table of images;
  - thumbnail images with the mask drawn on.
- **CSV (per image):** time, elapsed hours, coverage, colony count, total area, dish area, how the dish was found, and whether it was edited.
- **CSV (per colony):** area, equivalent diameter, maximum radius, perimeter, circularity, position, share of hand-edited pixels, and merges.
- **Text summary:** a plain-text results summary.
- **Charts:** every chart can also be saved on its own as PNG or CSV.

All exports use the unit chosen in Settings: mm and mm², or cm and cm².

### 2.15 Settings

- **Measurements:**
  - Units, **mm · mm²** or **cm · cm²**.
  - This changes every number shown, typed and exported.
  - Stored data is always kept in mm.
- **Appearance:** light, dark or system theme, and Glass surfaces (soft translucent controls around the image).
- **About:** version information.

---

## 3. Compared with MoldEZ Mark IV

| | Mark IV (Python / PySide6) | Current app (Electron + Rust) |
|---|---|---|
| Platforms | Separate Windows (Tkinter) and macOS (PySide6) programs | One code base for both (tested on macOS so far) |
| Detection | Roboflow cloud models, internet and API key needed | Same models as ONNX files, run locally |
| Scale | Dish pixel count vs. πr² of the typed diameter | Fitted dish ellipse and typed diameter |
| Coverage | Pixel ratio × 1.05, can exceed 100% | Pixel ratio with a correction factor, capped at 100% |
| Pie chart | Slices scaled by 1.03 and 0.97 | True split |
| Colonies | One total area | Each colony measured and tracked |
| Cleanup | None | Seven settings plus brush and eraser |
| Trend | Last 10 analyses | Every image |
| Growth | Pairwise difference | Fitted rate per colony, plus pairwise comparison |
| PDF | One table | Full report with charts and images |
| CSV | None | Per image and per colony |
