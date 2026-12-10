//! Matches colonies across a time-lapse so each colony keeps one id and gets its own growth curve.
//! All images share the dish-aligned crop frame, so matching is by pixel overlap of consecutive label maps:
//!  - a colony takes the id of the previous colony it overlaps most;
//!  - if two colonies claim the same previous colony (a split, or a new colony touching an old one),
//!    the larger overlap keeps the id and the other gets a new one;
//!  - a colony overlapping several previous ones (colonies that grew together) keeps the id of the largest
//!    overlap and lists the others in `merged_from`;
//!  - no overlap: nearest previous centroid within `max_jump` crop pixels, else a new id.
use image::{ImageBuffer, Luma};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

#[derive(Deserialize, Debug)]
pub struct Request {
    /// Image folders in time order.
    pub dirs: Vec<String>,
    #[serde(default = "default_jump")] pub max_jump: f64,
}
fn default_jump() -> f64 { 40.0 }

#[derive(Serialize, Debug, Clone)]
pub struct Link { pub label: u32, pub track: u32, pub merged_from: Vec<u32> }

#[derive(Serialize, Debug)]
pub struct Response { pub frames: Vec<Vec<Link>>, pub tracks: u32 }

fn labels(dir: &str) -> Result<(Vec<u16>, usize), String> {
    let img: ImageBuffer<Luma<u16>, Vec<u16>> = image::open(Path::new(dir).join("labels.png"))
        .map_err(|e| format!("Mask missing for {dir}: {e}"))?.to_luma16();
    let w = img.width() as usize;
    Ok((img.into_raw(), w))
}

pub fn track(req: &Request) -> Result<Response, String> {
    let mut frames = Vec::with_capacity(req.dirs.len());
    let mut next = 1u32;
    let mut prev: Option<(Vec<u16>, usize, HashMap<u32, u32>)> = None; // labels, width, label -> track
    for dir in &req.dirs {
        let (lab, w) = labels(dir)?;
        let n_lab = lab.iter().copied().max().unwrap_or(0) as u32;
        let mut cent = vec![(0.0f64, 0.0f64, 0usize); n_lab as usize + 1];
        for (i, &l) in lab.iter().enumerate() { if l > 0 { let c = &mut cent[l as usize]; c.0 += (i % w) as f64; c.1 += (i / w) as f64; c.2 += 1; } }
        let mut map: HashMap<u32, u32> = HashMap::new();
        let mut links = Vec::new();
        if let Some((pl, pw, ptrack)) = &prev {
            // overlap[(cur, prev)] = pixels
            let mut ov: HashMap<(u32, u32), usize> = HashMap::new();
            if *pw == w && pl.len() == lab.len() {
                for (a, b) in lab.iter().zip(pl.iter()) { if *a > 0 && *b > 0 { *ov.entry((*a as u32, *b as u32)).or_default() += 1; } }
            }
            // Best previous for each current, sorted by overlap so the largest claim wins.
            let mut claims: Vec<(usize, u32, u32)> = Vec::new();
            let mut others: HashMap<u32, Vec<u32>> = HashMap::new();
            for cur in 1..=n_lab {
                let mut best: Option<(usize, u32)> = None;
                for (&(c, p), &v) in &ov { if c == cur && best.map_or(true, |b| v > b.0) { best = Some((v, p)); } }
                if let Some((v, p)) = best {
                    claims.push((v, cur, p));
                    let mut o: Vec<u32> = ov.iter().filter(|(&(c, q), _)| c == cur && q != p).filter_map(|(&(_, q), _)| ptrack.get(&(q as u32)).copied()).collect();
                    o.sort(); o.dedup(); others.insert(cur, o);
                }
            }
            claims.sort_by(|a, b| b.0.cmp(&a.0));
            let mut taken = std::collections::HashSet::new();
            for (_, cur, p) in claims {
                if let Some(&t) = ptrack.get(&p) { if taken.insert(t) { map.insert(cur, t); } }
            }
            // Centroid fallback for colonies without overlap.
            let mut pc: HashMap<u32, (f64, f64, usize)> = HashMap::new();
            for (i, &l) in pl.iter().enumerate() { if l > 0 { let c = pc.entry(l as u32).or_default(); c.0 += (i % pw) as f64; c.1 += (i / pw) as f64; c.2 += 1; } }
            for cur in 1..=n_lab {
                if map.contains_key(&cur) || cent[cur as usize].2 == 0 { continue; }
                let (cx, cy) = (cent[cur as usize].0 / cent[cur as usize].2 as f64, cent[cur as usize].1 / cent[cur as usize].2 as f64);
                let best = pc.iter().filter_map(|(&p, &(sx, sy, k))| {
                    let t = *ptrack.get(&p)?; if taken.contains(&t) { return None; }
                    let d = ((sx / k as f64 - cx).powi(2) + (sy / k as f64 - cy).powi(2)).sqrt();
                    (d <= req.max_jump).then_some((d, t))
                }).min_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
                if let Some((_, t)) = best { taken.insert(t); map.insert(cur, t); }
            }
            // New colonies get ids largest first, so numbering follows size, not scan order.
            let mut order: Vec<u32> = (1..=n_lab).filter(|&c| cent[c as usize].2 > 0).collect();
            order.sort_by_key(|&c| std::cmp::Reverse(cent[c as usize].2));
            for cur in order {
                let t = *map.entry(cur).or_insert_with(|| { next += 1; next - 1 });
                let merged = others.remove(&cur).unwrap_or_default().into_iter().filter(|&o| o != t).collect();
                links.push(Link { label: cur, track: t, merged_from: merged });
            }
        } else {
            let mut order: Vec<u32> = (1..=n_lab).filter(|&c| cent[c as usize].2 > 0).collect();
            order.sort_by_key(|&c| std::cmp::Reverse(cent[c as usize].2));
            for cur in order { map.insert(cur, next); links.push(Link { label: cur, track: next, merged_from: vec![] }); next += 1; }
        }
        prev = Some((lab, w, map));
        frames.push(links);
    }
    Ok(Response { frames, tracks: next - 1 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Luma};
    fn write(dir: &std::path::Path, disks: &[(f64, f64, f64)]) {
        std::fs::create_dir_all(dir).unwrap();
        let img: ImageBuffer<Luma<u16>, Vec<u16>> = ImageBuffer::from_fn(200, 200, |x, y| {
            for (k, &(cx, cy, r)) in disks.iter().enumerate() { if (x as f64 - cx).powi(2) + (y as f64 - cy).powi(2) <= r * r { return Luma([k as u16 + 1]); } }
            Luma([0])
        });
        img.save(dir.join("labels.png")).unwrap();
    }
    #[test] fn ids_follow_size_and_persist_through_growth_and_merge() {
        let base = std::env::temp_dir().join(format!("moldez-track-{}", std::process::id()));
        let (a, b, c) = (base.join("a"), base.join("b"), base.join("c"));
        write(&a, &[(40.0, 40.0, 6.0), (140.0, 140.0, 12.0)]);           // small first in scan order
        write(&b, &[(40.0, 40.0, 14.0), (140.0, 140.0, 20.0), (40.0, 160.0, 5.0)]); // both grow, a new one appears
        write(&c, &[(90.0, 90.0, 80.0)]);                                   // everything grew together
        let d = |p: &std::path::Path| p.to_string_lossy().to_string();
        let r = track(&Request { dirs: vec![d(&a), d(&b), d(&c)], max_jump: 40.0 }).unwrap();
        let t = |f: usize, label: u32| r.frames[f].iter().find(|l| l.label == label).unwrap().track;
        assert_eq!(t(0, 2), 1, "largest colony is #1"); assert_eq!(t(0, 1), 2);
        assert_eq!(t(1, 2), 1); assert_eq!(t(1, 1), 2); assert_eq!(t(1, 3), 3);
        assert_eq!(r.frames[2].len(), 1);
        assert!(!r.frames[2][0].merged_from.is_empty(), "merge recorded");
        std::fs::remove_dir_all(base).ok();
    }
}
