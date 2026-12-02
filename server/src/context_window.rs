//! Context window theo model — port từ lib/context-window.ts.
//! Đọc catalog ZCode (`zcode-builtin.json`), rule sau đè rule trước. Fallback: DEFAULT,
//! env `CONTEXT_WINDOW_TOKENS` override tất cả.

use std::path::PathBuf;
use std::sync::OnceLock;

pub const DEFAULT_CONTEXT_WINDOW: i64 = 200_000;

struct CtxRule {
    re: regex::Regex,
    ctx: i64,
}

fn config_paths() -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Ok(custom) = std::env::var("ZCODE_MODEL_CONFIG") {
        list.push(PathBuf::from(custom));
    }
    list.push(PathBuf::from("/opt/ZCode/resources/config/provider/zcode-builtin.json"));
    list.push(PathBuf::from(
        "/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json",
    ));
    list.push(PathBuf::from("C:/Program Files/ZCode/resources/config/provider/zcode-builtin.json"));
    list
}

fn load_rules() -> Vec<CtxRule> {
    for file in config_paths() {
        let raw = match std::fs::read_to_string(&file) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let parsed: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let rules = parsed
            .get("config")
            .and_then(|c| c.get("modelConfigRules"))
            .and_then(|m| m.get("modelRules"))
            .and_then(|r| r.as_array());
        let Some(rules) = rules else { continue };
        let mut out = Vec::new();
        for r in rules {
            let Some(mm) = r.get("modelMatch").and_then(|m| m.as_str()) else {
                continue;
            };
            let ctx = r
                .get("config")
                .and_then(|c| c.get("properties"))
                .and_then(|p| p.get("contextWindow"))
                .and_then(|c| c.as_f64());
            let Some(ctx) = ctx else { continue };
            if !ctx.is_finite() || ctx <= 0.0 {
                continue;
            }
            // regex hỏng trong config — bỏ rule đó (không chết app)
            let Ok(re) = regex::Regex::new(&format!("(?i){mm}")) else {
                continue;
            };
            out.push(CtxRule { re, ctx: ctx.round() as i64 });
        }
        if !out.is_empty() {
            return out;
        }
    }
    Vec::new()
}

fn rules() -> &'static Vec<CtxRule> {
    static RULES: OnceLock<Vec<CtxRule>> = OnceLock::new();
    RULES.get_or_init(load_rules)
}

/// Limit context (token) của model — catalog ZCode > env > DEFAULT.
pub fn context_window_for(model_id: Option<&str>) -> i64 {
    if let Ok(env) = std::env::var("CONTEXT_WINDOW_TOKENS") {
        if let Ok(v) = env.parse::<f64>() {
            if v.is_finite() && v > 0.0 {
                return v.round() as i64;
            }
        }
    }
    let Some(model_id) = model_id else {
        return DEFAULT_CONTEXT_WINDOW;
    };
    if model_id.is_empty() {
        return DEFAULT_CONTEXT_WINDOW;
    }
    let mut hit = DEFAULT_CONTEXT_WINDOW;
    let mut matched = false;
    for r in rules() {
        if r.re.is_match(model_id) {
            hit = r.ctx;
            matched = true;
        }
    }
    if matched {
        hit
    } else {
        DEFAULT_CONTEXT_WINDOW
    }
}
