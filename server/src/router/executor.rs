// Executor upstream — port từ lib/router/executors/{base,default}.js cho 2 provider
// khả dụng: glm (Z.ai, 2 endpoint chọn theo runtimeTransport) và ollama (Ollama Cloud).
// Các nhánh chết của DefaultExecutor đã bị cắt (xem dòng `shortcut:`).

use std::sync::OnceLock;
use std::time::Duration;

// Import giữ nguyên theo frozen signature — SourceFormat chỉ dùng bởi chat.rs/translator.
#[allow(unused_imports)]
use crate::router::translator::{SourceFormat, UpstreamFormat};

// === Types (frozen signature với chat.rs) ===

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderId {
    Ollama,
    Glm,
}

impl ProviderId {
    /// Chuỗi provider đúng như registry JS — đầu vào cho strip/inject rule.
    pub fn as_str(self) -> &'static str {
        match self {
            ProviderId::Ollama => "ollama",
            ProviderId::Glm => "glm",
        }
    }
}

#[derive(Clone, Debug)]
pub struct UpstreamTarget {
    pub provider: ProviderId,
    /// Model id phía client (registry id) — dùng cho các rule strip/inject khớp theo tên.
    pub model_id: String,
    pub upstream_model_id: String,
    pub upstream_format: UpstreamFormat,
    /// Endpoint cho executor: base url + suffix + fixed headers + mô tả auth.
    pub endpoint: EndpointSpec,
}

#[derive(Clone, Debug)]
pub struct EndpointSpec {
    pub base_url: String,
    /// Vòng lặp URL-fallback bị cắt: glm/ollama mỗi provider chỉ có 1 URL.
    pub url_suffix: String,
    /// Ví dụ: anthropic-version + Anthropic-Beta cho endpoint claude của GLM.
    pub fixed_headers: Vec<(String, String)>,
    pub auth: AuthSpec,
}

/// Mô phỏng descriptor auth trong JS ({header, scheme}): nhánh combined luôn set
/// header, kể cả khi key rỗng (legacy "Bearer undefined").
#[derive(Clone, Debug)]
pub struct AuthSpec {
    /// "Authorization" (ollama + glm openai) hoặc "x-api-key" (glm claude).
    pub header: String,
    pub scheme: AuthScheme,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthScheme {
    /// Giá trị gửi đi là `Bearer <api_key>`.
    Bearer,
    /// Giá trị gửi nguyên vẹn (raw).
    Raw,
}

#[derive(Clone, Debug)]
pub struct ExecCreds {
    pub api_key: String,
}

// === Retry config (lib/router/config/runtimeConfig.js) ===

/// DEFAULT_RETRY_CONFIG: {429:{0,0}, 502:{3,3000}, 503:{3,2000}, 504:{2,3000}}.
/// Status khác → không có entry → resolveRetryEntry(undefined) → attempts 0.
/// shortcut: nhánh entry dạng số (legacy, delayMs 2000) không port — bảng JS chỉ có object.
fn retry_entry(status: u16) -> (u32, u64) {
    match status {
        429 => (0, 0),
        502 => (3, 3000),
        503 => (3, 2000),
        504 => (2, 3000),
        _ => (0, 2000),
    }
}

/// FETCH_CONNECT_TIMEOUT_MS: env override phải là số nguyên dương, mặc định 60s.
fn fetch_connect_timeout() -> Duration {
    let ms = std::env::var("FETCH_CONNECT_TIMEOUT_MS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .filter(|ms| *ms > 0)
        .unwrap_or(60_000);
    Duration::from_millis(ms)
}

/// Client dùng chung, dựng 1 lần (rustls).
/// shortcut: proxyFetch.js có fallback "proxy lỗi → đi trực tiếp"; reqwest đọc
/// HTTPS_PROXY/HTTP_PROXY/ALL_PROXY (kể cả chữ thường) từ env nhưng fail cứng
/// khi proxy chết — nâng cấp khi cần bằng reqwest::Proxy + retry direct.
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| reqwest::Client::builder().build().expect("dựng reqwest client"))
}

// === Header assembly (DefaultExecutor.buildHeaders) ===

fn build_headers(
    target: &UpstreamTarget,
    creds: &ExecCreds,
    stream: bool,
) -> Result<reqwest::header::HeaderMap, String> {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE};

    let mut headers = HeaderMap::new();
    // 1) Content-Type — tương tự `{ "Content-Type": "application/json" }` trong JS.
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    // 2) fixed headers (rt.headers / config.headers) đặt trước...
    for (name, value) in &target.endpoint.fixed_headers {
        let name = name
            .parse::<HeaderName>()
            .map_err(|e| format!("fixed header `{name}` sai: {e}"))?;
        let value = HeaderValue::from_str(value)
            .map_err(|e| format!("giá trị header `{name}` sai: {e}"))?;
        headers.insert(name, value);
    }
    // 3) ...rồi auth đè lên nếu trùng tên header (thứ tự applyAuth trong JS).
    let auth = &target.endpoint.auth;
    let value = match auth.scheme {
        AuthScheme::Bearer => format!("Bearer {}", creds.api_key),
        AuthScheme::Raw => creds.api_key.clone(),
    };
    let name = auth
        .header
        .parse::<HeaderName>()
        .map_err(|e| format!("auth header `{}` sai: {e}", auth.header))?;
    let value = HeaderValue::from_str(&value)
        .map_err(|e| format!("giá trị auth header `{name}` sai: {e}"))?;
    headers.insert(name, value);
    // 4) Accept chỉ thêm khi stream.
    if stream {
        headers.insert(ACCEPT, HeaderValue::from_static("text/event-stream"));
    }
    Ok(headers)
}

// === Retry (BaseExecutor.execute + tryRetry) ===

/// tryRetry: còn quota cho status này thì sleep delayMs rồi cho vòng lặp chạy lại.
async fn try_retry(retry_used: &mut u32, status: u16) -> bool {
    let (attempts, delay_ms) = retry_entry(status);
    if attempts == 0 || *retry_used >= attempts {
        return false;
    }
    *retry_used += 1;
    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    true
}

/// Port của BaseExecutor.execute(): build URL (base + url_suffix, suffix có thể rỗng),
/// build headers (Content-Type + fixed headers + auth + Accept khi stream),
/// transformRequest = strip_unsupported_params rồi inject_reasoning_content,
/// sau đó POST với connect timeout FETCH_CONNECT_TIMEOUT_MS và retry theo
/// DEFAULT_RETRY_CONFIG (502 → 3×3s, 503 → 3×2s, 504 → 2×3s, 429 → 0).
/// Trả về Response thô — caller tự quyết stream hay json.
pub async fn execute_upstream(
    target: &UpstreamTarget,
    body: serde_json::Value,
    stream: bool,
    creds: &ExecCreds,
) -> Result<reqwest::Response, String> {
    // transformRequest: json_schema fallback + quirk dropClientMetadata chỉ chạy cho
    // openai-compatible-* / provider khai báo quirks — glm/ollama không tới được.
    // Rule strip/inject khớp theo model id phía client (JS execute nhận `model` này).
    let mut body = body;
    crate::router::translator::concerns::strip_unsupported_params(
        target.provider.as_str(),
        &target.model_id,
        &mut body,
    );
    inject_reasoning_content(target.provider.as_str(), &target.model_id, &mut body);

    let url = format!("{}{}", target.endpoint.base_url, target.endpoint.url_suffix);
    let headers = build_headers(target, creds, stream)?;
    let payload = serde_json::to_string(&body).map_err(|e| e.to_string())?;

    // fallbackCount = 1 (mỗi provider 1 URL) → không có vòng fallback URL,
    // chỉ giữ retry per-URL; retryAttemptsByUrl gộp thành 1 biến.
    let fallback_count = 1usize;
    let mut retry_used = 0u32;
    let mut last_error: Option<String> = None;
    let mut last_status = 0u16;
    let connect_timeout = fetch_connect_timeout();

    for url_index in 0..fallback_count {
        // JS: AbortController sau timeoutMs nếu chưa nhận response headers — bọc
        // tokio timeout quanh send (reqwest .timeout() tính cả lúc đọc body, sẽ
        // chặn stream dài; .connect_timeout() chỉ chặn lúc bắt tay TCP).
        let request = client()
            .post(&url)
            .headers(headers.clone())
            .body(payload.clone())
            .build()
            .map_err(|e| e.to_string())?;

        let sent = tokio::time::timeout(connect_timeout, client().execute(request));
        match sent.await {
            // Connect timeout → coi như lỗi mạng, map sang nhánh retry 502 như JS.
            Err(_) => {
                last_error = Some("fetch connect timeout".to_string());
                if try_retry(&mut retry_used, 502).await {
                    continue;
                }
                if url_index + 1 < fallback_count {
                    continue;
                }
                return Err(last_error.unwrap());
            }
            // Lỗi mạng (DNS, reset, TLS...) → nhánh retry 502. JS còn ném lại lỗi
            // AbortError từ signal ngoài — frozen signature không có signal nên bỏ.
            Ok(Err(err)) => {
                last_error = Some(err.to_string());
                if try_retry(&mut retry_used, 502).await {
                    continue;
                }
                if url_index + 1 < fallback_count {
                    continue;
                }
                return Err(last_error.unwrap());
            }
            Ok(Ok(resp)) => {
                let status = resp.status().as_u16();
                last_status = status;
                if try_retry(&mut retry_used, status).await {
                    continue;
                }
                // shortcut: shouldRetry (429 → fallback URL) không port —
                // fallbackCount = 1 nên `urlIndex + 1 < fallbackCount` luôn false,
                // mà 429 cũng có attempts = 0.
                return Ok(resp);
            }
        }
    }

    Err(last_error.unwrap_or_else(|| {
        format!("All {fallback_count} URLs failed with status {last_status}")
    }))
}

// === reasoningContentInjector.js ===

const REASONING_PLACEHOLDER: &str = " ";

/// Quy tắc model-level: /^kimi-/i → chỉ inject khi message có tool_calls (scope
/// "toolCalls"), /deepseek/i → inject mọi assistant message (scope "all").
/// Trả về Some(tool_calls_only) khi có rule. Với glm/ollama, rule kimi đạt được
/// qua model "kimi-k2.5" của ollama.
/// shortcut: alias deepseek-v4-pro không port — gate theo provider === "deepseek",
/// glm/ollama không bao giờ tới.
fn model_rule(model: &str) -> Option<bool> {
    let lower = model.to_lowercase();
    if lower.starts_with("kimi-") {
        return Some(true);
    }
    if lower.contains("deepseek") {
        return Some(false);
    }
    None
}

fn should_inject_message(msg: &serde_json::Value, tool_calls_only: bool) -> bool {
    if msg.get("role").and_then(|r| r.as_str()) != Some("assistant") {
        return false;
    }
    // JS: chỉ chuỗi non-empty chặn; null/number/object coi như chưa có → inject đè.
    match msg.get("reasoning_content") {
        Some(serde_json::Value::String(s)) if !s.is_empty() => return false,
        _ => {}
    }
    if tool_calls_only {
        return msg
            .get("tool_calls")
            .and_then(|t| t.as_array())
            .is_some_and(|a| !a.is_empty());
    }
    true
}

/// Port injectReasoningContent — transformRequest gọi cho MỌI request.
/// shortcut: provider rule (registry `reasoningInject`) không port — không registry
/// nào khai báo trường này nên luôn undefined với glm/ollama; rule model là nhánh
/// duy nhất thực sự chạy.
pub fn inject_reasoning_content(provider: &str, model: &str, body: &mut serde_json::Value) {
    let _ = provider;
    let Some(tool_calls_only) = model_rule(model) else {
        return;
    };
    let Some(messages) = body.get_mut("messages").and_then(|m| m.as_array_mut()) else {
        return;
    };
    for msg in messages.iter_mut() {
        if should_inject_message(msg, tool_calls_only) {
            msg["reasoning_content"] = serde_json::Value::String(REASONING_PLACEHOLDER.into());
        }
    }
}
