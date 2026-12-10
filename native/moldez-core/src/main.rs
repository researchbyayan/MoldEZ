//! JSON-lines service used by the Electron main process: one request per stdin line, one reply per stdout line.
//! Every reply echoes the request's `id`.
//!   {"op":"analyze", image, out_dir, dish_model, colony_model, dish?}  find dish, crop, colony probabilities
//!   {"op":"clean", dir, params, previous?}                               clean mask, measure colonies
//!   {"op":"track", dirs}                                                  match colonies across a series
//!   {"op":"warm", model}                                                  load a model ahead of use
use moldez_core::{analyze, clean, onnx, track};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

fn handle(v: &Value) -> Value {
    let op = v.get("op").and_then(Value::as_str).unwrap_or("");
    fn wrap<T: serde::Serialize>(r: Result<T, String>) -> Value {
        match r { Ok(x) => json!({ "ok": x }), Err(e) => json!({ "error": e }) }
    }
    fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T, String> { serde_json::from_value(v.clone()).map_err(|e| e.to_string()) }
    match op {
        "analyze" => wrap(parse::<analyze::Request>(v).and_then(|r| analyze::analyze(&r))),
        "clean" => wrap(parse::<clean::Request>(v).and_then(|r| clean::clean(&r))),
        "track" => wrap(parse::<track::Request>(v).and_then(|r| track::track(&r))),
        "warm" => wrap(v.get("model").and_then(Value::as_str).ok_or("model path is required".to_string()).and_then(onnx::warm)),
        "version" => json!({ "ok": { "version": env!("CARGO_PKG_VERSION") } }),
        other => json!({ "error": format!("unknown op {other}") }),
    }
}

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let v: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let mut reply = std::panic::catch_unwind(|| handle(&v)).unwrap_or_else(|_| json!({ "error": "internal error" }));
        if let Some(id) = v.get("id") { reply["id"] = id.clone(); }
        let _ = writeln!(out, "{reply}");
        let _ = out.flush();
    }
}
