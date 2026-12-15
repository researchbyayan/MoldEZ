# MoldEZ: analysis logic after detection, compared with Mark IV

*Updated 2026-12-12*

## 1. How the current app works

### Pipeline (per image)
1. **Dish.** A model finds the dish, and the image is cropped to a square around it.
   - Scale is mm per pixel = **plate diameter** ÷ fitted dish width in pixels. The default diameter is 90 mm.
   - Plate diameter is the first field in Ribbon › Cleanup › Dish & Timing.
2. **Detection.** The culture model runs on the crop. CLAHE can optionally be applied first (Ribbon › Cleanup › Advanced Detection: CLAHE, CLAHE clip limit, CLAHE tile size, Dish confidence).
3. **Mask cleanup**, with settings from Ribbon › Cleanup, or as sliders via Fine-Tune › All Sliders:
   1. Threshold the colony probability at `1 − Sensitivity`.
   2. Keep only pixels inside the dish, minus the **Ignore dish rim** band.
   3. **Bridge gaps**, then **Remove specks**.
   4. **Fill holes**, if on.
   5. Drop colonies smaller than **Smallest colony**.
   6. **Smooth outlines**.
   7. **Never shrink**, if on: add back area from the previous image.
4. **Brush edits** (Add Colony / Erase) are applied on top. Restore Auto clears them for the current image.
5. **Per colony:** area, equivalent diameter, maximum radius, perimeter, circularity and centroid.
6. **Per image:** total colony area, dish area, colony count, and coverage % = colony ÷ dish × 100 × `COVERAGE_GAIN`, capped at 100%.
7. **Tracking across images:**
   - Colonies are matched by pixel overlap with the previous image, so their numbers persist through growth.
   - When colonies merge, the merge is recorded.
   - A colony with no overlap is matched to the nearest centroid; if none is close enough, it gets a new number.
8. **Time.** Taken from photo dates (EXIF) or a fixed interval. The first image is 0 h.

### Outputs
| Place | What it shows |
|---|---|
| Preview bar | Area Breakdown donut, current image |
| Visualization tab | Area Breakdown (large), then Area Trend: culture area **by image number**, with hover cards and click-to-open. Each chart has a ⬇ menu offering PNG or CSV. |
| Measurements tab, this image | Coverage, colonies, colony area, elapsed time, scale; per-colony table |
| Measurements tab, Whole Session | KPIs. A metric chart **against time**, switchable between Coverage, Total area, Count, Area per colony and Radius per colony. A Colony Growth table with a least-squares area rate and radial rate per colony. |
| Compare tab | Two images side by side, with area change ÷ hours |
| Live Tracking | Timed capture; growth alert when area grows by more than a chosen amount |
| Exports | Text summary; CSV per image; CSV per colony; PDF with summary, charts, growth table and thumbnails. All exports respect the mm/cm setting. |

## 2. Mark IV (attempt.py)

### Logic
- Area: `plate_area = π(d/2)²`, `culture_area = culture_px × plate_area / plate_px`.
  - `d` is the typed diameter; Auto mode fixes it at **100 mm**.
- Coverage: `culture_px / plate_px × 105`. This can exceed 100%.
- There is no cleanup and there are no brush edits; the raw model mask is used.
- There are no individual colonies, only one total.

### Outputs
- **Pie chart:** culture × **103** and clean × **97**. The slices don't match the reported numbers.
- **Trend:** culture area of the **last 10 analyses**, by analysis number.
- **Compare:** for consecutive selected analyses, area change ÷ hours, from timestamps or a fixed interval.
- **PDF** (`generate_pdf_report`): a title, the generation date, and one table with columns Analysis # · Filename · Timestamp · Coverage (%) · Culture Area (mm²). There are no charts, images or growth figures.
- **CSV:** none. The only other export is the results text saved as .txt.

## 3. Differences
| | Mark IV | Now |
|---|---|---|
| Scale | Pixel count vs πr² | Fitted dish edge |
| Default diameter | 100 mm (Auto) | 90 mm |
| Coverage | ×105, can exceed 100% | ×`COVERAGE_GAIN`, capped at 100% |
| Pie | ×103 / ×97 distortion | True split |
| Colonies | — | Measured and tracked |
| Trend window | Last 10 | All images |
| Growth | Pairwise difference | Fitted rate per colony, plus pairwise in Compare |
| Cleanup | — | Seven settings, plus brush |
| PDF | One table | Full report |
| CSV | — | Two files |

## 4. What still looks illogical (to plan)
1. **Two trend charts on different x-axes.** Visualization uses image number; Measurements uses time.
2. **No sanity check on time.** Unrelated photos produced 0 min, 0 min and 521.9 days, leading to a 600-day axis and negative growth rates.
3. **Ties in time.** Two images at the same time make the fit and the ordering ambiguous.
4. **"Growth" has three definitions:** the fitted rate, the pairwise rate in Compare, and the Live alert threshold.
5. **Area Breakdown appears twice**, in the Preview bar and in Visualization. This is intentional and noted only for completeness.
6. **Polish:** no thousands separators on chart axes, and `COVERAGE_GAIN` isn't explained anywhere in the UI.

### Proposed direction
- One timeline: every trend chart plots against time, falling back to image number when there are no times.
- Visualization becomes the single home for charts; Measurements shows numbers only.
- Warn about duplicate times or implausible time spans, and suggest Fixed Interval.
- One growth definition, a fitted rate, used everywhere.
- Decide whether to keep any Mark IV behaviour: the last-10 window, or the ×105 multiplier.
