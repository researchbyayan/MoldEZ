//! Model input preparation. Both MoldEZ models (Roboflow DeepLabV3+) were trained on grayscale images and
//! take ImageNet-normalised 3-channel input at 512×512. Checked against the colony dataset's hand masks:
//! ImageNet normalisation gives 0.96 IoU, plain [0,1] input 0.68. The colony model was also trained on
//! CLAHE-equalised images ("Adaptive Equalization" in Roboflow), so its input is equalised here.
use image::{GrayImage, RgbImage};
use ndarray::Array4;

pub const MODEL_SIZE: u32 = 512;
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

/// ITU-R 601 luma, as PIL "L" (what Roboflow's grayscale step uses).
pub fn luma(r: u8, g: u8, b: u8) -> u8 { ((r as u32 * 299 + g as u32 * 587 + b as u32 * 114 + 500) / 1000) as u8 }

pub fn gray(rgb: &RgbImage) -> GrayImage {
    GrayImage::from_fn(rgb.width(), rgb.height(), |x, y| { let p = rgb.get_pixel(x, y); image::Luma([luma(p[0], p[1], p[2])]) })
}

pub fn tensor(g: &GrayImage) -> Array4<f32> {
    let (w, h) = (g.width() as usize, g.height() as usize);
    let mut a = Array4::<f32>::zeros((1, 3, h, w));
    for (x, y, p) in g.enumerate_pixels() {
        let v = p[0] as f32 / 255.0;
        for c in 0..3 { a[[0, c, y as usize, x as usize]] = (v - MEAN[c]) / STD[c]; }
    }
    a
}

/// Contrast-limited adaptive histogram equalisation (OpenCV semantics: `tiles`×`tiles` grid,
/// clip limit relative to a uniform histogram, bilinear blending between tile mappings).
pub fn clahe(g: &GrayImage, tiles: usize, clip: f32) -> GrayImage {
    let (w, h) = (g.width() as usize, g.height() as usize);
    let (tw, th) = ((w + tiles - 1) / tiles, (h + tiles - 1) / tiles);
    let mut luts = vec![[0u8; 256]; tiles * tiles];
    for ty in 0..tiles { for tx in 0..tiles {
        let (x0, y0) = (tx * tw, ty * th);
        let (x1, y1) = ((x0 + tw).min(w), (y0 + th).min(h));
        let mut hist = [0u32; 256];
        let mut n = 0u32;
        for y in y0..y1 { for x in x0..x1 { hist[g.get_pixel(x as u32, y as u32)[0] as usize] += 1; n += 1; } }
        if n == 0 { continue; }
        let limit = ((clip * n as f32 / 256.0).max(1.0)) as u32;
        let mut excess = 0u32;
        for v in hist.iter_mut() { if *v > limit { excess += *v - limit; *v = limit; } }
        let (add, rem) = (excess / 256, (excess % 256) as usize);
        for (i, v) in hist.iter_mut().enumerate() { *v += add + (i < rem) as u32; }
        let mut acc = 0u32;
        let lut = &mut luts[ty * tiles + tx];
        for i in 0..256 { acc += hist[i]; lut[i] = ((acc as f32 * 255.0 / n as f32).round()).min(255.0) as u8; }
    }}
    GrayImage::from_fn(w as u32, h as u32, |x, y| {
        let v = g.get_pixel(x, y)[0] as usize;
        let fx = (x as f32 + 0.5) / tw as f32 - 0.5;
        let fy = (y as f32 + 0.5) / th as f32 - 0.5;
        let (ix, iy) = (fx.floor() as i32, fy.floor() as i32);
        let (ax, ay) = (fx - ix as f32, fy - iy as f32);
        let t = |cx: i32, cy: i32| { let cx = cx.clamp(0, tiles as i32 - 1) as usize; let cy = cy.clamp(0, tiles as i32 - 1) as usize; luts[cy * tiles + cx][v] as f32 };
        let top = t(ix, iy) * (1.0 - ax) + t(ix + 1, iy) * ax;
        let bot = t(ix, iy + 1) * (1.0 - ax) + t(ix + 1, iy + 1) * ax;
        image::Luma([(top * (1.0 - ay) + bot * ay).round().clamp(0.0, 255.0) as u8])
    })
}

/// Per-pixel softmax probability of `class` from [1, C, H, W] logits, as 0–255.
pub fn class_prob(logits: &ndarray::ArrayD<f32>, class: usize) -> (Vec<u8>, usize, usize) {
    let s = logits.shape();
    let (c, h, w) = (s[1], s[2], s[3]);
    let mut out = vec![0u8; w * h];
    for y in 0..h { for x in 0..w {
        let mut m = f32::MIN;
        for k in 0..c { m = m.max(logits[[0, k, y, x]]); }
        let mut sum = 0.0;
        for k in 0..c { sum += (logits[[0, k, y, x]] - m).exp(); }
        out[y * w + x] = ((logits[[0, class, y, x]] - m).exp() / sum * 255.0).round() as u8;
    }}
    (out, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn luma_matches_pil() { assert_eq!(luma(255, 0, 0), 76); assert_eq!(luma(0, 255, 0), 150); assert_eq!(luma(0, 0, 255), 29); }
    #[test] fn clahe_stretches_low_contrast() {
        let g = GrayImage::from_fn(64, 64, |x, _| image::Luma([100 + (x % 8) as u8]));
        let e = clahe(&g, 4, 2.0);
        let (lo, hi) = e.pixels().fold((255u8, 0u8), |(a, b), p| (a.min(p[0]), b.max(p[0])));
        assert!(hi as i32 - lo as i32 > 7, "range {lo}..{hi}");
    }
    #[test] fn clahe_keeps_flat_image_flat() {
        let g = GrayImage::from_pixel(32, 32, image::Luma([90]));
        let e = clahe(&g, 4, 2.0);
        let v = e.get_pixel(0, 0)[0];
        assert!(e.pixels().all(|p| p[0] == v));
    }
}
