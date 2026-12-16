<p align="center"><img src="website/img/icon-512.png" alt="MoldEZ" width="120"></p>

<h1 align="center">MoldEZ</h1>

<p align="center"><b>Fungal Colony Analysis for Petri Dish Photos.</b></p>

<p align="center">
  <a href="https://github.com/researchbyayan/MoldEZ/releases/latest">Download</a> &nbsp;·&nbsp;
  <a href="https://researchbyayan.github.io/MoldEZ/">Website</a> &nbsp;·&nbsp;
  <a href="#see-it-in-action">Features</a> &nbsp;·&nbsp;
  <a href="docs/ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <a href="https://github.com/researchbyayan/MoldEZ/releases/latest"><img src="assets/readme/readme-get-macos.svg" width="166" height="30" alt="Download for macOS"></a>
  &nbsp;
  <a href="https://github.com/researchbyayan/MoldEZ/releases/latest"><img src="assets/readme/readme-get-windows.svg" width="184" height="30" alt="Download for Windows"></a>
</p>

<p align="center">
  <a href="https://github.com/researchbyayan/MoldEZ/releases/latest"><img src="https://img.shields.io/github/v/release/researchbyayan/MoldEZ?label=release&color=0071e3" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-0071e3" alt="Platforms: macOS, Windows">
  <a href="https://github.com/researchbyayan/MoldEZ/actions/workflows/windows.yml"><img src="https://img.shields.io/github/actions/workflow/status/researchbyayan/MoldEZ/windows.yml?label=build" alt="Build status"></a>
  <br>
  <img src="https://img.shields.io/badge/rust-core-dea584?logo=rust&logoColor=white" alt="Rust core">
  <img src="https://img.shields.io/badge/onnx-runtime-005ced?logo=onnx&logoColor=white" alt="ONNX Runtime">
  <img src="https://img.shields.io/badge/electron-31-47848f?logo=electron&logoColor=white" alt="Electron 31">
  <img src="https://img.shields.io/badge/react-19-149eca?logo=react&logoColor=white" alt="React 19">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Truman%20State-4c1" alt="License: Truman State University"></a>
</p>

## Download

> **MoldEZ 4.5.0 is out.** Detection runs on your own computer, so no photo ever leaves it and no internet connection is needed. [Read the release notes](https://github.com/researchbyayan/MoldEZ/releases/tag/v4.5.0).

| Platform | Installer | Requirement | Direct download |
| :--- | :--- | :--- | :--- |
| **Mac, Apple silicon** | Native arm64 DMG | M1 or later | [Download DMG](https://github.com/researchbyayan/MoldEZ/releases/download/v4.5.0/MoldEZ-4.5.0-mac-arm64.dmg) |
| **Mac, Intel** | Native x64 DMG | Intel Mac | [Download DMG](https://github.com/researchbyayan/MoldEZ/releases/download/v4.5.0/MoldEZ-4.5.0-mac-x64.dmg) |
| **Windows** | x64 setup EXE | Windows 10 or 11 | [Download setup](https://github.com/researchbyayan/MoldEZ/releases/download/v4.5.0/MoldEZ-4.5.0-win-x64.exe) |

The Mac builds are not notarized yet: on first launch, right-click MoldEZ in Applications and choose **Open**. No plates handy? Grab the [10 sample plate photos](https://researchbyayan.github.io/MoldEZ/samples/MoldEZ-sample-plates.zip).

Looking for the previous generation? The Mark IV installers are kept in the [MoldEZ 4.0 (Mark IV) release](https://github.com/researchbyayan/MoldEZ/releases/tag/mark-iv-v4.0).

## See It in Action

<div align="center">
  <a href="website/img/02-review.jpg"><img src="website/img/02-review.jpg" width="100%" alt="MoldEZ reviewing a dish, with the colony outlined and measured."></a>
  <br>
  <sub>A dish found, its colony outlined and measured. Click the image for full resolution.</sub>
</div>

| Give MoldEZ... | It gives you... |
| :--- | :--- |
| **One plate photo** | The dish edge, every colony outlined, and area, diameter, circularity and coverage in mm or cm. |
| **A series or time-lapse** | Colonies matched across photos, with growth curves and rates. |
| **A live camera** | Photos captured on a schedule and analysed as they arrive. |
| **Your corrections** | Paint, erase or move outlines by hand. Edits stay on top of every cleanup change. |

<details>
<summary>More Screenshots</summary>
<br>

| | |
| :---: | :---: |
| <img src="website/img/04-cleanup.jpg" alt="Cleanup controls"> | <img src="website/img/06-visualization.jpg" alt="Growth charts"> |
| <sub>Cleanup controls</sub> | <sub>Growth charts</sub> |
| <img src="website/img/07-measurements.jpg" alt="Measurements table"> | <img src="website/img/10-export.jpg" alt="Export options"> |
| <sub>Measurements</sub> | <sub>Export</sub> |

</details>

### What Makes It Useful

- **Automatic detection.** A dish model fits the plate edge and a colony model outlines every colony.
- **Real measurements.** Area, diameter, circularity and coverage per colony, in mm or cm, from the plate diameter you set.
- **Growth over time.** Import photos, a folder or a time-lapse video. Colonies are matched across images and growth is fitted.
- **Hand corrections.** Paint, erase or move the dish outline. Edits stay on top of any cleanup change.
- **Cleanup controls.** Sensitivity, speck removal, gap bridging, smoothing and rim exclusion, all in one fold-out.
- **Live tracking.** Capture and analyse a dish from a camera on a schedule.
- **Exports.** PDF report, images CSV, colonies CSV, results text, and a PNG or CSV for every chart.

## Build from Source

Needs Node 20+, Rust (stable) and, on macOS, Xcode command line tools.

```bash
npm install && (cd electron && npm install)
npm run build          # Rust core, type check, interface
npm start              # run the app in development
```

Installers: `cd electron && npm run dist:mac` (copy the core for each architecture into `electron/core-mac/arm64` and `electron/core-mac/x64` first). The Windows installer is built by the `Windows build` GitHub Actions workflow on every `v*` tag.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the app is put together.

## Repository Layout

| Path | What it holds |
|---|---|
| `src/` | React interface (TypeScript) |
| `electron/` | Desktop shell, preload bridge, packaging |
| `native/moldez-core/` | Rust image engine and ONNX inference |
| `models/` | Dish and colony models (ONNX) |
| `website/` | GitHub Pages site |
| `assets/brand/` | Logos, banners, mascot and installer art |
| `legacy/mark-iv/` | Source of MoldEZ Mark IV (Python), kept for reference |

## Credits and License

### Authors

Mohammed Ayan Mahmood, Primary Developer, Department of Chemistry<br>
Dr. Kafi R. Rahman, Department of Computer and Data Sciences<br>
Dr. Hajeewaka C. Mendis, Department of Agricultural and Biological Sciences

Model contributors: M. Raahim, M. T. Ibn Alam, A. Bukhari, M. McGowin, H. Momeni, E. Thompson

Developed under the TruScholars Summer Undergraduate Research Program, Truman State University.

### License

© 2026 Office of Student Research, Truman State University. See [LICENSE](LICENSE).

<div align="center">

Built at Truman State University &nbsp;·&nbsp; [Website](https://researchbyayan.github.io/MoldEZ/) &nbsp;·&nbsp; [Report an issue](https://github.com/researchbyayan/MoldEZ/issues) &nbsp;·&nbsp; Part of [LabEZ](https://labezhq.github.io/)

</div>
