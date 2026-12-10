//! Image loading: decodes JPEG/PNG/TIFF/WebP/BMP, applies the EXIF orientation (phones store most photos
//! rotated) and reads the capture time, which orders a time-lapse when file names do not.
use image::{DynamicImage, RgbImage};
use std::path::Path;

pub struct Loaded {
    pub rgb: RgbImage,
    /// EXIF DateTimeOriginal as "YYYY-MM-DD HH:MM:SS", when the file has one.
    pub taken: Option<String>,
}

pub const MAX_PIXELS: u64 = 80_000_000;

pub fn load(path: &str) -> Result<Loaded, String> {
    let p = Path::new(path);
    if !p.is_file() { return Err(format!("Image not found: {path}")); }
    let bytes = std::fs::read(p).map_err(|e| format!("Could not read {path}: {e}"))?;
    let (orientation, taken) = exif_info(&bytes);
    let reader = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    let (w, h) = reader.into_dimensions().map_err(|e| format!("Unsupported or damaged image: {e}"))?;
    if w as u64 * h as u64 > MAX_PIXELS { return Err("Image is larger than 80 megapixels".into()); }
    let img = image::load_from_memory(&bytes).map_err(|e| format!("Unsupported or damaged image: {e}"))?;
    Ok(Loaded { rgb: orient(img, orientation).to_rgb8(), taken })
}

fn exif_info(bytes: &[u8]) -> (u32, Option<String>) {
    let Ok(ex) = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(bytes)) else { return (1, None) };
    let orientation = ex.get_field(exif::Tag::Orientation, exif::In::PRIMARY).and_then(|f| f.value.get_uint(0)).unwrap_or(1);
    let taken = [exif::Tag::DateTimeOriginal, exif::Tag::DateTimeDigitized, exif::Tag::DateTime].iter().find_map(|t| {
        let f = ex.get_field(*t, exif::In::PRIMARY)?;
        if let exif::Value::Ascii(ref v) = f.value {
            let s = String::from_utf8_lossy(v.first()?).to_string();
            let dt = exif::DateTime::from_ascii(s.as_bytes()).ok()?;
            Some(format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second))
        } else { None }
    });
    (orientation, taken)
}

fn orient(img: DynamicImage, o: u32) -> DynamicImage {
    match o {
        2 => img.fliph(), 3 => img.rotate180(), 4 => img.flipv(),
        5 => img.rotate90().fliph(), 6 => img.rotate90(), 7 => img.rotate270().fliph(), 8 => img.rotate270(),
        _ => img,
    }
}
