//! Turns the colony probability map into a clean colony mask and measures it.
//!
//! Steps, in order (each one adjustable from the app):
//!  1. Upsample the probabilities to crop resolution (bilinear: smooth edges, not blocky model cells).
//!  2. Threshold at `1 - sensitivity`.
//!  3. Keep only the dish interior, minus a rim band (rim glare and the dish wall are common false hits).
//!  4. Close small gaps (joins fragments of one colony), then open (removes specks and hair-thin strands).
//!  5. Fill holes inside colonies (pale centres, spore rings).
//!  6. Drop colonies below the minimum area.
//!  7. Smooth jagged outlines.
//!  8. Optionally never let a colony shrink below the previous image's mask (fungi do not shrink between
//!     photos; drops are usually glare or focus).
//!  9. Apply the user's brush edits last: painted "add" pixels are always colony, "erase" pixels never are.
//!
//! Files written to the image's folder: `mask.png` (0/255), `labels.png` (16-bit component ids),
//! `overlay.png` (RGBA fill + outline for display).
use crate::analyze::{DishInfo, CROP};
use crate::mask::{self, Mask};
use image::{GrayImage, ImageBuffer, Luma, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Coverage calibration carried over from MoldEZ 4 (`culture / plate * 105`): corrects the slight undercount of
/// growth at colony edges. Capped at 100% so it never shows as an impossible value.
pub const COVERAGE_GAIN: f64 = 1.05;

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(default)]
pub struct Params {
    /// 0–1. Higher finds fainter growth (threshold = 1 − sensitivity).
    pub sensitivity: f32,
    /// Excluded band inside the dish rim, as a fraction of the dish radius.
    pub rim_margin: f32,
    /// Speck removal radius (crop pixels).
    pub open_radius: f32,
    /// Gap bridging radius (crop pixels).
    pub close_radius: f32,
    pub fill_holes: bool,
    /// Smallest colony kept, in mm².
    pub min_area_mm2: f64,
    /// Outline smoothing strength (crop pixels).
    pub smooth: f32,
    /// Real inner diameter of the dish, for converting pixels to mm.
    pub dish_mm: f64,
    /// Never shrink below the previous image's mask (`previous` folder required).
    pub keep_previous: bool,
}
impl Default for Params {
    fn default() -> Self {
        Params { sensitivity: 0.5, rim_margin: 0.04, open_radius: 2.0, close_radius: 4.0, fill_holes: true,
                 min_area_mm2: 0.5, smooth: 2.0, dish_mm: 90.0, keep_previous: false }
    }
}

#[derive(Deserialize, Debug)]
pub struct Request {
    pub dir: String,
    #[serde(default)] pub params: Params,
    /// Folder of the previous image in the series (for `keep_previous`).
    #[serde(default)] pub previous: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
pub struct Colony {
    /// 1-based component id in labels.png.
    pub id: u32,
    pub area_px: usize,
    pub area_mm2: f64,
    /// Centroid in crop pixels.
    pub cx: f64, pub cy: f64,
    pub bbox: [usize; 4],
    pub perimeter_mm: f64,
    /// Diameter of a circle with the same area.
    pub eq_diameter_mm: f64,
    /// Farthest colony pixel from its centroid (radial extent).
    pub max_radius_mm: f64,
    /// 4πA/P², 1 = perfect circle.
    pub circularity: f64,
    /// Fraction of the colony made of pixels the user painted.
    pub edited: f64,
}

#[derive(Serialize, Debug)]
pub struct Result_ {
    pub colonies: Vec<Colony>,
    pub colony_count: usize,
    pub total_area_mm2: f64,
    pub dish_area_mm2: f64,
    /// Colony area / analysed dish area, in percent.
    pub coverage_pct: f64,
    pub mm_per_px: f64,
    /// Pixels the "never shrink" rule restored.
    pub restored_px: usize,
    pub width: u32, pub height: u32,
}

fn load_gray(p: &Path) -> Result<GrayImage, String> {
    Ok(image::open(p).map_err(|e| format!("Could not read {}: {e}", p.display()))?.to_luma8())
}

/// Brush edits: opaque red = add, opaque green = erase; transparent = automatic result.
fn load_edits(dir: &Path) -> (Mask, Mask) {
    let n = CROP as usize;
    let (mut add, mut erase) = (Mask::new(n, n), Mask::new(n, n));
    if let Ok(img) = image::open(dir.join("edits.png")) {
        let img = img.to_rgba8();
        if img.width() == CROP && img.height() == CROP {
            for (i, p) in img.pixels().enumerate() { let on = p[3] > 127; add.px[i] = (on && p[0] > 127) as u8; erase.px[i] = (on && p[1] > 127) as u8; }
        }
    }
    (add, erase)
}

pub fn dish_disc(d: &DishInfo, shrink: f32) -> Mask {
    let n = CROP as usize;
    let c = d.dish_crop;
    let r = c.r * (1.0 - shrink as f64);
    Mask { w: n, h: n, px: (0..n * n).map(|i| {
        let (x, y) = ((i % n) as f64 + 0.5 - c.x, (i / n) as f64 + 0.5 - c.y);
        (x * x + y * y <= r * r) as u8
    }).collect() }
}

pub fn clean(req: &Request) -> Result<Result_, String> {
    let dir = Path::new(&req.dir);
    let p = &req.params;
    let d: DishInfo = serde_json::from_str(&std::fs::read_to_string(dir.join("dish.json")).map_err(|e| format!("Image not analysed yet: {e}"))?)
        .map_err(|e| e.to_string())?;
    let prob = load_gray(&dir.join("prob.png"))?;
    let n = CROP as usize;
    let mm_per_px = p.dish_mm / (2.0 * d.dish_crop.r);

    // 1–2. Bilinear upsample + threshold.
    let thr = ((1.0 - p.sensitivity.clamp(0.02, 0.98)) * 255.0) as f32;
    let (pw, ph) = (prob.width() as f32, prob.height() as f32);
    let mut m = Mask::new(n, n);
    for y in 0..n { for x in 0..n {
        let fx = ((x as f32 + 0.5) * pw / n as f32 - 0.5).clamp(0.0, pw - 1.0);
        let fy = ((y as f32 + 0.5) * ph / n as f32 - 0.5).clamp(0.0, ph - 1.0);
        let (x0, y0) = (fx.floor() as u32, fy.floor() as u32);
        let (x1, y1) = ((x0 + 1).min(pw as u32 - 1), (y0 + 1).min(ph as u32 - 1));
        let (ax, ay) = (fx - x0 as f32, fy - y0 as f32);
        let g = |x, y| prob.get_pixel(x, y)[0] as f32;
        let v = (g(x0, y0) * (1.0 - ax) + g(x1, y0) * ax) * (1.0 - ay) + (g(x0, y1) * (1.0 - ax) + g(x1, y1) * ax) * ay;
        m.px[y * n + x] = (v >= thr) as u8;
    }}
    // 3. Dish interior.
    let inside = dish_disc(&d, p.rim_margin.clamp(0.0, 0.3));
    m.and(&inside);
    // 4. Close then open.
    m = mask::close(&m, p.close_radius.max(0.0));
    m = mask::open(&m, p.open_radius.max(0.0));
    m.and(&inside);
    // 5. Holes.
    if p.fill_holes { m = mask::fill_holes(&m, 0); }
    // 6. Small colonies.
    let min_px = (p.min_area_mm2.max(0.0) / (mm_per_px * mm_per_px)).round() as usize;
    let (_, comps) = mask::components(&m);
    for c in &comps { if c.len() < min_px { for &i in c { m.px[i] = 0; } } }
    // 7. Smooth.
    m = mask::smooth(&m, p.smooth.max(0.0));
    m.and(&inside);
    // 8. Never shrink.
    let (add, erase) = load_edits(dir);
    let mut restored = 0;
    if p.keep_previous {
        if let Some(prev) = &req.previous {
            if let Ok(pm) = load_gray(&Path::new(prev).join("mask.png")) {
                if pm.width() == CROP {
                    for i in 0..n * n {
                        if pm.as_raw()[i] > 127 && m.px[i] == 0 && inside.px[i] != 0 && erase.px[i] == 0 { m.px[i] = 1; restored += 1; }
                    }
                }
            }
        }
    }
    // 9. User edits.
    m.or(&add);
    m.minus(&erase);

    // Measure.
    let (labels, comps) = mask::components(&m);
    let mut colonies = Vec::with_capacity(comps.len());
    for (k, px) in comps.iter().enumerate() {
        let id = k as u32 + 1;
        let (mut sx, mut sy, mut x0, mut y0, mut x1, mut y1, mut edited) = (0.0, 0.0, n, n, 0, 0, 0usize);
        let mut edges = 0usize;
        for &i in px {
            let (x, y) = (i % n, i / n);
            sx += x as f64 + 0.5; sy += y as f64 + 0.5;
            x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
            if add.px[i] != 0 { edited += 1; }
            for (nx, ny) in [(x as i64 - 1, y as i64), (x as i64 + 1, y as i64), (x as i64, y as i64 - 1), (x as i64, y as i64 + 1)] {
                if nx < 0 || ny < 0 || nx >= n as i64 || ny >= n as i64 || labels[ny as usize * n + nx as usize] != id { edges += 1; }
            }
        }
        let a = px.len() as f64;
        let (cx, cy) = (sx / a, sy / a);
        let rmax = px.iter().map(|&i| { let (dx, dy) = ((i % n) as f64 + 0.5 - cx, (i / n) as f64 + 0.5 - cy); dx * dx + dy * dy }).fold(0.0, f64::max).sqrt();
        // Pixel edge count overestimates a smooth boundary by ~4/π.
        let per_px = edges as f64 * std::f64::consts::FRAC_PI_4;
        let area_mm2 = a * mm_per_px * mm_per_px;
        colonies.push(Colony {
            id, area_px: px.len(), area_mm2: r4(area_mm2), cx: r2(cx), cy: r2(cy), bbox: [x0, y0, x1, y1],
            perimeter_mm: r4(per_px * mm_per_px), eq_diameter_mm: r4(2.0 * (area_mm2 / std::f64::consts::PI).sqrt()),
            max_radius_mm: r4((rmax + 0.5) * mm_per_px),
            circularity: r4(if per_px > 0.0 { (4.0 * std::f64::consts::PI * a / (per_px * per_px)).min(1.0) } else { 0.0 }),
            edited: r4(edited as f64 / a),
        });
    }
    let total: usize = comps.iter().map(Vec::len).sum();
    let dish_px = inside.count().max(1);
    write_outputs(dir, &m, &labels)?;
    Ok(Result_ {
        colony_count: colonies.len(), colonies,
        total_area_mm2: r4(total as f64 * mm_per_px * mm_per_px),
        dish_area_mm2: r4(dish_px as f64 * mm_per_px * mm_per_px),
        coverage_pct: r4((COVERAGE_GAIN * 100.0 * total as f64 / dish_px as f64).min(100.0)),
        mm_per_px, restored_px: restored, width: CROP, height: CROP,
    })
}

fn r2(v: f64) -> f64 { (v * 100.0).round() / 100.0 }
fn r4(v: f64) -> f64 { (v * 1e4).round() / 1e4 }

fn write_outputs(dir: &Path, m: &Mask, labels: &[u32]) -> Result<(), String> {
    let n = CROP as usize;
    GrayImage::from_raw(CROP, CROP, m.px.iter().map(|&v| v * 255).collect()).unwrap()
        .save(dir.join("mask.png")).map_err(|e| e.to_string())?;
    let l16: ImageBuffer<Luma<u16>, Vec<u16>> = ImageBuffer::from_raw(CROP, CROP, labels.iter().map(|&v| v.min(65535) as u16).collect()).unwrap();
    l16.save(dir.join("labels.png")).map_err(|e| e.to_string())?;
    let mut ov = RgbaImage::new(CROP, CROP);
    for y in 0..n { for x in 0..n {
        let i = y * n + x;
        if m.px[i] == 0 { continue; }
        let edge = [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)].iter()
            .any(|&(a, b)| a >= n || b >= n || m.px[b * n + a] == 0);
        ov.put_pixel(x as u32, y as u32, if edge { Rgba([255, 255, 255, 255]) } else { Rgba([255, 255, 255, 90]) });
    }}
    ov.save(dir.join("overlay.png")).map_err(|e| e.to_string())
}
