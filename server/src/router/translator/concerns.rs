//! Các concern dùng chung của translator — port của `lib/router/translator/concerns/*`:
//! json.js, image.js (phần thuần), message.js, finishReason.js, usage.js,
//! reasoning.js, thinking.js, thinkingUnified.js, toolCall.js, paramSupport.js.
//!
//! Kèm theo: bảng capabilities model (port của providers/capabilities.js +
//! providers/thinkingLevels.js) vì applyThinking/adjustMaxTokens/
//! stripUnsupportedParams đều đọc bảng này.
//!
//! shortcut: các phần mạng/IO của image.js (fetchImageAsBase64, SSRF guard) và
//! providers/PROVIDERS registry không port — không consumer nào trong các cặp
//! translator bản rút gọn; PROVIDER_CAPABILITIES (nvidia/codex/kiro/codebuddy-cn/
//! qoder/poolside) bỏ vì provider thực của app chỉ là glm/ollama — lookup
//! per-provider luôn trượt, hành vi giữ nguyên.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::schema;
use super::{UpstreamFormat, now_ms};

// ── json.js ────────────────────────────────────────────────────────────

/// safeParseJSON: non-string passthrough; lỗi parse → fallback.
pub(crate) fn safe_parse_json(s: &Value, fallback: Value) -> Value {
    match s {
        Value::String(text) => serde_json::from_str(text).unwrap_or(fallback),
        other => other.clone(),
    }
}

// ── image.js (phần thuần, không mạng) ──────────────────────────────────

pub(crate) fn encode_data_uri(mime_type: &str, base64: &str) -> String {
    format!("data:{};base64,{}", mime_type, base64)
}

fn data_uri_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^data:([^;]+);base64,([\s\S]+)$").unwrap())
}

/// parseDataUri → Some((mimeType, base64)) hoặc None.
pub(crate) fn parse_data_uri(url: Option<&Value>) -> Option<(String, String)> {
    let url = url?.as_str()?;
    let c = data_uri_re().captures(url)?;
    Some((c[1].to_string(), c[2].to_string()))
}

// ── message.js ─────────────────────────────────────────────────────────

/// collapseTextParts: 1 part text duy nhất → text của nó (Option None = text
/// undefined của JS → caller phải BỎ khoá content), mảng nhiều part → giữ mảng.
pub(crate) fn collapse_text_parts(parts: Vec<Value>) -> Option<Value> {
    if parts.len() == 1 && parts[0].get("type").and_then(Value::as_str) == Some(schema::OPENAI_TEXT) {
        // JS trả parts[0].text — undefined khi block text thiếu text → bỏ khoá.
        return parts[0].get("text").cloned();
    }
    Some(Value::Array(parts))
}

pub(crate) fn extract_text_content(content: Option<&Value>, separator: &str) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter(|c| c.get("type").and_then(Value::as_str) == Some(schema::OPENAI_TEXT))
            .filter_map(|c| c.get("text"))
            .map(|t| t.as_str().unwrap_or_default().to_string())
            .collect::<Vec<_>>()
            .join(separator),
        _ => String::new(),
    }
}

// ── Tiện ích mô phỏng JS ───────────────────────────────────────────────

pub(crate) fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => n.as_f64().map_or(false, |f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// String(v || "") — dùng cho description kiểu JS ép chuỗi.
pub(crate) fn js_string_or_empty(v: Option<&Value>) -> String {
    match v {
        Some(x) if js_truthy(x) => match x {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            other => other.to_string(),
        },
        _ => String::new(),
    }
}

/// v || "" — giá trị nguyên dạng, falsy → chuỗi rỗng.
pub(crate) fn js_val_or_empty(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js_truthy(x) => x.clone(),
        _ => Value::String(String::new()),
    }
}

/// Number(v) của JS cho budget/level (string, bool, number; khác → NaN).
fn js_number(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

// ── finishReason.js ────────────────────────────────────────────────────

/// toOpenAIFinish — upstream finish/stop reason → OpenAI finish_reason.
/// shortcut: nhánh gemini/commandcode/kiro cắt — bản rút gọn chỉ gọi với
/// "claude" và "ollama"; default arm giữ cho reason lạ.
pub(crate) fn to_openai_finish(reason: Option<&str>, format: &str) -> String {
    match format {
        "claude" => match reason {
            Some(schema::STOP_END_TURN) | Some(schema::STOP_SEQUENCE) | None => schema::FINISH_STOP.into(),
            Some(schema::STOP_MAX_TOKENS) => schema::FINISH_LENGTH.into(),
            Some(schema::STOP_TOOL_USE) => schema::FINISH_TOOL_CALLS.into(),
            _ => schema::FINISH_STOP.into(),
        },
        "ollama" => match reason {
            Some("tool_calls") | Some("tool_use") => schema::FINISH_TOOL_CALLS.into(),
            Some("length") | Some("max_tokens") => schema::FINISH_LENGTH.into(),
            _ => schema::FINISH_STOP.into(),
        },
        _ => reason.filter(|r| !r.is_empty()).unwrap_or(schema::FINISH_STOP).into(),
    }
}

/// fromOpenAIFinish(format="claude") — OpenAI finish_reason → claude stop_reason.
pub(crate) fn from_openai_finish(reason: Option<&str>) -> &'static str {
    match reason {
        Some(schema::FINISH_LENGTH) => schema::STOP_MAX_TOKENS,
        Some(schema::FINISH_TOOL_CALLS) => schema::STOP_TOOL_USE,
        // "stop" và mọi giá trị lạ/null → end_turn (default arm của JS).
        _ => schema::STOP_END_TURN,
    }
}

// ── usage.js ───────────────────────────────────────────────────────────

fn n(v: Option<&Value>) -> i64 {
    v.and_then(Value::as_i64).unwrap_or(0)
}

#[allow(clippy::too_many_arguments)]
fn build_usage(
    prompt_tokens: i64,
    completion_tokens: i64,
    total_tokens: i64,
    cached_tokens: i64,
    cache_creation_tokens: i64,
    reasoning_tokens: i64,
) -> Value {
    let mut usage = json!({
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
    });
    if cached_tokens > 0 || cache_creation_tokens > 0 {
        let mut details = Map::new();
        if cached_tokens > 0 {
            details.insert("cached_tokens".into(), json!(cached_tokens));
        }
        if cache_creation_tokens > 0 {
            details.insert("cache_creation_tokens".into(), json!(cache_creation_tokens));
        }
        usage["prompt_tokens_details"] = Value::Object(details);
    }
    if reasoning_tokens > 0 {
        usage["completion_tokens_details"] = json!({ "reasoning_tokens": reasoning_tokens });
    }
    usage
}

/// toOpenAIUsage — shortcut: chỉ còn extractor "claude" và "ollama";
/// gemini/kiro/commandcode thuộc format đã cắt khỏi bản rút gọn.
pub(crate) fn to_openai_usage(raw: &Value, kind: &str) -> Option<Value> {
    if !raw.is_object() {
        return None;
    }
    match kind {
        "claude" => {
            let input = n(raw.get("input_tokens"));
            let output = n(raw.get("output_tokens"));
            let cache_read = n(raw.get("cache_read_input_tokens"));
            let cache_create = n(raw.get("cache_creation_input_tokens"));
            let prompt = input + cache_read + cache_create;
            Some(build_usage(prompt, output, prompt + output, cache_read, cache_create, 0))
        }
        "ollama" => {
            let input = n(raw.get("prompt_eval_count"));
            let output = n(raw.get("eval_count"));
            Some(build_usage(input, output, input + output, 0, 0, 0))
        }
        _ => None,
    }
}

// ── reasoning.js ───────────────────────────────────────────────────────

pub(crate) fn reasoning_delta(text: &str, with_role: bool) -> Value {
    if with_role {
        json!({ "role": schema::ROLE_ASSISTANT, "reasoning_content": text })
    } else {
        json!({ "reasoning_content": text })
    }
}

/// extractReasoningText — reasoning_content / reasoning / reasoning_details[]
/// qua các shape vendor (GLM/Qwen/DeepSeek/Kimi/MiniMax…).
pub(crate) fn extract_reasoning_text(delta: Option<&Value>) -> String {
    let Some(delta) = delta else { return String::new() };
    if let Some(s) = delta.get("reasoning_content").and_then(Value::as_str) {
        if !s.is_empty() {
            return s.to_string();
        }
    }
    if let Some(s) = delta.get("reasoning").and_then(Value::as_str) {
        if !s.is_empty() {
            return s.to_string();
        }
    }
    if let Some(details) = delta.get("reasoning_details").and_then(Value::as_array) {
        return details
            .iter()
            .map(|d| match d {
                Value::String(s) => s.clone(),
                other => other
                    .get("text")
                    .filter(|t| js_truthy(t))
                    .or_else(|| other.get("content").filter(|t| js_truthy(t)))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            })
            .collect::<Vec<_>>()
            .join("");
    }
    String::new()
}

// ── thinking.js (maps) ─────────────────────────────────────────────────

const LEVEL_TO_BUDGET: &[(&str, i64)] = &[
    ("none", 0),
    ("minimal", 512),
    ("low", 1024),
    ("medium", 8192),
    ("high", 24576),
    ("xhigh", 32768),
    ("max", 128000),
];

fn effort_to_budget(effort: &str) -> Option<i64> {
    let lower = effort.to_lowercase();
    LEVEL_TO_BUDGET.iter().find(|(k, _)| *k == lower).map(|(_, v)| *v)
}

/// OpenAI reasoning_effort → Gemini thinkingLevel ("none"/"off" → minimal).
fn effort_to_thinking_level(effort: &str) -> String {
    let e = effort.to_lowercase();
    let e = e.trim();
    if e == "none" || e == "off" {
        "minimal".into()
    } else if e == "xhigh" || e == "max" {
        "high".into()
    } else {
        e.to_string()
    }
}

fn budget_to_level(budget: f64) -> Option<&'static str> {
    if budget <= 0.0 {
        return None;
    }
    if budget <= 768.0 {
        Some("minimal")
    } else if budget <= 4096.0 {
        Some("low")
    } else if budget <= 16384.0 {
        Some("medium")
    } else if budget <= 28672.0 {
        Some("high")
    } else {
        Some("xhigh")
    }
}

// ── thinkingUnified.js ─────────────────────────────────────────────────

/// Ý định thinking thống nhất: { mode, budget?, level? } của JS.
#[derive(Clone, Debug, PartialEq)]
pub enum ThinkingCfg {
    None,
    Auto,
    Level(String),
    Budget(f64),
}

/// stripThinkingSuffix: "model(value)" → "model" (không đổi khi không có suffix).
pub fn strip_thinking_suffix(model_id: &str) -> String {
    fn suffix_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::new(r"^(.*)\([^()]+\)\s*$").unwrap())
    }
    match suffix_re().captures(model_id) {
        Some(c) => c[1].trim().to_string(),
        None => model_id.to_string(),
    }
}

fn parse_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(.*)\(([^()]+)\)\s*$").unwrap())
}

/// parseSuffix: "model(value)" → (cleanModel, override | None).
/// value: tên level (high) | số (8192) | auto | none.
pub(crate) fn parse_suffix(model: &str) -> (String, Option<ThinkingCfg>) {
    let Some(c) = parse_suffix_re().captures(model) else {
        return (model.to_string(), None);
    };
    let clean_model = c[1].trim().to_string();
    let raw = c[2].trim().to_lowercase();
    if raw == "none" || raw == "off" {
        return (clean_model, Some(ThinkingCfg::None));
    }
    if raw == "auto" {
        return (clean_model, Some(ThinkingCfg::Auto));
    }
    if raw == "ultra" {
        return (clean_model, Some(ThinkingCfg::Level("ultra".into())));
    }
    if Regex::new(r"^\d+$").unwrap().is_match(&raw) {
        return (clean_model, Some(ThinkingCfg::Budget(raw.parse::<f64>().unwrap_or(0.0))));
    }
    if effort_to_budget(&raw).is_some() {
        return (clean_model, Some(ThinkingCfg::Level(raw)));
    }
    (clean_model, None)
}

/// extractThinking / captureThinking — nhận diện intent từ body đa hình
/// (output_config.effort → reasoning_effort/reasoning.effort → thinking →
/// thinkingConfig Gemini → enable_thinking Qwen).
pub fn capture_thinking(body: &Value) -> Option<ThinkingCfg> {
    if !body.is_object() {
        return None;
    }

    // Claude output_config.effort (ưu tiên cao nhất).
    if let Some(e) = body
        .get("output_config")
        .and_then(|oc| oc.get("effort"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        let e = e.to_lowercase();
        return Some(match e.as_str() {
            "none" | "off" => ThinkingCfg::None,
            "auto" => ThinkingCfg::Auto,
            _ => ThinkingCfg::Level(e),
        });
    }

    // OpenAI chat: `reasoning_effort ?? (typeof reasoning === "object" ? reasoning?.effort : null)`
    // — lưu ý `??` bỏ qua null, còn typeof null === "object" trong JS.
    let effort = body
        .get("reasoning_effort")
        .filter(|v| !v.is_null())
        .or_else(|| {
            let r = body.get("reasoning")?;
            if r.is_object() {
                r.get("effort").filter(|v| !v.is_null())
            } else {
                None
            }
        })
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    if let Some(effort) = effort {
        let e = effort.to_lowercase();
        return Some(match e.as_str() {
            "none" | "off" => ThinkingCfg::None,
            "auto" => ThinkingCfg::Auto,
            _ => ThinkingCfg::Level(e),
        });
    }

    // Claude shape.
    if let Some(t) = body.get("thinking").filter(|v| js_truthy(v)).filter(|v| v.is_object()) {
        match t.get("type").and_then(Value::as_str) {
            Some("disabled") => return Some(ThinkingCfg::None),
            Some("adaptive") | Some("enabled") => {
                if let Some(budget) = js_number(t.get("budget_tokens")).filter(|b| b.is_finite() && *b > 0.0) {
                    return Some(ThinkingCfg::Budget(budget));
                }
                return Some(ThinkingCfg::Auto);
            }
            _ => {}
        }
    }

    // Gemini shape (top-level / generationConfig / envelope request).
    let tc = body
        .get("thinkingConfig")
        .filter(|v| js_truthy(v))
        .or_else(|| body.get("generationConfig").and_then(|g| g.get("thinkingConfig")).filter(|v| js_truthy(v)))
        .or_else(|| {
            body.get("request")
                .and_then(|r| r.get("generationConfig"))
                .and_then(|g| g.get("thinkingConfig"))
                .filter(|v| js_truthy(v))
        });
    if let Some(tc) = tc.filter(|v| v.is_object()) {
        if let Some(level) = tc.get("thinkingLevel").and_then(Value::as_str) {
            return Some(ThinkingCfg::Level(level.to_lowercase()));
        }
        if let Some(tb) = js_number(tc.get("thinkingBudget")).filter(|b| b.is_finite()) {
            return Some(match tb {
                b if b == 0.0 => ThinkingCfg::None,
                b if b < 0.0 => ThinkingCfg::Auto,
                b => ThinkingCfg::Budget(b),
            });
        }
    }

    // Qwen shape.
    if body.get("enable_thinking").map(|v| v == &Value::Bool(false)).unwrap_or(false) {
        return Some(ThinkingCfg::None);
    }
    if body.get("enable_thinking").map(|v| v == &Value::Bool(true)).unwrap_or(false) {
        if let Some(tb) = js_number(body.get("thinking_budget")).filter(|b| b.is_finite() && *b > 0.0) {
            return Some(ThinkingCfg::Budget(tb));
        }
        return Some(ThinkingCfg::Auto);
    }

    None
}

const NATIVE_ONLY_FORMATS: &[&str] = &["gemini-level", "gemini-budget", "claude-budget", "claude-adaptive", "kiro"];

/// resolveFormat — provider luôn None trong bản rút gọn (nhánh
/// PROVIDERS[provider].thinkingFormat cắt).
fn resolve_format(target: UpstreamFormat, model: &str, caps: &Capabilities) -> &'static str {
    let _ = model;
    let is_openai_wire = matches!(target, UpstreamFormat::Openai);
    if let Some(fmt) = caps.thinking_format {
        if !(is_openai_wire && NATIVE_ONLY_FORMATS.contains(&fmt)) {
            return fmt;
        }
    }
    // FORMAT_TO_NATIVE — ollama không có entry → rơi về "openai".
    match target {
        UpstreamFormat::Openai | UpstreamFormat::Ollama => "openai",
        UpstreamFormat::Claude => "claude-budget",
    }
}

/// toBudget — None = undefined (không nhận diện được), Some(-1) = auto.
fn to_budget(cfg: &ThinkingCfg, range: Option<(i64, i64)>) -> Option<f64> {
    let mut budget = match cfg {
        ThinkingCfg::Budget(b) => Some(*b),
        ThinkingCfg::Level(level) => effort_to_budget(level).map(|v| v as f64),
        ThinkingCfg::Auto => return Some(-1.0),
        ThinkingCfg::None => None,
    }?;
    if let Some((min, max)) = range {
        if budget < min as f64 {
            budget = min as f64;
        }
        if budget > max as f64 {
            budget = max as f64;
        }
    }
    Some(budget)
}

fn to_level(cfg: &ThinkingCfg) -> Option<String> {
    match cfg {
        ThinkingCfg::Level(l) => Some(l.clone()),
        ThinkingCfg::Budget(b) => Some(budget_to_level(*b).unwrap_or("medium").to_string()),
        ThinkingCfg::Auto => Some("auto".into()),
        ThinkingCfg::None => None,
    }
}

fn normalize_openai_level(level: &str, supported_levels: Option<&[&'static str]>) -> String {
    if level != "max" && level != "ultra" {
        return level.to_string();
    }
    if let Some(levels) = supported_levels {
        if levels.contains(&level) {
            return level.to_string();
        }
        if level == "ultra" && levels.contains(&"max") {
            return "max".into();
        }
    }
    "xhigh".into()
}

fn to_gemini_thinking_level(cfg: &ThinkingCfg) -> String {
    let raw = if cfg == &ThinkingCfg::Auto {
        "high".to_string()
    } else {
        to_level(cfg).unwrap_or_else(|| "high".into())
    };
    effort_to_thinking_level(&raw)
}

fn to_kimi_reasoning_effort(cfg: &ThinkingCfg) -> Option<String> {
    match to_level(cfg)?.as_str() {
        "auto" => Some("high".into()),
        "minimal" => Some("low".into()),
        "xhigh" => Some("max".into()),
        l if ["low", "medium", "high", "max"].contains(&l) => Some(l.to_string()),
        _ => None,
    }
}

const GEMINI_LEVEL_OUTPUT_FLOOR_MINIMAL: i64 = 4096;
const GEMINI_LEVEL_OUTPUT_FLOOR_LOW: i64 = 8192;
const GEMINI_LEVEL_OUTPUT_FLOOR_MEDIUM: i64 = 16384;
const GEMINI_LEVEL_OUTPUT_FLOOR_HIGH: i64 = 65535;

fn gemini_level_output_floor(level: &str) -> i64 {
    match level {
        "minimal" => GEMINI_LEVEL_OUTPUT_FLOOR_MINIMAL,
        "low" => GEMINI_LEVEL_OUTPUT_FLOOR_LOW,
        "medium" => GEMINI_LEVEL_OUTPUT_FLOOR_MEDIUM,
        _ => GEMINI_LEVEL_OUTPUT_FLOOR_HIGH,
    }
}

fn gemini_budget_output_floor(budget: f64) -> i64 {
    if budget == -1.0 || !budget.is_finite() {
        32768
    } else if budget <= 1024.0 {
        8192
    } else if budget <= 8192.0 {
        16384
    } else if budget <= 24576.0 {
        32768
    } else {
        65535
    }
}

/// Gemini lồng thinkingConfig trong generationConfig (hoặc envelope request).
/// Mutate body để đảm bảo generationConfig tồn tại, trả về tham chiếu mutating.
fn gemini_generation_config_mut(body: &mut Value) -> &mut Value {
    let in_request = body.get("request").map_or(false, Value::is_object);
    let root = if in_request { body.get_mut("request").unwrap() } else { body };
    if !root.get("generationConfig").map_or(false, Value::is_object) {
        if let Some(map) = root.as_object_mut() {
            map.insert("generationConfig".into(), json!({}));
        }
    }
    root.get_mut("generationConfig").unwrap()
}

fn set_gemini_thinking(body: &mut Value, tc: Value) {
    let gc = gemini_generation_config_mut(body);
    if let Some(map) = gc.as_object_mut() {
        map.insert("thinkingConfig".into(), tc);
    }
}

fn ensure_gemini_output_floor(body: &mut Value, floor: i64, caps: &Capabilities) {
    let target = floor.min(caps.max_output);
    let gc = gemini_generation_config_mut(body);
    let current = gc.get("maxOutputTokens").and_then(Value::as_f64);
    if current.map_or(true, |c| c < target as f64) {
        if let Some(map) = gc.as_object_mut() {
            map.insert("maxOutputTokens".into(), json!(target));
        }
    }
}

/// stripAll — xoá mọi field thinking đã biết trước khi ghi format mới.
fn strip_all(body: &mut Value) {
    let Some(map) = body.as_object_mut() else { return };
    map.remove("thinking");
    map.remove("reasoning_effort");
    map.remove("reasoning");
    map.remove("thinkingConfig");
    map.remove("enable_thinking");
    map.remove("thinking_budget");
    map.remove("output_config");
    if let Some(gc) = map.get_mut("generationConfig").filter(|v| v.is_object()) {
        if let Some(gmap) = gc.as_object_mut() {
            gmap.remove("thinkingConfig");
        }
    }
    if let Some(req) = map.get_mut("request").filter(|v| v.is_object()) {
        if let Some(rmap) = req.as_object_mut() {
            if let Some(gc) = rmap.get_mut("generationConfig").filter(|v| v.is_object()) {
                if let Some(gcmap) = gc.as_object_mut() {
                    gcmap.remove("thinkingConfig");
                }
            }
        }
    }
}

/// applyFormat — chuyển intent thành format native của provider. Port đủ mọi
/// nhánh format (dữ liệu quyết định theo bảng capabilities, không theo app).
fn apply_format(
    fmt: &str,
    body: &mut Value,
    cfg: &ThinkingCfg,
    caps: &Capabilities,
    supported_levels: Option<&[&'static str]>,
) {
    let none = cfg == &ThinkingCfg::None;
    let can_disable = caps.thinking_can_disable;
    // Model không tắt được thinking → clamp "none" về effort tối thiểu.
    let eff = if none && !can_disable {
        ThinkingCfg::Level("minimal".into())
    } else {
        cfg.clone()
    };

    match fmt {
        "openai" => {
            if none && can_disable {
                body["reasoning_effort"] = json!("none");
                return;
            }
            if let Some(level) = to_level(&eff) {
                body["reasoning_effort"] = json!(normalize_openai_level(&level, supported_levels));
            }
        }
        "claude-adaptive" => {
            if none && can_disable {
                body["thinking"] = json!({ "type": "disabled" });
                return;
            }
            if can_disable {
                body["thinking"] = json!({ "type": "adaptive" });
            } else if let Some(map) = body.as_object_mut() {
                map.remove("thinking");
            }
            let level = to_level(&eff);
            let effort = match level.as_deref() {
                Some("xhigh") | Some("auto") => json!("high"),
                Some(s) => json!(s),
                None => Value::Null,
            };
            body["output_config"] = json!({ "effort": effort });
        }
        "claude-budget" => {
            if none && can_disable {
                body["thinking"] = json!({ "type": "disabled" });
                return;
            }
            let budget = to_budget(&eff, caps.thinking_range);
            body["thinking"] = if budget == Some(-1.0) {
                json!({ "type": "enabled" })
            } else {
                json!({ "type": "enabled", "budget_tokens": num_f64(budget.filter(|b| *b != 0.0).unwrap_or(8192.0)) })
            };
        }
        "gemini-level" => {
            let level = if none { "minimal".to_string() } else { to_gemini_thinking_level(&eff) };
            set_gemini_thinking(
                body,
                json!({ "thinkingLevel": level, "includeThoughts": level != "minimal" }),
            );
            ensure_gemini_output_floor(body, gemini_level_output_floor(&level), caps);
        }
        "gemini-budget" => {
            if none && can_disable {
                set_gemini_thinking(body, json!({ "thinkingBudget": 0, "includeThoughts": false }));
                return;
            }
            let budget = to_budget(&eff, caps.thinking_range);
            let b = budget.unwrap_or(-1.0);
            set_gemini_thinking(body, json!({ "thinkingBudget": num_f64(b), "includeThoughts": true }));
            ensure_gemini_output_floor(body, gemini_budget_output_floor(b), caps);
        }
        "zai" => {
            // Z.ai bỏ qua thinking.disabled → phải dùng enable_thinking:false.
            if none && can_disable {
                body["enable_thinking"] = json!(false);
                if let Some(map) = body.as_object_mut() {
                    map.remove("thinking");
                }
                return;
            }
            body["thinking"] = json!({ "type": "enabled" });
            // reasoning_effort chỉ được z.ai đọc từ GLM-5.2 trở đi.
            if caps.thinking_effort_supported {
                let zai_lvl = to_level(&eff);
                body["reasoning_effort"] = json!(match zai_lvl.as_deref() {
                    Some("low") | Some("minimal") => "low",
                    Some("high") | Some("medium") => "high",
                    _ => "max",
                });
            }
        }
        "qwen" => {
            if none && can_disable {
                body["enable_thinking"] = json!(false);
                return;
            }
            body["enable_thinking"] = json!(true);
            if let Some(budget) = to_budget(&eff, caps.thinking_range).filter(|b| b.is_finite() && *b > 0.0) {
                body["thinking_budget"] = json!(num_f64(budget));
            }
        }
        "deepseek" => {
            if none && can_disable {
                body["thinking"] = json!({ "type": "disabled" });
                return;
            }
            body["thinking"] = json!({ "type": "enabled" });
            // DeepSeek: low/medium→high, xhigh/max→max.
            let level = to_level(&eff);
            body["reasoning_effort"] = json!(match level.as_deref() {
                Some("xhigh") | Some("max") => "max",
                _ => "high",
            });
        }
        "kimi" => {
            if none && can_disable {
                body["thinking"] = json!({ "type": "disabled" });
                return;
            }
            if let Some(effort) = to_kimi_reasoning_effort(&eff) {
                body["reasoning_effort"] = json!(effort);
            }
        }
        "minimax" => {
            // M3 adaptive; M2.x không tắt được (clamp qua canDisable).
            body["thinking"] = json!({ "type": if none && can_disable { "disabled" } else { "adaptive" } });
        }
        "hunyuan" => {
            if none && can_disable {
                body["thinking"] = json!({ "type": "disabled" });
                return;
            }
            let budget = to_budget(&eff, caps.thinking_range);
            body["thinking"] = if budget == Some(-1.0) {
                json!({ "type": "enabled" })
            } else {
                json!({ "type": "enabled", "budget_tokens": num_f64(budget.filter(|b| *b != 0.0).unwrap_or(8192.0)) })
            };
        }
        "step" => {
            if none && can_disable {
                return;
            }
            if let Some(level) = to_level(&eff) {
                body["reasoning_effort"] = json!(if level == "xhigh" || level == "max" { "high".to_string() } else { level });
            }
        }
        "tokenrouter" => {
            // reasoning_effort enum low/medium/high/xhigh/max — chê "none"/"auto"
            // nên bỏ field cho upstream tự dùng default.
            if none || eff == ThinkingCfg::Auto {
                return;
            }
            if let Some(level) = to_level(&eff) {
                body["reasoning_effort"] = json!(level);
            }
        }
        // "kiro": thinking inject qua system-tag trong translator kiro (đã cắt).
        _ => {}
    }
}

/// Ép f64 ra JSON number (JS number; tránh in "8192.0").
fn num_f64(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9.0e15 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

/// applyThinking — chuẩn hoá thinking về format native của target.
/// Mutate body; no-op khi model không có khả năng reasoning.
pub fn apply_thinking(
    target: UpstreamFormat,
    model: &str,
    body: &mut Value,
    intent: Option<ThinkingCfg>,
) {
    if !body.is_object() {
        return;
    }
    let (clean_model, override_cfg) = parse_suffix(model);
    let cfg = override_cfg.or(intent).or_else(|| capture_thinking(body));
    let caps = get_capabilities_for_model(None, &clean_model);
    if !caps.reasoning {
        strip_all(body);
        return;
    }
    let Some(cfg) = cfg else { return };
    let fmt = resolve_format(target, &clean_model, &caps);
    let supported_levels = get_thinking_levels(None, &clean_model);
    strip_all(body);
    let supported: Option<Vec<&'static str>> = supported_levels;
    apply_format(fmt, body, &cfg, &caps, supported.as_deref());
}

// ── providers/capabilities.js ──────────────────────────────────────────

/// Capability đã resolve (merge DEFAULT + delta) — luôn đầy đủ field.
#[derive(Clone, Debug)]
pub struct Capabilities {
    pub vision: bool,
    pub pdf: bool,
    pub audio_input: bool,
    pub video_input: bool,
    pub image_output: bool,
    pub audio_output: bool,
    pub search: bool,
    pub tools: bool,
    pub reasoning: bool,
    pub thinking_format: Option<&'static str>,
    pub thinking_can_disable: bool,
    pub thinking_range: Option<(i64, i64)>,
    pub thinking_effort_supported: bool,
    pub context_window: i64,
    pub max_output: i64,
}

/// Delta chỉ khai field khác DEFAULT — merge đúng `{...DEFAULT, ...entry}` của JS.
#[derive(Clone, Copy, Default, Debug)]
pub struct CapsDelta {
    pub vision: Option<bool>,
    pub pdf: Option<bool>,
    pub audio_input: Option<bool>,
    pub video_input: Option<bool>,
    pub image_output: Option<bool>,
    pub audio_output: Option<bool>,
    pub search: Option<bool>,
    pub tools: Option<bool>,
    pub reasoning: Option<bool>,
    pub thinking_format: Option<&'static str>,
    pub thinking_can_disable: Option<bool>,
    pub thinking_range: Option<(i64, i64)>,
    pub thinking_effort_supported: Option<bool>,
    pub context_window: Option<i64>,
    pub max_output: Option<i64>,
}

const CAPS_BASE: CapsDelta = CapsDelta {
    vision: None,
    pdf: None,
    audio_input: None,
    video_input: None,
    image_output: None,
    audio_output: None,
    search: None,
    tools: None,
    reasoning: None,
    thinking_format: None,
    thinking_can_disable: None,
    thinking_range: None,
    thinking_effort_supported: None,
    context_window: None,
    max_output: None,
};

macro_rules! caps {
    ($($k:ident : $v:expr),* $(,)?) => {
        CapsDelta { $($k: Some($v),)* ..CAPS_BASE }
    };
}

fn apply_delta(base: &mut Capabilities, d: &CapsDelta) {
    if let Some(v) = d.vision { base.vision = v; }
    if let Some(v) = d.pdf { base.pdf = v; }
    if let Some(v) = d.audio_input { base.audio_input = v; }
    if let Some(v) = d.video_input { base.video_input = v; }
    if let Some(v) = d.image_output { base.image_output = v; }
    if let Some(v) = d.audio_output { base.audio_output = v; }
    if let Some(v) = d.search { base.search = v; }
    if let Some(v) = d.tools { base.tools = v; }
    if let Some(v) = d.reasoning { base.reasoning = v; }
    if let Some(v) = d.thinking_format { base.thinking_format = Some(v); }
    if let Some(v) = d.thinking_can_disable { base.thinking_can_disable = v; }
    if let Some(v) = d.thinking_range { base.thinking_range = Some(v); }
    if let Some(v) = d.thinking_effort_supported { base.thinking_effort_supported = v; }
    if let Some(v) = d.context_window { base.context_window = v; }
    if let Some(v) = d.max_output { base.max_output = v; }
}

fn default_capabilities() -> Capabilities {
    Capabilities {
        vision: false,
        pdf: false,
        audio_input: false,
        video_input: false,
        image_output: false,
        audio_output: false,
        search: false,
        tools: true,
        reasoning: false,
        thinking_format: None,
        thinking_can_disable: true,
        thinking_range: None,
        thinking_effort_supported: false,
        context_window: 200000,
        max_output: 64000,
    }
}

/// MODEL_CAPABILITIES — override theo exact id (port nguyên bảng).
const MODEL_CAPABILITIES: &[(&str, CapsDelta)] = &[
    ("claude-fable-5-1", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", thinking_can_disable: false, context_window: 1000000, max_output: 128000)),
    ("claude-opus-5", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-5-thinking", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-5-agentic", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-5-thinking-agentic", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4.6", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4.7", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4-7", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4.8", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4-6", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4-8", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4.8-thinking", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-opus-4-8-thinking", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-4.6", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-4-6", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-5", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-5-thinking", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-5-agentic", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("claude-sonnet-5-thinking-agentic", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("gpt-image-1", caps!(image_output: true, tools: false)),
    ("glm-5.3-flash", caps!(vision: true, video_input: true, pdf: true, reasoning: true, thinking_format: "zai", context_window: 1000000, max_output: 131072)),
    ("glm-4.6v", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "zai", context_window: 128000, max_output: 32768)),
    ("glm-4.5v", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "zai", context_window: 64000, max_output: 16384)),
    ("deepseek-v4-flash-vision-exp", caps!(vision: true, reasoning: true, thinking_format: "deepseek", context_window: 1000000, max_output: 384000)),
    ("vision-model", caps!(vision: true, reasoning: true, thinking_format: "qwen", context_window: 1000000)),
    ("coder-model", caps!(reasoning: true, thinking_format: "qwen", context_window: 1000000)),
    ("kimi-k3", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 1048576, max_output: 131072)),
    ("k3", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 1048576, max_output: 131072)),
    ("kimi-for-coding", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("kimi-for-coding-highspeed", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("kimi-k2.7-code", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("kimi-k2.7-code-highspeed", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("muse-spark-1.2-contributor-free", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 1048576, max_output: 131072)),
    ("muse-spark-1.3-contributor-free", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 1048576, max_output: 131072)),
];

/// PATTERN_CAPABILITIES — glob(*, không phân biệt hoa-thường, anchor đầu-cuối),
/// thứ tự specific → generic giữ nguyên.
const PATTERN_CAPABILITIES: &[(&str, CapsDelta)] = &[
    // Claude (4.6+ adaptive; cũ/haiku budget)
    ("*claude*opus-5*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive", context_window: 1000000, max_output: 128000)),
    ("*claude*opus-4.6*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive")),
    ("*claude*opus-4.7*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive")),
    ("*claude*opus-4.8*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive")),
    ("*claude*sonnet-4.6*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive")),
    ("*claude*sonnet-4.7*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-adaptive")),
    ("*claude*haiku*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget")),
    ("*claude*opus*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget")),
    ("*claude*sonnet*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget")),
    ("*claude*fable*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget", context_window: 1000000, max_output: 128000)),
    ("*claude*mythos*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget", context_window: 1000000, max_output: 128000)),
    ("*claude-3*", caps!(vision: true)),
    ("*claude*", caps!(vision: true, reasoning: true, search: true, thinking_format: "claude-budget")),
    // Gemini
    ("*gemini*image*", caps!(vision: true, image_output: true, context_window: 1048576)),
    ("*gemini-3.8*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, search: true, thinking_format: "gemini-level", thinking_can_disable: false, context_window: 1048576, max_output: 65536)),
    ("*gemini-3.7*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, search: true, thinking_format: "gemini-level", thinking_can_disable: false, context_window: 1048576, max_output: 65536)),
    ("*gemini-3*pro*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, search: true, thinking_format: "gemini-level", thinking_can_disable: false, context_window: 1048576, max_output: 65535)),
    ("*gemini-3*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, search: true, thinking_format: "gemini-level", thinking_can_disable: false, context_window: 1048576, max_output: 65536)),
    ("*gemini-2.5*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, search: true, thinking_format: "gemini-budget", thinking_range: (0, 24576), context_window: 1048576, max_output: 65536)),
    ("*gemini-2*", caps!(vision: true, audio_input: true, video_input: true, search: true, context_window: 1048576, max_output: 65536)),
    ("*gemini*", caps!(vision: true, search: true, context_window: 1048576)),
    ("*gemma*", caps!(vision: true, context_window: 128000)),
    ("*nanobanana*", caps!(vision: true, image_output: true)),
    // OpenAI
    ("*gpt-6*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 272000, max_output: 128000)),
    ("*gpt-5*image*", caps!(image_output: true)),
    ("*gpt-5*codex*", caps!(reasoning: true, search: true, thinking_format: "openai", context_window: 400000, max_output: 128000)),
    ("*gpt-5*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 400000, max_output: 128000)),
    ("*gpt-4o*", caps!(vision: true, search: true, context_window: 128000, max_output: 16384)),
    ("*gpt-4.1*", caps!(vision: true, context_window: 1000000, max_output: 32768)),
    ("*gpt-4-turbo*", caps!(vision: true, context_window: 128000)),
    ("*gpt-4*", caps!(context_window: 128000)),
    ("*gpt-3.5*", caps!(context_window: 16385, max_output: 4096)),
    ("*gpt-oss*", caps!(reasoning: true, thinking_format: "openai", context_window: 128000)),
    ("*o1-mini*", caps!(reasoning: true, thinking_format: "openai", context_window: 128000)),
    ("*o1*", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 200000, max_output: 100000)),
    ("*o3*", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 200000, max_output: 100000)),
    ("*o4*", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 200000, max_output: 100000)),
    // Grok
    ("*grok*image*", caps!(image_output: true)),
    ("*grok-code*", caps!(reasoning: true, thinking_format: "openai", context_window: 256000)),
    ("*grok-4.6*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 500000, max_output: 500000)),
    ("*grok-4.5*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 500000, max_output: 64000)),
    ("*grok-4*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 256000)),
    ("*grok-3*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 131072)),
    ("*grok*", caps!(vision: true, reasoning: true, search: true, thinking_format: "openai", context_window: 256000)),
    // Qwen
    ("*qwen*vl*", caps!(vision: true, reasoning: true, thinking_format: "qwen", context_window: 262144)),
    ("*qwen*omni*", caps!(vision: true, audio_input: true, video_input: true, reasoning: true, thinking_format: "qwen", context_window: 262144, max_output: 65536)),
    ("*qwen*coder*", caps!(reasoning: true, thinking_format: "qwen", context_window: 1000000)),
    ("*qwen*max*", caps!(reasoning: true, thinking_format: "qwen", context_window: 1000000, max_output: 65536)),
    ("*qwen3.5*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "qwen", context_window: 1000000, max_output: 65536)),
    ("*qwen3.6*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "qwen", context_window: 1000000, max_output: 65536)),
    ("*qwen3.7*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "qwen", context_window: 1000000, max_output: 65536)),
    ("*qwen*plus*", caps!(vision: true, reasoning: true, thinking_format: "qwen", context_window: 1000000, max_output: 65536)),
    ("*qwen*235b*", caps!(reasoning: true, thinking_format: "qwen", context_window: 262144)),
    ("*qwq*", caps!(reasoning: true, thinking_format: "qwen", thinking_can_disable: false, context_window: 131072)),
    ("*qwen*", caps!(reasoning: true, thinking_format: "qwen", context_window: 262144)),
    // Kimi
    ("*kimi*k3*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 1048576, max_output: 131072)),
    ("*kimi*for-coding*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("*kimi*k2.7*code*", caps!(vision: true, video_input: true, reasoning: true, thinking_format: "kimi", thinking_can_disable: false, context_window: 262144, max_output: 65536)),
    ("*kimi*k2*", caps!(vision: true, reasoning: true, thinking_format: "kimi", context_window: 262144, max_output: 262144)),
    ("*kimi*", caps!(reasoning: true, thinking_format: "kimi", context_window: 262144)),
    // GLM / Z.ai (thinking.enabled; tắt qua enable_thinking:false; reasoning_effort từ GLM-5.2)
    ("*glm-5.3*", caps!(reasoning: true, thinking_format: "zai", thinking_effort_supported: true, context_window: 200000, max_output: 128000)),
    ("*glm-5.2*", caps!(reasoning: true, thinking_format: "zai", thinking_effort_supported: true, context_window: 200000, max_output: 128000)),
    ("*glm-5*", caps!(reasoning: true, thinking_format: "zai", context_window: 200000, max_output: 128000)),
    ("*glm-4.7*", caps!(reasoning: true, thinking_format: "zai", context_window: 200000, max_output: 128000)),
    ("*glm-4*", caps!(reasoning: true, thinking_format: "zai", context_window: 200000)),
    ("*glm*", caps!(reasoning: true, thinking_format: "zai", context_window: 200000)),
    // DeepSeek
    ("*deepseek-v4*", caps!(reasoning: true, thinking_format: "deepseek", context_window: 1000000, max_output: 384000)),
    ("*reasoner*", caps!(reasoning: true, thinking_format: "deepseek", thinking_can_disable: false, context_window: 128000)),
    ("*deepseek-r*", caps!(reasoning: true, thinking_format: "deepseek", thinking_can_disable: false, context_window: 128000)),
    ("*deepseek-chat*", caps!(context_window: 128000)),
    ("*deepseek*", caps!(reasoning: true, thinking_format: "deepseek", context_window: 128000)),
    // MiniMax
    ("*minimax*image*", caps!(image_output: true)),
    ("*minimax-m3*", caps!(vision: true, reasoning: true, thinking_format: "minimax", context_window: 1048576, max_output: 512000)),
    ("*minimax-m2.7*", caps!(reasoning: true, thinking_format: "minimax", thinking_can_disable: false, context_window: 204800, max_output: 131072)),
    ("*minimax*", caps!(reasoning: true, thinking_format: "minimax", thinking_can_disable: false, context_window: 200000, max_output: 131072)),
    // Xiaomi MiMo
    ("*mimo*v2.5*", caps!(vision: true, audio_input: true, video_input: true, context_window: 1048576, max_output: 131072)),
    ("*mimo*omni*", caps!(vision: true, audio_input: true, context_window: 262144, max_output: 131072)),
    ("*mimo*", caps!(vision: true, context_window: 262144, max_output: 131072)),
    // Llama
    ("*llama-4*", caps!(vision: true, context_window: 1000000)),
    ("*llama*", caps!(context_window: 128000)),
    // Mistral
    ("*codestral*", caps!(context_window: 256000)),
    ("*mistral-large*", caps!(vision: true, context_window: 256000)),
    ("*mistral*", caps!(context_window: 128000)),
    // Cohere
    ("*command-a-vision*", caps!(vision: true, context_window: 128000)),
    ("*command*", caps!(context_window: 128000)),
    // Perplexity
    ("*sonar*", caps!(search: true, context_window: 128000)),
    ("*pplx*", caps!(search: true, context_window: 128000)),
    ("*perplexity*", caps!(search: true, context_window: 128000)),
    // Poolside Laguna
    ("*laguna-s-2.1*free*", caps!(reasoning: true, thinking_format: "openai", context_window: 200000, max_output: 32000)),
    ("*laguna-s-2.1*", caps!(reasoning: true, thinking_format: "openai", context_window: 1000000, max_output: 32000)),
    ("*laguna*", caps!(reasoning: true, thinking_format: "openai", context_window: 200000, max_output: 32000)),
    // OpenCode Free Muse Spark
    ("*muse*spark*", caps!(vision: true, reasoning: true, thinking_format: "openai", context_window: 1048576, max_output: 131072)),
    // Khác
    ("*hunyuan*", caps!(reasoning: true, thinking_format: "hunyuan", context_window: 262144, max_output: 262144)),
    ("hy3*", caps!(reasoning: true, thinking_format: "hunyuan", context_window: 262144, max_output: 262144)),
    ("*step-*", caps!(reasoning: true, thinking_format: "step", context_window: 128000)),
    ("*nemotron*", caps!(reasoning: true, context_window: 128000)),
    ("*ling-*", caps!(reasoning: true, context_window: 128000)),
];

/// matchPattern của pricing.js: glob * → .*, escape phần còn lại, anchor
/// ^...$, không phân biệt hoa-thường.
pub(crate) fn match_pattern(pattern: &str, model: &str) -> bool {
    let mut re_str = String::from("^");
    for (i, seg) in pattern.split('*').enumerate() {
        if i > 0 {
            re_str.push_str(".*");
        }
        re_str.push_str(&regex::escape(seg));
    }
    re_str.push('$');
    Regex::new(&format!("(?i){re_str}"))
        .map(|re| re.is_match(model))
        .unwrap_or(false)
}

/// Compile trước bảng pattern (getCapabilitiesForModel chạy mỗi request).
fn compiled_patterns() -> &'static Vec<(Regex, CapsDelta)> {
    static TABLE: OnceLock<Vec<(Regex, CapsDelta)>> = OnceLock::new();
    TABLE.get_or_init(|| {
        PATTERN_CAPABILITIES
            .iter()
            .map(|(pattern, caps)| {
                let mut re_str = String::from("^");
                for (i, seg) in pattern.split('*').enumerate() {
                    if i > 0 {
                        re_str.push_str(".*");
                    }
                    re_str.push_str(&regex::escape(seg));
                }
                re_str.push('$');
                (Regex::new(&format!("(?i){re_str}")).unwrap(), *caps)
            })
            .collect()
    })
}

// ── providers/visionPatterns.js ────────────────────────────────────────

fn not_vision_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("(?i)(^|[-_/:.])(image|img)([-_/:.]|$)|stable-image|gen[0-9]_image|nanobanana|imagine|t2v|i2v|flux|dall|sdxl|diffusion|embed|rerank|guard|moderation|tts|stt|whisper|voice|speech|audio").unwrap()
    })
}

fn vision_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("(?i)(^|[-_/:.])(vision|vl|vlm|multimodal|omni|visual)([-_/:.]|$)|[0-9]\\.[0-9]+v([-_/:.]|$)|(^|[-_/:.])glm-[0-9]+v([-_/:.]|$)|(^|[-_/:.])(llava|pixtral|internvl|cogvlm|minicpm-v|moondream|idefics|fuyu)").unwrap()
    })
}

/// looksLikeVisionModel — heuristic theo tên, chỉ bật vision ON.
fn looks_like_vision_model(model_id: &str) -> bool {
    if model_id.is_empty() {
        return false;
    }
    let id = model_id.to_lowercase();
    if not_vision_re().is_match(&id) {
        return false;
    }
    vision_name_re().is_match(&id)
}

/// getCapabilitiesForModel — chuỗi fallback 4 bước, merge lên DEFAULT.
/// shortcut: bước 1 (PROVIDER_CAPABILITIES) bỏ — bảng của 9Router không có
/// key glm/ollama nên lookup luôn trượt; catalog đồng bộ models.dev cũng không
/// cài trong bản rút gọn (setCatalogSource không được gọi).
pub fn get_capabilities_for_model(provider: Option<&str>, model: &str) -> Capabilities {
    let _ = provider;
    if model.is_empty() {
        return default_capabilities();
    }
    // Bỏ vendor prefix: "anthropic/claude-opus-4.7" → "claude-opus-4.7".
    let base_model = if model.contains('/') {
        model.rsplit('/').next().unwrap_or(model)
    } else {
        model
    };

    // Bước 2: exact id (baseModel trước, model sau — đúng thứ tự JS).
    for candidate in [base_model, model] {
        if let Some((_, d)) = MODEL_CAPABILITIES.iter().find(|(id, _)| *id == candidate) {
            let mut c = default_capabilities();
            apply_delta(&mut c, d);
            return c;
        }
    }

    // Bước 3: pattern (match đầu tiên thắng), refine bằng heuristic tên.
    for (re, d) in compiled_patterns() {
        if re.is_match(base_model) || re.is_match(model) {
            let mut c = default_capabilities();
            apply_delta(&mut c, d);
            if !c.vision && looks_like_vision_model(model) {
                c.vision = true;
            }
            return c;
        }
    }

    // Bước 4: floor + heuristic tên.
    let mut c = default_capabilities();
    if looks_like_vision_model(model) {
        c.vision = true;
    }
    c
}

// ── providers/thinkingLevels.js ────────────────────────────────────────

const L_BASE: &[&str] = &["none", "low", "medium", "high"];
const L_ON_OFF: &[&str] = &["none", "thinking"];
const L_OPENAI: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh"];
const L_LEVEL_MAX: &[&str] = &["none", "low", "medium", "high", "max"];
const L_BUDGET_X: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];
const L_GEMINI: &[&str] = &["minimal", "low", "medium", "high"];
const L_HI_MAX: &[&str] = &["none", "high", "max"];

const CODEX_GPT_5_6_LEVELS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const PATTERN_THINKING: &[(&str, &str, &[&str])] = &[
    // (provider, pattern, levels) — provider None = khớp mọi provider.
    ("codex", "*gpt-6*", CODEX_GPT_5_6_LEVELS),
    ("codex", "*gpt-5.6-sol*", &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]),
    ("codex", "*gpt-5.6-terra*", &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]),
    ("codex", "*gpt-5.6-luna*", CODEX_GPT_5_6_LEVELS),
    ("", "*codex*", &["low", "medium", "high", "xhigh"]),
    ("codebuddy-cn", "glm-5.3*", &["low", "high", "max"]),
    ("codebuddy-cn", "glm-5.2", &["high", "xhigh"]),
    ("codebuddy-cn", "deepseek-v4*", &["low", "high", "xhigh"]),
    ("codebuddy-cn", "hy3*", &["low", "high"]),
    ("codebuddy-cn", "hy4*", &["high"]),
];

fn format_level_set(thinking_format: Option<&str>) -> &'static [&'static str] {
    match thinking_format {
        Some("openai") => L_OPENAI,
        Some("claude-adaptive") => L_LEVEL_MAX,
        Some("claude-budget") => L_BUDGET_X,
        Some("gemini-level") => L_GEMINI,
        Some("gemini-budget") => L_BASE,
        Some("zai") => L_ON_OFF,
        Some("qwen") => L_BASE,
        Some("kimi") => L_LEVEL_MAX,
        Some("deepseek") => L_HI_MAX,
        Some("minimax") => L_ON_OFF,
        Some("hunyuan") => L_BASE,
        Some("step") => L_BASE,
        _ => L_BASE,
    }
}

/// getThinkingLevels — level hợp lệ cho model; None khi không reasoning.
/// shortcut: nhánh kiro (resolveKiroEffortPath) cắt — không còn provider kiro.
pub fn get_thinking_levels(provider: Option<&str>, model: &str) -> Option<Vec<&'static str>> {
    let caps = get_capabilities_for_model(provider, model);
    if !caps.reasoning {
        return None;
    }
    let mut levels: Vec<&'static str> = PATTERN_THINKING
        .iter()
        .find(|(p, pattern, _)| {
            (p.is_empty() || Some(*p) == provider) && match_pattern(pattern, model)
        })
        .map(|(_, _, levels)| *levels)
        .unwrap_or_else(|| format_level_set(caps.thinking_format))
        .to_vec();
    if !caps.thinking_can_disable {
        levels.retain(|l| *l != "none");
    }
    Some(levels)
}

// ── toolCall.js ────────────────────────────────────────────────────────

fn tool_id_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9_-]+$").unwrap())
}

fn invalid_id_chars_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[^a-zA-Z0-9_-]").unwrap())
}

/// fallbackToolCallId — id dự phòng khi upstream không gửi (index tuỳ chọn).
pub(crate) fn fallback_tool_call_id(index: Option<i64>) -> String {
    match index {
        Some(i) => format!("call_{}_{}", i, now_ms()),
        None => format!("call_{}", now_ms()),
    }
}

/// generateToolCallId — id xác định từ vị trí + tên tool (thân thiện cache).
pub(crate) fn generate_tool_call_id(msg_index: i64, tc_index: i64, tool_name: Option<&str>) -> String {
    let name = match tool_name {
        Some(n) if !n.is_empty() => format!("_{}", invalid_id_chars_re().replace_all(n, "")),
        _ => String::new(),
    };
    format!("call_msg{}_tc{}{}", msg_index, tc_index, name)
}

/// sanitizeToolId — chỉ giữ [a-zA-Z0-9_-]; rỗng sau sanitize → None.
fn sanitize_tool_id(id: &Value) -> Option<String> {
    let Value::String(s) = id else { return None };
    let sanitized = invalid_id_chars_re().replace_all(s, "").to_string();
    if sanitized.is_empty() {
        None
    } else {
        Some(sanitized)
    }
}

/// Kiểm tra id khớp TOOL_ID_PATTERN như JS `.test()` (coerce ra chuỗi) và
/// truthiness JS (`!tc.id` → regenerate với id falsy).
fn id_pattern_ok(id: Option<&Value>) -> bool {
    match id {
        Some(v) if js_truthy(v) => {
            let as_text = match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            tool_id_pattern().is_match(&as_text)
        }
        _ => false,
    }
}

/// ensureToolCallIds — đảm bảo tool_calls có id hợp lệ + arguments là chuỗi JSON.
pub fn ensure_tool_call_ids(body: &mut Value) {
    let Some(messages) = body.get_mut("messages").and_then(Value::as_array_mut) else { return };
    for (i, msg) in messages.iter_mut().enumerate() {
        let Some(map) = msg.as_object_mut() else { continue };
        let role_is_assistant = map.get("role").and_then(Value::as_str) == Some(schema::ROLE_ASSISTANT);
        if role_is_assistant {
            if let Some(tcs) = map.get_mut("tool_calls").and_then(Value::as_array_mut) {
                for (j, tc) in tcs.iter_mut().enumerate() {
                    let Some(tc_map) = tc.as_object_mut() else { continue };
                    if !id_pattern_ok(tc_map.get("id")) {
                        let sanitized = tc_map.get("id").and_then(sanitize_tool_id);
                        let fname = tc_map.get("function").and_then(|f| f.get("name")).and_then(Value::as_str);
                        let id = sanitized.unwrap_or_else(|| generate_tool_call_id(i as i64, j as i64, fname));
                        tc_map.insert("id".into(), json!(id));
                    }
                    let type_missing = tc_map.get("type").map_or(true, |v| !js_truthy(v));
                    if type_missing {
                        tc_map.insert("type".into(), json!("function"));
                    }
                    let args_needs_stringify = tc_map
                        .get("function")
                        .and_then(|f| f.get("arguments"))
                        .map_or(false, |a| js_truthy(a) && !a.is_string());
                    if args_needs_stringify {
                        if let Some(f) = tc_map.get_mut("function").and_then(Value::as_object_mut) {
                            let s = f.get("arguments").unwrap().to_string();
                            f.insert("arguments".into(), Value::String(s));
                        }
                    }
                }
            }
        }

        // role "tool": validate tool_call_id.
        let role_is_tool = map.get("role").and_then(Value::as_str) == Some(schema::ROLE_TOOL);
        if role_is_tool && !id_pattern_ok(map.get("tool_call_id")) {
            let sanitized = map.get("tool_call_id").and_then(sanitize_tool_id);
            let id = sanitized.unwrap_or_else(|| generate_tool_call_id(i as i64, 0, None));
            map.insert("tool_call_id".into(), json!(id));
        }

        // tool_use / tool_result trong content (Claude format).
        if let Some(blocks) = map.get_mut("content").and_then(Value::as_array_mut) {
            for (k, block) in blocks.iter_mut().enumerate() {
                let Some(bmap) = block.as_object_mut() else { continue };
                let btype = bmap.get("type").and_then(Value::as_str).map(|t| t.to_string());
                if btype.as_deref() == Some(schema::CLAUDE_TOOL_USE) && !id_pattern_ok(bmap.get("id")) {
                    let sanitized = bmap.get("id").and_then(sanitize_tool_id);
                    let name = bmap.get("name").and_then(Value::as_str);
                    let id = sanitized.unwrap_or_else(|| generate_tool_call_id(i as i64, k as i64, name));
                    bmap.insert("id".into(), json!(id));
                }
                if btype.as_deref() == Some(schema::CLAUDE_TOOL_RESULT) && !id_pattern_ok(bmap.get("tool_use_id")) {
                    let sanitized = bmap.get("tool_use_id").and_then(sanitize_tool_id);
                    let id = sanitized.unwrap_or_else(|| generate_tool_call_id(i as i64, k as i64, None));
                    bmap.insert("tool_use_id".into(), json!(id));
                }
            }
        }
    }
}

/// getToolCallIds — id từ tool_calls (OpenAI) + tool_use trong content (Claude).
fn get_tool_call_ids(msg: &Value) -> Vec<Value> {
    if msg.get("role").and_then(Value::as_str) != Some(schema::ROLE_ASSISTANT) {
        return Vec::new();
    }
    let mut ids = Vec::new();
    if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
        for tc in tcs {
            if let Some(id) = tc.get("id").filter(|v| js_truthy(v)) {
                ids.push(id.clone());
            }
        }
    }
    if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
        for block in blocks {
            if block.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_USE) {
                if let Some(id) = block.get("id").filter(|v| js_truthy(v)) {
                    ids.push(id.clone());
                }
            }
        }
    }
    ids
}

/// hasToolResults — msg kế tiếp có tool_result cho các id không?
fn has_tool_results(msg: Option<&Value>, tool_call_ids: &[Value]) -> bool {
    let Some(msg) = msg else { return false };
    if tool_call_ids.is_empty() {
        return false;
    }
    if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_TOOL) {
        if let Some(id) = msg.get("tool_call_id").filter(|v| js_truthy(v)) {
            return tool_call_ids.contains(id);
        }
    }
    if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_USER) {
        if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_RESULT)
                    && block
                        .get("tool_use_id")
                        .map(|id| tool_call_ids.contains(id))
                        .unwrap_or(false)
                {
                    return true;
                }
            }
        }
    }
    false
}

/// fixMissingToolResponses — chèn tool_result rỗng khi message kế thiếu
/// (giữ nguyên đặc thù JS: assistant tool_calls ở CUỐI hội thoại thì không chèn).
pub fn fix_missing_tool_responses(body: &mut Value) {
    let Some(messages) = body.get_mut("messages").and_then(Value::as_array_mut) else { return };
    let original = std::mem::take(messages);
    let mut new_messages: Vec<Value> = Vec::with_capacity(original.len());
    for (i, msg) in original.iter().enumerate() {
        new_messages.push(msg.clone());
        let tool_call_ids = get_tool_call_ids(msg);
        if tool_call_ids.is_empty() {
            continue;
        }
        let next_msg = original.get(i + 1);
        if next_msg.is_some() && !has_tool_results(next_msg, &tool_call_ids) {
            for id in &tool_call_ids {
                new_messages.push(json!({ "role": schema::ROLE_TOOL, "tool_call_id": id, "content": "" }));
            }
        }
    }
    *messages = new_messages;
}

/// defaultClaudeToolType — gán `type: "custom"` cho tool Claude thiếu type.
/// Tool đã có type truthy (computer_use, bash, web_search_20250305…) giữ nguyên.
pub fn default_claude_tool_type(tools: &mut Vec<Value>) {
    for tool in tools.iter_mut() {
        let has_type = tool.get("type").map(js_truthy).unwrap_or(false);
        if !has_type {
            if let Some(map) = tool.as_object_mut() {
                map.insert("type".into(), json!("custom"));
            } else {
                *tool = json!({ "type": "custom" });
            }
        }
    }
}

// ── paramSupport.js ────────────────────────────────────────────────────

struct StripRule {
    provider: Option<&'static str>,
    /// regex search KHÔNG anchor (JS /…/.test là substring).
    required: Option<&'static str>,
    /// điều kiện loại (JS: m => positive && !negative).
    excluded: Option<&'static str>,
    drop: &'static [&'static str],
    flatten_content: bool,
    clamp_to_model_max_output: bool,
    max_output_cap: Option<i64>,
}

const STRIP_RULES: &[StripRule] = &[
    // Mọi model Claude: temperature bị upstream chê (Anthropic 400). #1748
    StripRule { provider: None, required: Some("claude"), excluded: None, drop: &["temperature"], flatten_content: false, clamp_to_model_max_output: false, max_output_cap: None },
    // GitHub Copilot gpt-5.4: temperature không hỗ trợ.
    StripRule { provider: Some("github"), required: Some(r"gpt-5\.4"), excluded: None, drop: &["temperature"], flatten_content: false, clamp_to_model_max_output: false, max_output_cap: None },
    // GitHub Copilot Claude (trừ opus/sonnet 4.6): thinking + reasoning_effort bị chê. #713
    StripRule { provider: Some("github"), required: Some("claude"), excluded: Some(r"claude.*(opus|sonnet).*4\.6"), drop: &["thinking", "reasoning_effort"], flatten_content: false, clamp_to_model_max_output: false, max_output_cap: None },
    // Cloudflare Workers AI: content phải là string thuần. #1926
    StripRule { provider: Some("cloudflare-ai"), required: None, excluded: None, drop: &[], flatten_content: true, clamp_to_model_max_output: false, max_output_cap: None },
    StripRule { provider: Some("volcengine-ark"), required: Some("glm-5"), excluded: None, drop: &[], flatten_content: false, clamp_to_model_max_output: true, max_output_cap: None },
    // VolcEngine Ark chặn max_tokens <= 32768 với họ Kimi. Pin cap tường minh.
    StripRule { provider: Some("volcengine-ark"), required: Some("kimi"), excluded: None, drop: &[], flatten_content: false, clamp_to_model_max_output: true, max_output_cap: Some(32768) },
];

fn strip_rule_regexes() -> &'static Vec<(Regex, Option<Regex>)> {
    static RES: OnceLock<Vec<(Regex, Option<Regex>)>> = OnceLock::new();
    RES.get_or_init(|| {
        STRIP_RULES
            .iter()
            .map(|rule| {
                (
                    Regex::new(&format!("(?i){}", rule.required.unwrap_or(""))).unwrap(),
                    rule.excluded.map(|e| Regex::new(&format!("(?i){e}")).unwrap()),
                )
            })
            .collect()
    })
}

fn clamp_number(body: &mut Value, key: &str, ceiling: i64) {
    if let Some(v) = body.get_mut(key).and_then(|v| v.as_i64()) {
        if v > ceiling {
            body[key] = json!(ceiling);
        }
    }
}

/// stripUnsupportedParams — xoá param mà provider/model chê upstream.
/// provider: id provider thực ("glm"/"ollama"); rule có provider khác sẽ bị skip.
pub fn strip_unsupported_params(provider: &str, model: &str, body: &mut Value) {
    if model.is_empty() || !body.is_object() {
        return;
    }
    for (idx, rule) in STRIP_RULES.iter().enumerate() {
        if rule.provider.map_or(false, |p| p != provider) {
            continue;
        }
        let (required_re, excluded_re) = &strip_rule_regexes()[idx];
        if let Some(_) = rule.required {
            if !required_re.is_match(model) {
                continue;
            }
            if let Some(neg) = excluded_re {
                if neg.is_match(model) {
                    continue;
                }
            }
        }
        for key in rule.drop {
            if let Some(map) = body.as_object_mut() {
                map.remove(*key);
            }
        }
        // CF Workers AI: ép content về string thuần. #1926
        if rule.flatten_content {
            if let Some(messages) = body.get_mut("messages").and_then(Value::as_array_mut) {
                for msg in messages.iter_mut() {
                    if let Some(blocks) = msg.get_mut("content").and_then(|v| v.as_array_mut()) {
                        let joined = blocks
                            .iter()
                            .map(|b| match b.get("type").and_then(Value::as_str) {
                                Some("text") => b.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
                                _ => String::new(),
                            })
                            .collect::<Vec<_>>()
                            .join("");
                        if let Some(mmap) = msg.as_object_mut() {
                            mmap.insert("content".into(), Value::String(joined));
                        }
                    }
                }
            }
        }
        if rule.clamp_to_model_max_output || rule.max_output_cap.map_or(false, |c| c > 0) {
            let model_ceiling = get_capabilities_for_model(Some(provider), model).max_output;
            let mut candidates: Vec<i64> = Vec::new();
            if rule.clamp_to_model_max_output && model_ceiling > 0 {
                candidates.push(model_ceiling);
            }
            if let Some(cap) = rule.max_output_cap.filter(|c| *c > 0) {
                candidates.push(cap);
            }
            if let Some(ceiling) = candidates.iter().min() {
                clamp_number(body, "max_tokens", *ceiling);
                clamp_number(body, "max_completion_tokens", *ceiling);
                clamp_number(body, "max_output_tokens", *ceiling);
            }
        }
    }
}
