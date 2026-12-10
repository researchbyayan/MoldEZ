//! Per-image model pass: find the dish, cut a square crop centred on it, and run the colony model on
//! the crop. Everything later (cleanup, manual edits, measurements, tracking) works on the crop, so every
//! image of a time-lapse shares one dish-aligned coordinate frame even if the camera moved a little.
//!
//! Files written to `out_dir`:
//!   crop.jpg   colour crop, CROP×CROP, for display and editing
//!   prob.png   colony probability (0–255) at model resolution
//!   dish.json  dish ellipse in source pixels and in crop pixels
use crate::{dishfit, imageio, onnx, prep};
use image::imageops::FilterType;
use image::{GrayImage, RgbImage};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const CROP: u32 = 1024;
/// Class index of the dish in the dish model and of colonies in the colony model (index 1 in both exports).
const DISH_CLASS: usize = 1;
const COLONY_CLASS: usize = 1;
/// Margin around the dish in the crop, as a fraction of the dish diameter.
const MARGIN: f64 = 0.04;

#[derive(Deserialize, Debug)]
pub struct Request {
    pub image: String,
    pub out_dir: String,
    pub dish_model: String,
    pub colony_model: String,
    /// Optional manual dish (source pixels) replacing the model's dish.
    #[serde(default)] pub dish: Option<Circle>,
    /// Detection settings (MoldEZ 4's advanced settings) and basic photo edits.
    #[serde(default)] pub detect: Detect,
    #[serde(default)] pub edit: PhotoEdit,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(default)]
pub struct Detect {
    /// Contrast equalisation before colony detection (helps poor lighting).
    pub clahe: bool,
    pub clahe_clip: f32,
    pub clahe_tile: u32,
    /// 0–1: dish probability needed to count a pixel as dish.
    pub dish_confidence: f32,
}
impl Default for Detect { fn default() -> Self { Detect { clahe: true, clahe_clip: 2.0, clahe_tile: 8, dish_confidence: 0.5 } } }

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct PhotoEdit {
    /// Quarter turns clockwise (0–3).
    pub rotate: u8,
    pub flip_h: bool,
    pub flip_v: bool,
}
fn apply_edit(img: image::RgbImage, e: &PhotoEdit) -> image::RgbImage {
    use image::imageops::{flip_horizontal, flip_vertical, rotate90, rotate180, rotate270};
    let mut img = match e.rotate % 4 { 1 => rotate90(&img), 2 => rotate180(&img), 3 => rotate270(&img), _ => img };
    if e.flip_h { img = flip_horizontal(&img); }
    if e.flip_v { img = flip_vertical(&img); }
    img
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
pub struct Circle { pub x: f64, pub y: f64, pub r: f64 }

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DishInfo {
    pub source_width: u32,
    pub source_height: u32,
    /// Fitted dish in source pixels (circle from the ellipse's axes).
    pub dish: Circle,
    pub ellipse: Option<dishfit::Ellipse>,
    pub fit_iou: Option<f64>,
    /// Crop square in source pixels (may extend past the image; that part is black).
    pub crop: Square,
    /// Dish in crop pixels.
    pub dish_crop: Circle,
    /// "model", "manual" or "fallback" (no dish found: centred circle on the short side).
    pub dish_source: String,
    pub warning: String,
    pub taken: Option<String>,
}
#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
pub struct Square { pub x: f64, pub y: f64, pub side: f64 }

pub fn analyze(req: &Request) -> Result<DishInfo, String> {
    let loaded = imageio::load(&req.image)?;
    let rgb = apply_edit(loaded.rgb, &req.edit);
    let (w, h) = (rgb.width(), rgb.height());
    std::fs::create_dir_all(&req.out_dir).map_err(|e| format!("Could not create {}: {e}", req.out_dir))?;

    // 1. Dish.
    let (dish, ellipse, fit_iou, source, warning) = if let Some(c) = req.dish {
        (c, None, None, "manual", String::new())
    } else {
        let small = image::imageops::resize(&prep::gray(&rgb), prep::MODEL_SIZE, prep::MODEL_SIZE, FilterType::CatmullRom);
        let out = onnx::run_first(&req.dish_model, prep::tensor(&small).into_dyn())?;
        let (prob, mw, mh) = prep::class_prob(&out, DISH_CLASS);
        let raw: Vec<u8> = { let t = (req.detect.dish_confidence.clamp(0.05, 0.95) * 255.0) as u8; prob.iter().map(move |&p| (p >= t) as u8) }.collect();
        let fit = dishfit::fit_mask(&raw, mw, mh, w as f64, h as f64);
        match fit.boxes.first() {
            Some(b) => {
                let e = &b.ellipse;
                let c = Circle { x: e.x, y: e.y, r: (e.width + e.height) / 4.0 };
                let warn = if e.height / e.width < 0.9 { "The dish looks oval: photograph it from straight above for accurate areas.".to_string() } else { String::new() };
                (c, Some(e.clone()), Some(b.fit_iou), "model", warn)
            }
            None => {
                let r = w.min(h) as f64 * 0.47;
                (Circle { x: w as f64 / 2.0, y: h as f64 / 2.0, r }, None, None, "fallback",
                 format!("Dish not found ({}) Using a centred circle: adjust the dish outline.", fit.reason.trim_end_matches('.')))
            }
        }
    };

    // 2. Square crop around the dish.
    let side = dish.r * 2.0 * (1.0 + 2.0 * MARGIN);
    let sq = Square { x: dish.x - side / 2.0, y: dish.y - side / 2.0, side };
    let crop = crop_square(&rgb, sq, CROP);
    crop.save(Path::new(&req.out_dir).join("crop.jpg")).map_err(|e| format!("Could not save crop: {e}"))?;
    let k = CROP as f64 / side;
    let dish_crop = Circle { x: (dish.x - sq.x) * k, y: (dish.y - sq.y) * k, r: dish.r * k };

    // 3. Colony probabilities on the CLAHE-equalised grayscale crop.
    let g = image::imageops::resize(&prep::gray(&crop), prep::MODEL_SIZE, prep::MODEL_SIZE, FilterType::CatmullRom);
    let g = if req.detect.clahe { prep::clahe(&g, req.detect.clahe_tile.clamp(2, 32) as usize, req.detect.clahe_clip.clamp(0.5, 10.0)) } else { g };
    let out = onnx::run_first(&req.colony_model, prep::tensor(&g).into_dyn())?;
    let (prob, mw, mh) = prep::class_prob(&out, COLONY_CLASS);
    GrayImage::from_raw(mw as u32, mh as u32, prob).unwrap()
        .save(Path::new(&req.out_dir).join("prob.png")).map_err(|e| format!("Could not save probabilities: {e}"))?;

    let info = DishInfo { source_width: w, source_height: h, dish, ellipse, fit_iou, crop: sq, dish_crop,
        dish_source: source.into(), warning, taken: loaded.taken };
    std::fs::write(Path::new(&req.out_dir).join("dish.json"), serde_json::to_string_pretty(&info).unwrap()).map_err(|e| e.to_string())?;
    Ok(info)
}

/// Bilinear crop of a square (source pixels, may extend outside) into `size`×`size`; outside is black.
/// Downscales by area-averaging first when the square is much larger than the output, to avoid aliasing.
fn crop_square(src: &RgbImage, sq: Square, size: u32) -> RgbImage {
    let scale = sq.side / size as f64;
    let (img, f) = if scale > 2.0 {
        let f = scale.floor();
        let nw = ((src.width() as f64 / f).round() as u32).max(1);
        let nh = ((src.height() as f64 / f).round() as u32).max(1);
        (image::imageops::resize(src, nw, nh, FilterType::Triangle), f)
    } else { (src.clone(), 1.0) };
    let (sx, sy, step) = (sq.x / f, sq.y / f, scale / f);
    let (iw, ih) = (img.width() as i64, img.height() as i64);
    RgbImage::from_fn(size, size, |x, y| {
        let fx = sx + (x as f64 + 0.5) * step - 0.5;
        let fy = sy + (y as f64 + 0.5) * step - 0.5;
        let (x0, y0) = (fx.floor() as i64, fy.floor() as i64);
        let (ax, ay) = (fx - x0 as f64, fy - y0 as f64);
        let mut acc = [0.0f64; 3];
        for (dx, dy, wgt) in [(0, 0, (1.0 - ax) * (1.0 - ay)), (1, 0, ax * (1.0 - ay)), (0, 1, (1.0 - ax) * ay), (1, 1, ax * ay)] {
            let (px, py) = (x0 + dx, y0 + dy);
            if px < 0 || py < 0 || px >= iw || py >= ih { continue; }
            let p = img.get_pixel(px as u32, py as u32);
            for c in 0..3 { acc[c] += p[c] as f64 * wgt; }
        }
        image::Rgb([acc[0].round() as u8, acc[1].round() as u8, acc[2].round() as u8])
    })
}
