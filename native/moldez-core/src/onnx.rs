//! Shared ONNX Runtime wrapper for the built-in models (dish finder, colony segmenter).
//! The runtime library ships with the app; Electron points `ORT_DYLIB_PATH` at it when it starts
//! `moldez-core`. Sessions are loaded once per model file and kept for later calls.
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use ndarray::{ArrayD, IxDyn};
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;

pub(crate) static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();

/// The ONNX Runtime library must be present before ort touches it (ort panics otherwise).
fn runtime_ready() -> Result<(), String> {
    match std::env::var_os("ORT_DYLIB_PATH") {
        Some(p) if std::path::Path::new(&p).is_file() => Ok(()),
        Some(_) => Err("The ONNX Runtime library in this build is missing".into()),
        None => Err("ONNX Runtime location not set (ORT_DYLIB_PATH)".into()),
    }
}

fn open(path: &str) -> Result<Session, String> {
    runtime_ready()?;
    if !std::path::Path::new(path).is_file() { return Err(format!("Model file not found: {path}")); }
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| open_inner(path)))
        .unwrap_or_else(|_| Err("ONNX Runtime could not be loaded".into()))
}

fn open_inner(path: &str) -> Result<Session, String> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8);
    Session::builder()
        .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
        .and_then(|b| b.with_intra_threads(threads))
        .and_then(|b| b.commit_from_file(path))
        .map_err(|e| format!("Could not load model {}: {e}", std::path::Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or(path)))
}

/// Loads the model ahead of its first use.
pub fn warm(path: &str) -> Result<(), String> { run(path, &[], &[]).map(|_| ()) }

/// Runs the model at `path` with named f32 inputs; returns the requested outputs in order.
/// With no inputs it only loads the model.
pub fn run(path: &str, inputs: &[(&str, ArrayD<f32>)], outputs: &[&str]) -> Result<Vec<ArrayD<f32>>, String> {
    let map = SESSIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map.lock().map_err(|_| "Model lock poisoned".to_string())?;
    if !map.contains_key(path) { let s = open(path)?; map.insert(path.to_string(), s); }
    if inputs.is_empty() { return Ok(vec![]); }
    let session = map.get_mut(path).unwrap();
    let mut values = Vec::with_capacity(inputs.len());
    for (name, arr) in inputs {
        let t = Tensor::from_array(arr.clone()).map_err(|e| e.to_string())?;
        values.push((name.to_string(), t.into_dyn()));
    }
    let out = session.run(values).map_err(|e| format!("Model failed: {e}"))?;
    outputs.iter().map(|name| {
        let v = out.get(*name).ok_or_else(|| format!("Model output {name} missing"))?;
        let (shape, data) = v.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        let dims: Vec<usize> = shape.iter().map(|d| *d as usize).collect();
        ArrayD::from_shape_vec(IxDyn(&dims), data.to_vec()).map_err(|e| e.to_string())
    }).collect()
}

/// Runs a single-input, single-output model (the MoldEZ segmenters) whatever its tensor names are.
pub fn run_first(path: &str, input: ArrayD<f32>) -> Result<ArrayD<f32>, String> {
    let map = SESSIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map.lock().map_err(|_| "Model lock poisoned".to_string())?;
    if !map.contains_key(path) { let s = open(path)?; map.insert(path.to_string(), s); }
    let session = map.get_mut(path).unwrap();
    let in_name = session.inputs.first().ok_or("Model has no input")?.name.clone();
    let out_name = session.outputs.first().ok_or("Model has no output")?.name.clone();
    let t = Tensor::from_array(input).map_err(|e| e.to_string())?;
    let out = session.run(vec![(in_name, t.into_dyn())]).map_err(|e| format!("Model failed: {e}"))?;
    let v = out.get(out_name.as_str()).ok_or("Model output missing")?;
    let (shape, data) = v.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    let dims: Vec<usize> = shape.iter().map(|d| *d as usize).collect();
    ArrayD::from_shape_vec(IxDyn(&dims), data.to_vec()).map_err(|e| e.to_string())
}
