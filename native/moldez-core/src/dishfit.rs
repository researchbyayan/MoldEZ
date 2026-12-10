//! Petri dish rim fitting. The segmentation model returns a low-resolution dish mask; this module finds
//! dish-sized regions, fills their holes, fits an ellipse from the region's second moments (exact for a
//! filled ellipse, robust to ragged mask edges), and rejects regions that are cropped by the frame or are
//! not ellipse-shaped. Coordinates in the reply are source-image pixels.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Debug)]
pub struct Request {
    /// Base64 of `mask_width * mask_height` bytes, row-major, non-zero = dish.
    pub mask: String,
    pub mask_width: usize,
    pub mask_height: usize,
    /// Size of the source image the mask covers.
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Ellipse { pub x: f64, pub y: f64, pub width: f64, pub height: f64, pub angle: f64 }

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Dish {
    pub x: f64, pub y: f64, pub width: f64, pub height: f64,
    pub raw_mask_area: f64,
    /// Overlap between the fitted ellipse and the filled region (1 = perfect ellipse).
    pub fit_iou: f64,
    pub ellipse: Ellipse,
}

#[derive(Serialize, Debug)]
pub struct Response { pub boxes: Vec<Dish>, pub width: f64, pub height: f64, pub reason: String }

pub const MIN_AREA_FRACTION: f64 = 0.10;
pub const MIN_AXIS_RATIO: f64 = 0.65;
pub const MIN_FIT_IOU: f64 = 0.85;
pub const EDGE_CELLS: usize = 2;
const CROPPED: &str = "The dish boundary is cropped. Choose a frame showing the whole dish or mark a known diameter manually.";
const SMALL: &str = "No full dish-sized region was found. Use a frame that shows the whole dish.";
const IRREGULAR: &str = "The dish region is not round enough to fit a rim. Choose a clearer frame or mark the rim manually.";

pub fn b64decode(s: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u32> {
        match c { b'A'..=b'Z' => Some((c - b'A') as u32), b'a'..=b'z' => Some((c - b'a' + 26) as u32),
                  b'0'..=b'9' => Some((c - b'0' + 52) as u32), b'+' | b'-' => Some(62), b'/' | b'_' => Some(63), _ => None }
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &c in s.as_bytes() {
        if c == b'=' { break; }
        if c.is_ascii_whitespace() { continue; }
        let v = val(c).ok_or("mask is not valid base64")?;
        acc = (acc << 6) | v; bits += 6;
        if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); acc &= (1 << bits) - 1; }
    }
    Ok(out)
}

pub fn fit(req: &Request) -> Result<Response, String> {
    let (mw, mh) = (req.mask_width, req.mask_height);
    if mw < 8 || mh < 8 || mw > 4096 || mh > 4096 { return Err("mask size must be 8–4096 pixels".into()); }
    if !(req.width.is_finite() && req.height.is_finite() && req.width > 0.0 && req.height > 0.0) { return Err("image size is required".into()); }
    let raw = b64decode(&req.mask)?;
    if raw.len() != mw * mh { return Err(format!("mask has {} bytes, expected {}", raw.len(), mw * mh)); }
    Ok(fit_mask(&raw, mw, mh, req.width, req.height))
}

pub fn fit_mask(raw: &[u8], mw: usize, mh: usize, width: f64, height: f64) -> Response {
    let n = mw * mh;
    let (sx, sy) = (width / mw as f64, height / mh as f64);
    // 1. Label dish components (4-connected).
    let mut label = vec![0u32; n];
    let mut comps: Vec<Vec<usize>> = Vec::new();
    let mut stack = Vec::new();
    for start in 0..n {
        if raw[start] == 0 || label[start] != 0 { continue; }
        let id = comps.len() as u32 + 1;
        let mut px = Vec::new();
        label[start] = id; stack.push(start);
        while let Some(i) = stack.pop() {
            px.push(i);
            let (x, y) = (i % mw, i / mw);
            for (nx, ny) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
                if nx >= mw || ny >= mh { continue; }
                let j = ny * mw + nx;
                if raw[j] != 0 && label[j] == 0 { label[j] = id; stack.push(j); }
            }
        }
        comps.push(px);
    }
    let raw_count: Vec<usize> = comps.iter().map(Vec::len).collect();
    // 2. Fill holes: background not reachable from the frame border belongs to the component around it.
    let mut outside = vec![false; n];
    for i in 0..n {
        let (x, y) = (i % mw, i / mw);
        if (x == 0 || y == 0 || x == mw - 1 || y == mh - 1) && raw[i] == 0 && !outside[i] { outside[i] = true; stack.push(i); }
    }
    while let Some(i) = stack.pop() {
        let (x, y) = (i % mw, i / mw);
        for (nx, ny) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
            if nx >= mw || ny >= mh { continue; }
            let j = ny * mw + nx;
            if raw[j] == 0 && !outside[j] { outside[j] = true; stack.push(j); }
        }
    }
    let mut seen = vec![false; n];
    for start in 0..n {
        if raw[start] != 0 || outside[start] || seen[start] { continue; }
        let (mut hole, mut owner) = (Vec::new(), 0u32);
        seen[start] = true; stack.push(start);
        while let Some(i) = stack.pop() {
            hole.push(i);
            let (x, y) = (i % mw, i / mw);
            for (nx, ny) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
                if nx >= mw || ny >= mh { continue; }
                let j = ny * mw + nx;
                if raw[j] != 0 { if owner == 0 { owner = label[j]; } } else if !seen[j] { seen[j] = true; stack.push(j); }
            }
        }
        if owner > 0 { for &i in &hole { label[i] = owner; } comps[owner as usize - 1].extend(hole); }
    }
    // 3. Fit and check each component.
    let (mut boxes, mut cropped, mut small, mut irregular) = (Vec::new(), false, false, false);
    for (k, px) in comps.iter().enumerate() {
        let id = k as u32 + 1;
        if (px.len() as f64) < MIN_AREA_FRACTION * n as f64 { small |= px.len() >= 20; continue; }
        let (mut x0, mut y0, mut x1, mut y1) = (mw, mh, 0, 0);
        let (mut m1x, mut m1y) = (0.0, 0.0);
        for &i in px {
            let (x, y) = (i % mw, i / mw);
            x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
            m1x += (x as f64 + 0.5) * sx; m1y += (y as f64 + 0.5) * sy;
        }
        // The network's mask stops a cell or two short of the frame edge, so a dish within EDGE_CELLS of it is cut off.
        if x0 <= EDGE_CELLS || y0 <= EDGE_CELLS || x1 + EDGE_CELLS >= mw - 1 || y1 + EDGE_CELLS >= mh - 1 { cropped = true; continue; }
        let cnt = px.len() as f64;
        let (cx, cy) = (m1x / cnt, m1y / cnt);
        let (mut cxx, mut cyy, mut cxy) = (0.0, 0.0, 0.0);
        for &i in px {
            let dx = ((i % mw) as f64 + 0.5) * sx - cx;
            let dy = ((i / mw) as f64 + 0.5) * sy - cy;
            cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
        }
        // Pixel cells have their own spread (w²/12); remove it so small masks are not biased large.
        cxx = cxx / cnt - sx * sx / 12.0; cyy = cyy / cnt - sy * sy / 12.0; cxy /= cnt;
        let tr = cxx + cyy;
        let det = cxx * cyy - cxy * cxy;
        let disc = ((tr * tr / 4.0) - det).max(0.0).sqrt();
        let (l1, l2) = (tr / 2.0 + disc, (tr / 2.0 - disc).max(0.0));
        let (major, minor) = (4.0 * l1.sqrt(), 4.0 * l2.sqrt());
        if !(major > 0.0) || minor / major < MIN_AXIS_RATIO { irregular = true; continue; }
        let angle = if cxy.abs() < 1e-12 { if cxx >= cyy { 0.0 } else { std::f64::consts::FRAC_PI_2 } } else { (l1 - cxx).atan2(cxy) };
        // Overlap between the fitted ellipse and the filled region, measured on the mask grid.
        let (ca, sa) = (angle.cos(), angle.sin());
        let (ra, rb) = (major / 2.0, minor / 2.0);
        let (mut inter, mut ell) = (0usize, 0usize);
        for y in 0..mh {
            let py = (y as f64 + 0.5) * sy - cy;
            if py.abs() > ra + sy { continue; }
            for x in 0..mw {
                let pxx = (x as f64 + 0.5) * sx - cx;
                if pxx.abs() > ra + sx { continue; }
                let u = (pxx * ca + py * sa) / ra;
                let v = (-pxx * sa + py * ca) / rb;
                if u * u + v * v <= 1.0 { ell += 1; if label[y * mw + x] == id { inter += 1; } }
            }
        }
        let union = ell + px.len() - inter;
        let iou = if union > 0 { inter as f64 / union as f64 } else { 0.0 };
        if iou < MIN_FIT_IOU { irregular = true; continue; }
        boxes.push(Dish {
            x: x0 as f64 * sx, y: y0 as f64 * sy, width: (x1 - x0 + 1) as f64 * sx, height: (y1 - y0 + 1) as f64 * sy,
            raw_mask_area: (raw_count[k] as f64 * sx * sy).round(), fit_iou: (iou * 1e4).round() / 1e4,
            ellipse: Ellipse { x: cx, y: cy, width: major, height: minor, angle },
        });
    }
    boxes.sort_by(|a, b| (b.width * b.height).partial_cmp(&(a.width * a.height)).unwrap_or(std::cmp::Ordering::Equal));
    let reason = if !boxes.is_empty() { "" } else if cropped { CROPPED } else if irregular { IRREGULAR } else if small || comps.is_empty() { SMALL } else { SMALL };
    Response { boxes, width, height, reason: reason.into() }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ellipse_mask(w: usize, h: usize, cx: f64, cy: f64, a: f64, b: f64, ang: f64, hole: bool) -> Vec<u8> {
        let (c, s) = (ang.cos(), ang.sin());
        (0..w * h).map(|i| {
            let (x, y) = ((i % w) as f64 + 0.5 - cx, (i / w) as f64 + 0.5 - cy);
            let (u, v) = ((x * c + y * s) / a, (-x * s + y * c) / b);
            let r = u * u + v * v;
            (r <= 1.0 && !(hole && r < 0.05)) as u8
        }).collect()
    }
    #[test] fn fits_rotated_ellipse_in_source_pixels() {
        // A round dish of radius 450 px in a 1920×1080 frame, as the stretched 416×416 model mask sees it.
        let m = ellipse_mask(416, 416, 960.0 * 416.0 / 1920.0, 540.0 * 416.0 / 1080.0, 450.0 * 416.0 / 1920.0, 450.0 * 416.0 / 1080.0, 0.0, true);
        let r = fit_mask(&m, 416, 416, 1920.0, 1080.0);
        assert_eq!(r.boxes.len(), 1, "{}", r.reason);
        let e = &r.boxes[0].ellipse;
        assert!((e.x - 960.0).abs() < 3.0 && (e.y - 540.0).abs() < 3.0, "{e:?}");
        assert!((e.width - 900.0).abs() < 8.0 && (e.height - 900.0).abs() < 8.0, "{e:?}");
        assert!(r.boxes[0].fit_iou > 0.97);
    }
    #[test] fn circle_axes() {
        let m = ellipse_mask(400, 400, 200.0, 200.0, 150.0, 150.0, 0.0, false);
        let r = fit_mask(&m, 400, 400, 400.0, 400.0);
        let e = &r.boxes[0].ellipse;
        assert!((e.width - 300.0).abs() < 1.5 && (e.height - 300.0).abs() < 1.5, "{e:?}");
    }
    #[test] fn axis_angle() {
        let m = ellipse_mask(400, 400, 200.0, 200.0, 160.0, 110.0, 0.5, false);
        let e = fit_mask(&m, 400, 400, 400.0, 400.0).boxes[0].ellipse.clone();
        assert!((e.angle - 0.5).abs() < 0.02 && (e.width - 320.0).abs() < 2.0 && (e.height - 220.0).abs() < 2.0, "{e:?}");
    }
    #[test] fn cropped_dish_is_rejected() {
        let m = ellipse_mask(300, 300, 150.0, 150.0, 200.0, 200.0, 0.0, false);
        let r = fit_mask(&m, 300, 300, 300.0, 300.0);
        assert!(r.boxes.is_empty()); assert_eq!(r.reason, CROPPED);
    }
    #[test] fn dish_stopping_just_short_of_the_edge_is_cropped() {
        // Mask reaches rows 2..=413 of 416, as the model produces for a dish cut by the top and bottom of the frame.
        let m = ellipse_mask(416, 416, 150.0, 207.5, 140.0, 205.5, 0.0, false);
        let r = fit_mask(&m, 416, 416, 1280.0, 720.0);
        assert!(r.boxes.is_empty()); assert_eq!(r.reason, CROPPED);
    }
    #[test] fn small_blob_is_rejected() {
        let m = ellipse_mask(300, 300, 150.0, 150.0, 20.0, 20.0, 0.0, false);
        let r = fit_mask(&m, 300, 300, 300.0, 300.0);
        assert!(r.boxes.is_empty()); assert_eq!(r.reason, SMALL);
    }
    #[test] fn square_is_not_a_dish() {
        let m: Vec<u8> = (0..300 * 300).map(|i| { let (x, y) = (i % 300, i / 300); (x > 50 && x < 250 && y > 50 && y < 250) as u8 }).collect();
        let r = fit_mask(&m, 300, 300, 300.0, 300.0);
        assert!(r.boxes.is_empty()); assert_eq!(r.reason, IRREGULAR);
    }
    #[test] fn base64_roundtrip() { assert_eq!(b64decode("AAEC/w==").unwrap(), vec![0, 1, 2, 255]); }
    #[test] fn wrong_length() {
        let r = fit(&Request { mask: "AAAA".into(), mask_width: 8, mask_height: 8, width: 8.0, height: 8.0 });
        assert!(r.is_err());
    }
}
