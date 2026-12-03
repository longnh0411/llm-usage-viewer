//! Engine dịch format request/response — port của `lib/router/translator`.
//!
//! Registry của index.js trong bản rút gọn chỉ còn đúng 6 cặp (xem các
//! import cuối file index.js):
//!   request : claude→openai, openai→claude, openai→ollama
//!   response: claude→openai, openai→claude, ollama→openai
//! Route gián tiếp qua OpenAI vẫn giữ (claude→ollama đi 2 bước, ollama→claude
//! bên response đi 2 bước) — khớp hành vi pivot của translateRequest/
//! translateResponse.

pub mod concerns;
pub mod formats;
pub mod non_streaming;
pub mod request;
pub mod response;

use std::collections::BTreeMap;

use serde_json::Value;

use concerns::{apply_thinking, capture_thinking, ensure_tool_call_ids, fix_missing_tool_responses, ThinkingCfg};
use formats::{filter_to_openai_format, prepare_claude_request};
use request::{claude_to_openai_request, openai_to_claude_request, openai_to_ollama_request};
use response::{claude_to_openai_response, ollama_to_openai_response, openai_to_claude_response};

// ── Format identifiers (translator/formats.js) ─────────────────────────
// FORMATS của JS bị cắt còn đúng các định danh bản rút gọn dùng; enum
// SourceFormat/UpstreamFormat thay chuỗi FORMATS.*.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SourceFormat {
    Openai,
    Claude,
}

impl SourceFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceFormat::Openai => "openai",
            SourceFormat::Claude => "claude",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum UpstreamFormat {
    Openai,
    Claude,
    Ollama,
}

impl UpstreamFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            UpstreamFormat::Openai => "openai",
            UpstreamFormat::Claude => "claude",
            UpstreamFormat::Ollama => "ollama",
        }
    }
}

// ── Schema constants (translator/schema/*) — thuần dữ liệu ─────────────
pub mod schema {
    pub const ROLE_USER: &str = "user";
    pub const ROLE_ASSISTANT: &str = "assistant";
    pub const ROLE_TOOL: &str = "tool";
    pub const ROLE_SYSTEM: &str = "system";
    pub const ROLE_DEVELOPER: &str = "developer";

    // OPENAI_BLOCK
    pub const OPENAI_TEXT: &str = "text";
    pub const OPENAI_IMAGE_URL: &str = "image_url";
    pub const OPENAI_IMAGE: &str = "image";
    pub const OPENAI_INPUT_AUDIO: &str = "input_audio";
    pub const OPENAI_AUDIO_URL: &str = "audio_url";
    pub const OPENAI_FILE: &str = "file";
    pub const OPENAI_FUNCTION: &str = "function";

    // CLAUDE_BLOCK ("text"/"image" trùng tên OpenAI nhưng giữ hằng riêng cho dễ đọc)
    pub const CLAUDE_TEXT: &str = "text";
    pub const CLAUDE_IMAGE: &str = "image";
    pub const CLAUDE_DOCUMENT: &str = "document";
    pub const CLAUDE_TOOL_USE: &str = "tool_use";
    pub const CLAUDE_TOOL_RESULT: &str = "tool_result";
    pub const CLAUDE_THINKING: &str = "thinking";
    pub const CLAUDE_REDACTED_THINKING: &str = "redacted_thinking";
    pub const CLAUDE_SERVER_TOOL_USE: &str = "server_tool_use";
    pub const CLAUDE_WEB_SEARCH_TOOL_RESULT: &str = "web_search_tool_result";

    // OPENAI_FINISH / CLAUDE_STOP
    pub const FINISH_STOP: &str = "stop";
    pub const FINISH_LENGTH: &str = "length";
    pub const FINISH_TOOL_CALLS: &str = "tool_calls";
    pub const FINISH_CONTENT_FILTER: &str = "content_filter";
    pub const STOP_END_TURN: &str = "end_turn";
    pub const STOP_MAX_TOKENS: &str = "max_tokens";
    pub const STOP_TOOL_USE: &str = "tool_use";
    pub const STOP_SEQUENCE: &str = "stop_sequence";

    // schema/defaults.js
    pub const MODEL_FALLBACK: &str = "unknown";

    /// VALID_OPENAI_CONTENT_TYPES (schema/blocks.js) — dùng bởi filterToOpenAIFormat.
    pub const VALID_OPENAI_CONTENT_TYPES: [&str; 6] = [
        OPENAI_TEXT,
        OPENAI_IMAGE_URL,
        OPENAI_IMAGE,
        OPENAI_INPUT_AUDIO,
        OPENAI_AUDIO_URL,
        OPENAI_FILE,
    ];
}

/// Tiện ích mô phỏng hành vi JS khi dựng JSON: `undefined` thì BỎ khoá,
/// `null` giữ nguyên null. Giá trị Option<Value>None = bỏ khoá.
pub(crate) fn set_opt(obj: &mut Value, key: &str, v: Option<Value>) {
    if let Some(v) = v {
        if let Some(map) = obj.as_object_mut() {
            map.insert(key.to_string(), v);
        }
    }
}

/// Timestamp ms (thay Date.now()).
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Timestamp giây (thay Math.floor(Date.now() / 1000)).
pub(crate) fn now_secs() -> i64 {
    now_ms() / 1000
}

/// `chunk.index` — thiếu → None (khớp `undefined` của JS, so sánh Option vs Option).
pub(crate) fn opt_i64(v: Option<&Value>) -> Option<i64> {
    v.and_then(Value::as_i64)
}

// ── XlateState (initState của index.js) ────────────────────────────────
/// State stream do pump thread sở hữu, &mut truyền vào từng chunk.
/// Các field JS "tạo lười" (toolCallIndex, nextBlockIndex, ollama…) được
/// khai báo tường minh với giá trị khởi tạo trung tính — mỗi stream chỉ chạy
/// 1 hướng dịch nên không xung đột field.
#[derive(Debug, Clone)]
pub struct OllamaStreamState {
    pub id: String,
    pub created: i64,
    /// JS: `chunk.model || state.model` → string | null (null giữ nguyên trong JSON).
    pub model: Value,
}

#[derive(Debug, Clone)]
pub struct ClaudeToolInfo {
    pub id: String,
    pub name: String,
    pub block_index: i64,
}

#[derive(Debug, Clone)]
pub struct XlateState {
    pub message_id: Option<String>,
    pub model: Option<String>,
    pub text_block_started: bool,
    pub thinking_block_started: bool,
    pub in_thinking_block: bool,
    pub current_block_index: Option<i64>,
    /// claude→openai: block index → object tool_call OpenAI (mutate arguments dần).
    /// BTreeMap giữ ổn định thứ tự duyệt (JS Map = thứ tự chèn).
    pub tool_calls: BTreeMap<Option<i64>, Value>,
    /// openai→claude: tc index → {id, name, blockIndex} của state.toolCalls.
    pub claude_tool_calls: BTreeMap<i64, ClaudeToolInfo>,
    /// openai→claude: buffer arguments để sanitize lúc finish.
    pub tool_arg_buffers: BTreeMap<i64, String>,
    pub finish_reason: Option<String>,
    pub finish_reason_sent: bool,
    pub usage: Option<Value>,
    pub content_block_index: i64,
    // Field JS tạo lười:
    pub tool_call_index: i64,
    pub server_tool_block_index: Option<i64>,
    pub message_start_sent: bool,
    pub next_block_index: i64,
    pub thinking_block_index: i64,
    pub text_block_index: i64,
    pub text_block_closed: bool,
    pub ollama: Option<OllamaStreamState>,
    pub accumulated_content: String,
    pub accumulated_thinking: String,
    pub had_tool_calls: bool,
}

/// initState(sourceFormat) — bản rút gọn không có nhánh OPENAI_RESPONSES.
pub fn init_state(_source: SourceFormat) -> XlateState {
    XlateState {
        message_id: None,
        model: None,
        text_block_started: false,
        thinking_block_started: false,
        in_thinking_block: false,
        current_block_index: None,
        tool_calls: BTreeMap::new(),
        claude_tool_calls: BTreeMap::new(),
        tool_arg_buffers: BTreeMap::new(),
        finish_reason: None,
        finish_reason_sent: false,
        usage: None,
        content_block_index: -1,
        tool_call_index: 0,
        server_tool_block_index: None,
        message_start_sent: false,
        next_block_index: 0,
        thinking_block_index: 0,
        text_block_index: 0,
        text_block_closed: false,
        ollama: None,
        accumulated_content: String::new(),
        accumulated_thinking: String::new(),
        had_tool_calls: false,
    }
}

// ── translateRequest (index.js) ────────────────────────────────────────

/// normalizeThinkingConfig (services/provider.js): thinking là request-level
/// của OpenAI — xoá `thinking` nếu message cuối không phải user.
/// (isLastMessageFromUser: messages || contents, rỗng → true.)
fn normalize_thinking_config(body: &mut Value) {
    let last_is_user = body
        .get("messages")
        .or_else(|| body.get("contents"))
        .and_then(Value::as_array)
        .and_then(|m| m.last())
        .and_then(|m| m.get("role"))
        .and_then(Value::as_str)
        .map_or(true, |r| r == "user");
    if !last_is_user {
        if let Some(map) = body.as_object_mut() {
            map.remove("thinking");
        }
    }
}

/// Dịch request: source → (openai) → target. Trả Err khi JS trả null —
/// với các cặp đã port, JS luôn trả object nên thực tế không bao giờ Err.
pub fn translate_request(
    source: SourceFormat,
    target: UpstreamFormat,
    model: &str,
    body: &Value,
    stream: bool,
    api_key: &str,
) -> Result<Value, String> {
    let _ = api_key; // shortcut: api_key chỉ cấp cho nhánh cloaking OAuth (provider null → dead), giữ cho khớp signature đóng băng
    let mut result = body.clone();

    // stripContentTypes(result, stripList) bị cắt — chat.ts luôn truyền []
    // (opt-in qua strip[] của PROVIDER_MODELS, app này không dùng).
    normalize_thinking_config(&mut result);
    ensure_tool_call_ids(&mut result);
    // fixMissingToolResponses: targetFormat !== KIRO luôn đúng (bản rút gọn bỏ kiro).
    fix_missing_tool_responses(&mut result);

    // Capture ý định thinking từ body GỐC trước khi dịch format.
    let thinking_intent: Option<ThinkingCfg> = capture_thinking(&result);

    // shortcut: captureSessionId + credentials._clientSessionId bị cắt —
    // connectionId luôn null (chat.ts) và kết quả chỉ cấp cho nhánh cloaking/
    // envelope gemini-cli-antigravity (không port).

    if source.as_str() != target.as_str() {
        match (source, target) {
            // Direct route — cặp đã đăng ký.
            (SourceFormat::Claude, UpstreamFormat::Openai) => {
                result = claude_to_openai_request(model, &result, stream);
            }
            (SourceFormat::Openai, UpstreamFormat::Claude) => {
                result = openai_to_claude_request(model, &result, stream);
            }
            (SourceFormat::Openai, UpstreamFormat::Ollama) => {
                result = openai_to_ollama_request(model, &result, stream);
            }
            // Pivot qua OpenAI (không có claude:ollama trực tiếp).
            (SourceFormat::Claude, UpstreamFormat::Ollama) => {
                result = claude_to_openai_request(model, &result, stream);
                result = openai_to_ollama_request(model, &result, stream);
            }
            // (openai|claude → cùng format) đã lọc ở trên.
            _ => {}
        }
    }

    // provider luôn null từ chat.ts → bỏ: quirk cloakToolsOnOAuth/dropOutputConfig
    // và nhánh thinking theo PROVIDERS[provider].
    apply_thinking(target, model, &mut result, thinking_intent);

    // preserveCacheControl = !!PROVIDERS[provider]?.quirks… → false khi provider null.
    if target == UpstreamFormat::Openai {
        result = filter_to_openai_format(result);
    }
    if target == UpstreamFormat::Claude {
        result = prepare_claude_request(result);
    }
    // shortcut: khối cloak Claude (sk-ant-oat + PROVIDERS.quirks.cloakToolsOnOAuth)
    // bị cắt — provider luôn null nên điều kiện không bao giờ đúng; đồng thời
    // _toolNameMap sinh ra ở đó không có consumer nào trong bản rút gọn.

    Ok(result)
}

// ── translateResponse (index.js) ───────────────────────────────────────

/// Dịch chunk: upstream → (openai) → client. Trả vec chunk sinh ra
/// (JS trả null | object | mảng — vec rỗng nghĩa là bỏ chunk).
pub fn translate_response(
    source: UpstreamFormat,
    target: SourceFormat,
    chunk: &Value,
    state: &mut XlateState,
) -> Vec<Value> {
    // Cùng format: JS trả [decloakStreamChunk(chunk, state?.toolNameMap)] —
    // shortcut: state.toolNameMap chỉ tồn tại ở 9Router (stream.js gắn từ
    // request._toolNameMap cloaking); chat.ts không bao giờ set → decloak là no-op.
    let same_format = matches!(
        (source, target),
        (UpstreamFormat::Openai, SourceFormat::Openai) | (UpstreamFormat::Claude, SourceFormat::Claude)
    );
    if same_format {
        return vec![chunk.clone()];
    }

    // Direct route cho cặp đã đăng ký, pivot ollama→claude qua OpenAI.
    // shortcut: results._openaiIntermediate (attach để log) không thể tồn tại
    // trên Vec — consumer duy nhất là log của 9Router, bản rút gọn không dùng.
    match (source, target) {
        (UpstreamFormat::Claude, SourceFormat::Openai) => claude_to_openai_response(chunk, state),
        (UpstreamFormat::Openai, SourceFormat::Claude) => openai_to_claude_response(chunk, state),
        (UpstreamFormat::Ollama, SourceFormat::Openai) => {
            ollama_to_openai_response(chunk, state).into_iter().collect()
        }
        (UpstreamFormat::Ollama, SourceFormat::Claude) => {
            let mut out = Vec::new();
            if let Some(openai_chunk) = ollama_to_openai_response(chunk, state) {
                out.extend(openai_to_claude_response(&openai_chunk, state));
            }
            out
        }
        // Không xảy ra: (Openai, Openai)/(Claude, Claude) đã trả ở same-format.
        _ => Vec::new(),
    }
}
