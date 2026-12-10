//! Binary mask operations on row-major `u8` masks (non-zero = on). Morphology uses an exact Euclidean
//! distance transform, so opening/closing use true round structuring elements at any radius.
use rayon::prelude::*;

#[derive(Clone)]
pub struct Mask { pub w: usize, pub h: usize, pub px: Vec<u8> }

impl Mask {
    pub fn new(w: usize, h: usize) -> Self { Mask { w, h, px: vec![0; w * h] } }
    pub fn count(&self) -> usize { self.px.iter().filter(|&&v| v != 0).count() }
    pub fn and(&mut self, o: &Mask) { for (a, b) in self.px.iter_mut().zip(&o.px) { if *b == 0 { *a = 0; } } }
    pub fn or(&mut self, o: &Mask) { for (a, b) in self.px.iter_mut().zip(&o.px) { if *b != 0 { *a = 1; } } }
    pub fn minus(&mut self, o: &Mask) { for (a, b) in self.px.iter_mut().zip(&o.px) { if *b != 0 { *a = 0; } } }
}

/// 1-D squared distance transform (Felzenszwalb & Huttenlocher).
fn dt1(f: &[f32], out: &mut [f32], v: &mut [usize], z: &mut [f32]) {
    let n = f.len();
    let mut k = 0usize;
    v[0] = 0; z[0] = f32::NEG_INFINITY; z[1] = f32::INFINITY;
    let cross = |q: usize, p: usize| ((f[q] + (q * q) as f32) - (f[p] + (p * p) as f32)) / (2.0 * (q as f32 - p as f32));
    for q in 1..n {
        let mut s = cross(q, v[k]);
        while s <= z[k] { k -= 1; s = cross(q, v[k]); } // z[0] = -inf stops the loop at k = 0
        k += 1; v[k] = q; z[k] = s; z[k + 1] = f32::INFINITY;
    }
    k = 0;
    for q in 0..n {
        while z[k + 1] < q as f32 { k += 1; }
        let p = v[k];
        let d = q as f32 - p as f32;
        out[q] = d * d + f[p];
    }
}

/// Squared distance from every pixel to the nearest pixel where `(m != 0) == target`.
pub fn sq_dist(m: &Mask, target: bool) -> Vec<f32> {
    let (w, h) = (m.w, m.h);
    const INF: f32 = 1e20;
    let mut g: Vec<f32> = m.px.iter().map(|&v| if (v != 0) == target { 0.0 } else { INF }).collect();
    // columns
    let cols: Vec<Vec<f32>> = (0..w).into_par_iter().map(|x| {
        let f: Vec<f32> = (0..h).map(|y| g[y * w + x]).collect();
        let (mut o, mut v, mut z) = (vec![0.0; h], vec![0usize; h], vec![0.0f32; h + 1]);
        dt1(&f, &mut o, &mut v, &mut z); o
    }).collect();
    for x in 0..w { for y in 0..h { g[y * w + x] = cols[x][y]; } }
    g.par_chunks_mut(w).for_each(|row| {
        let f = row.to_vec();
        let (mut v, mut z) = (vec![0usize; w], vec![0.0f32; w + 1]);
        dt1(&f, row, &mut v, &mut z);
    });
    g
}

pub fn erode(m: &Mask, r: f32) -> Mask {
    if r <= 0.0 { return m.clone(); }
    let d = sq_dist(m, false);
    Mask { w: m.w, h: m.h, px: d.iter().map(|&v| (v > r * r) as u8).collect() }
}
pub fn dilate(m: &Mask, r: f32) -> Mask {
    if r <= 0.0 { return m.clone(); }
    let d = sq_dist(m, true);
    Mask { w: m.w, h: m.h, px: d.iter().map(|&v| (v <= r * r) as u8).collect() }
}
pub fn open(m: &Mask, r: f32) -> Mask { dilate(&erode(m, r), r) }
pub fn close(m: &Mask, r: f32) -> Mask { erode(&dilate(m, r), r) }

/// Fills background regions not connected to the image border, up to `max_hole` pixels (0 = any size).
pub fn fill_holes(m: &Mask, max_hole: usize) -> Mask {
    let (w, h) = (m.w, m.h);
    let mut seen = vec![false; w * h];
    let mut out = m.clone();
    let mut stack = Vec::new();
    for start in 0..w * h {
        if m.px[start] != 0 || seen[start] { continue; }
        let (mut region, mut border) = (Vec::new(), false);
        seen[start] = true; stack.push(start);
        while let Some(i) = stack.pop() {
            region.push(i);
            let (x, y) = (i % w, i / w);
            if x == 0 || y == 0 || x == w - 1 || y == h - 1 { border = true; }
            for j in neighbours4(x, y, w, h) { if m.px[j] == 0 && !seen[j] { seen[j] = true; stack.push(j); } }
        }
        if !border && (max_hole == 0 || region.len() <= max_hole) { for i in region { out.px[i] = 1; } }
    }
    out
}

#[inline]
pub fn neighbours4(x: usize, y: usize, w: usize, h: usize) -> impl Iterator<Item = usize> {
    let mut a = [usize::MAX; 4];
    if x > 0 { a[0] = y * w + x - 1; }
    if x + 1 < w { a[1] = y * w + x + 1; }
    if y > 0 { a[2] = (y - 1) * w + x; }
    if y + 1 < h { a[3] = (y + 1) * w + x; }
    a.into_iter().filter(|&i| i != usize::MAX)
}

/// 8-connected component labelling. Returns labels (0 = background, 1..=n) and each component's pixels.
pub fn components(m: &Mask) -> (Vec<u32>, Vec<Vec<usize>>) {
    let (w, h) = (m.w, m.h);
    let mut label = vec![0u32; w * h];
    let mut comps = Vec::new();
    let mut stack = Vec::new();
    for start in 0..w * h {
        if m.px[start] == 0 || label[start] != 0 { continue; }
        let id = comps.len() as u32 + 1;
        let mut px = Vec::new();
        label[start] = id; stack.push(start);
        while let Some(i) = stack.pop() {
            px.push(i);
            let (x, y) = ((i % w) as i64, (i / w) as i64);
            for dy in -1..=1i64 { for dx in -1..=1i64 {
                let (nx, ny) = (x + dx, y + dy);
                if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 { continue; }
                let j = ny as usize * w + nx as usize;
                if m.px[j] != 0 && label[j] == 0 { label[j] = id; stack.push(j); }
            }}
        }
        comps.push(px);
    }
    (label, comps)
}

/// Smooths ragged edges: Gaussian-like blur (three box passes) of the mask, re-thresholded at 0.5.
/// Keeps area roughly unchanged while removing single-pixel jaggies.
pub fn smooth(m: &Mask, sigma: f32) -> Mask {
    if sigma <= 0.0 { return m.clone(); }
    let (w, h) = (m.w, m.h);
    let r = ((sigma * sigma * 4.0 + 1.0).sqrt() / 2.0).round().max(1.0) as usize; // three-pass box radius
    let mut f: Vec<f32> = m.px.iter().map(|&v| (v != 0) as u8 as f32).collect();
    for _ in 0..3 { box_h(&mut f, w, h, r); box_v(&mut f, w, h, r); }
    Mask { w, h, px: f.iter().map(|&v| (v >= 0.5) as u8).collect() }
}
fn box_h(f: &mut [f32], w: usize, _h: usize, r: usize) {
    f.par_chunks_mut(w).for_each(|row| {
        let src = row.to_vec();
        let mut acc: f32 = (0..=r.min(w - 1)).map(|i| src[i]).sum::<f32>() + src[0] * r as f32;
        for x in 0..w {
            row[x] = acc / (2 * r + 1) as f32;
            let add = src[(x + r + 1).min(w - 1)];
            let sub = src[x.saturating_sub(r)];
            acc += add - sub;
        }
    });
}
fn box_v(f: &mut [f32], w: usize, h: usize, r: usize) {
    let cols: Vec<Vec<f32>> = (0..w).into_par_iter().map(|x| {
        let src: Vec<f32> = (0..h).map(|y| f[y * w + x]).collect();
        let mut out = vec![0.0; h];
        let mut acc: f32 = (0..=r.min(h - 1)).map(|i| src[i]).sum::<f32>() + src[0] * r as f32;
        for y in 0..h {
            out[y] = acc / (2 * r + 1) as f32;
            acc += src[(y + r + 1).min(h - 1)] - src[y.saturating_sub(r)];
        }
        out
    }).collect();
    for x in 0..w { for y in 0..h { f[y * w + x] = cols[x][y]; } }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn disk(w: usize, cx: f32, cy: f32, r: f32) -> Mask {
        Mask { w, h: w, px: (0..w * w).map(|i| { let (x, y) = ((i % w) as f32, (i / w) as f32); (((x - cx).powi(2) + (y - cy).powi(2)) <= r * r) as u8 }).collect() }
    }
    #[test] fn distance_is_euclidean() {
        let mut m = Mask::new(21, 21); m.px[10 * 21 + 10] = 1;
        let d = sq_dist(&m, true);
        assert_eq!(d[10 * 21 + 13], 9.0); assert_eq!(d[13 * 21 + 14], 25.0);
    }
    #[test] fn opening_removes_specks_keeps_colony() {
        let mut m = disk(100, 50.0, 50.0, 20.0);
        m.px[5 * 100 + 5] = 1; m.px[90 * 100 + 90] = 1;
        let o = open(&m, 2.0);
        assert_eq!(o.px[5 * 100 + 5], 0);
        assert!((o.count() as f32 - disk(100, 50.0, 50.0, 20.0).count() as f32).abs() < 40.0);
    }
    #[test] fn closing_bridges_gap() {
        let mut m = disk(60, 30.0, 30.0, 15.0);
        for y in 0..60 { m.px[y * 60 + 30] = 0; }
        let c = close(&m, 2.0);
        assert_eq!(c.px[30 * 60 + 30], 1);
    }
    #[test] fn holes_filled_but_border_background_kept() {
        let mut m = disk(50, 25.0, 25.0, 15.0);
        for y in 22..28 { for x in 22..28 { m.px[y * 50 + x] = 0; } }
        let f = fill_holes(&m, 0);
        assert_eq!(f.px[25 * 50 + 25], 1); assert_eq!(f.px[0], 0);
        let g = fill_holes(&m, 10);
        assert_eq!(g.px[25 * 50 + 25], 0, "hole bigger than limit stays");
    }
    #[test] fn components_counted() {
        let mut m = disk(80, 20.0, 20.0, 8.0); m.or(&disk(80, 60.0, 60.0, 8.0));
        assert_eq!(components(&m).1.len(), 2);
    }
    #[test] fn smoothing_keeps_area() {
        let m = disk(100, 50.0, 50.0, 25.0);
        let s = smooth(&m, 2.0);
        assert!((s.count() as f32 / m.count() as f32 - 1.0).abs() < 0.03);
    }
}
