<p align="center"><img src="assets/brand/banner.png" alt="MoldEZ" width="560"></p>

<p align="center"><b>Fungal colony analysis for Petri dish photos. Offline, on your own computer.</b><br>
Version 4.5.0 · macOS (Apple silicon and Intel) · Windows</p>

<p align="center"><a href="https://researchbyayan.github.io/MoldEZ/">Website</a> · <a href="https://github.com/researchbyayan/MoldEZ/releases/latest">Download</a> · <a href="docs/ARCHITECTURE.md">Architecture</a></p>

<p align="center"><img src="website/img/02-review.jpg" alt="MoldEZ showing a dish with its colony outlined" width="860"></p>

MoldEZ finds the dish in a photo, outlines every colony, measures each one in real units and follows it across a series of photos. Both detection models run locally through ONNX Runtime, so no photo leaves the machine and no internet connection is needed.

## Download

| Computer | File |
|---|---|
| Mac with Apple silicon (M1 and later) | `MoldEZ-4.5.0-mac-arm64.dmg` |
| Mac with Intel | `MoldEZ-4.5.0-mac-x64.dmg` |
| Windows 10 or 11, 64-bit | `MoldEZ-4.5.0-win-x64.exe` |

All three are on the [releases page](https://github.com/researchbyayan/MoldEZ/releases/latest). The Mac builds are not notarized yet: on first launch, right-click MoldEZ in Applications and choose **Open**.

## Features

- **Automatic detection.** A dish model fits the plate edge and a colony model outlines every colony.
- **Real measurements.** Area, diameter, circularity and coverage per colony, in mm or cm, from the plate diameter you set.
- **Growth over time.** Import photos, a folder or a time-lapse video. Colonies are matched across images and growth is fitted.
- **Hand corrections.** Paint, erase or move the dish outline. Edits stay on top of any cleanup change.
- **Cleanup controls.** Sensitivity, speck removal, gap bridging, smoothing and rim exclusion, all in one fold-out.
- **Live tracking.** Capture and analyse a dish from a camera on a schedule.
- **Exports.** PDF report, images CSV, colonies CSV, results text, and a PNG or CSV for every chart.

## Build from source

Needs Node 20+, Rust (stable) and, on macOS, Xcode command line tools.

```bash
npm install && (cd electron && npm install)
npm run build          # Rust core, type check, interface
npm start              # run the app in development
```

Installers: `cd electron && npm run dist:mac` (copy the core for each architecture into `electron/core-mac/arm64` and `electron/core-mac/x64` first). The Windows installer is built by the `Windows build` GitHub Actions workflow on every `v*` tag.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the app is put together.

## Repository layout

| Path | What it holds |
|---|---|
| `src/` | React interface (TypeScript) |
| `electron/` | Desktop shell, preload bridge, packaging |
| `native/moldez-core/` | Rust image engine and ONNX inference |
| `models/` | Dish and colony models (ONNX) |
| `website/` | GitHub Pages site |
| `assets/brand/` | Logos, banners, mascot and installer art |
| `legacy/mark-iv/` | Source of MoldEZ Mark IV (Python), kept for reference |

## Authors

Mohammed Ayan Mahmood, Primary Developer, Department of Chemistry
Dr. Kafi R. Rahman, Department of Computer and Data Sciences
Dr. Hajeewaka C. Mendis, Department of Agricultural and Biological Sciences

Model contributors: M. Raahim, M. T. Ibn Alam, A. Bukhari, M. McGowin, H. Momeni, E. Thompson

Developed under the TruScholars Summer Undergraduate Research Program, Truman State University.

## License

© 2026 Office of Student Research, Truman State University. See [LICENSE](LICENSE).
