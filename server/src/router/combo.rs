//! Combo — chiến lược fallback. Port từ lib/router/combo.ts +
//! services/accountFallback.js (checkFallbackError) + config/errorConfig.js.

use axum::body::Body;
use axum::response::Response;
use serde_json::Value;
use std::future::Future;

/// Nếu model client gửi là tên combo → danh sách model của combo.
/// Model dạng `provider/model` không bao giờ là combo (đã có dấu `/`).
pub fn resolve_combo_models(model_str: &str) -> Option<Vec<String>> {
    if model_str.is_empty() || model_str.contains('/') {
        return None;
    }
    let combo = crate::combos::get_combo_by_name(model_str)?;
    if combo.models.is_empty() {
        return None;
    }
    Some(combo.models)
}

/* ---------- phân loại lỗi (errorConfig.js) ---------- */

/// Rule: text khớp trước (theo thứ tự), rồi status. `text=None` = chỉ so status.
/// Cooldown/backoff của rule gốc 9Router không được combo.ts dùng (chỉ lấy shouldFallback)
/// → ở đây chỉ trả bool.
struct ErrorRule {
    text: Option<&'static str>,
    status: Option<u16>,
}

const ERROR_RULES: &[ErrorRule] = &[
    ErrorRule { text: Some("no credentials"), status: None },
    ErrorRule { text: Some("request not allowed"), status: None },
    ErrorRule { text: Some("improperly formed request"), status: None },
    ErrorRule { text: Some("rate limit"), status: None },
    ErrorRule { text: Some("too many requests"), status: None },
    ErrorRule { text: Some("quota exceeded"), status: None },
    ErrorRule { text: Some("capacity"), status: None },
    ErrorRule { text: Some("overloaded"), status: None },
    ErrorRule { text: None, status: Some(401) },
    ErrorRule { text: None, status: Some(402) },
    ErrorRule { text: None, status: Some(403) },
    ErrorRule { text: None, status: Some(404) },
    ErrorRule { text: None, status: Some(429) },
];

/// Lỗi nào thì thử model tiếp theo: mọi lỗi đều fallback trừ khi không khớp rule nào
/// và… — đúng hành vi gốc: mặc định vẫn fallback (transient).
pub fn check_fallback_error(status: u16, error_text: &str) -> bool {
    let lower = error_text.to_lowercase();
    for rule in ERROR_RULES {
        if let Some(text) = rule.text {
            if !lower.is_empty() && lower.contains(text) {
                return true;
            }
        }
        if let Some(st) = rule.status {
            if st == status {
                return true;
            }
        }
    }
    true
}

/* ---------- fallback tuần tự ---------- */

fn error_message_from_body(body_text: &str) -> Option<String> {
    let parsed: Value = serde_json::from_str(body_text).ok()?;
    let raw = parsed.get("error").cloned().unwrap_or(Value::Null);
    let msg = match raw {
        Value::String(s) => Some(s),
        Value::Object(o) => o.get("message").and_then(|m| m.as_str()).map(String::from),
        _ => parsed.get("message").and_then(|m| m.as_str()).map(String::from),
    };
    msg.filter(|m| !m.is_empty())
}

fn json_response(status: u16, body: Value) -> Response {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_string(&body).unwrap_or_default()))
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

/// Thử lần lượt từng model: 2xx trả luôn; lỗi "mềm" (429/5xx/timeout…) thử model kế;
/// lỗi "cứng" (không khớp rule fallback… — thực tế mọi lỗi đều fallback trừ khi client hủy).
/// Handler trả Err = exception (500, thử tiếp).
pub async fn run_combo_fallback<F, Fut>(models: &[String], mut handle: F) -> Response
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Result<Response, String>>,
{
    let mut last_error = String::new();
    let mut last_status: u16 = 503;

    for model in models {
        let response = match handle(model.clone()).await {
            Ok(r) => r,
            Err(e) => {
                last_error = e;
                last_status = 500;
                continue;
            }
        };

        if response.status().is_success() {
            return response;
        }

        // Đọc message lỗi để quyết định có thử model tiếp không.
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get("content-type")
            .cloned();
        let body_bytes = match axum::body::to_bytes(response.into_body(), 1 << 20).await {
            Ok(b) => b,
            Err(_) => axum::body::Bytes::new(),
        };
        let error_text = error_message_from_body(&String::from_utf8_lossy(&body_bytes))
            .unwrap_or_default();

        let should_fallback = check_fallback_error(status, &error_text);
        if !should_fallback {
            // trả nguyên response lỗi cho client (giữ status + content-type + body)
            let mut builder = Response::builder().status(status);
            if let Some(ct) = content_type {
                builder = builder.header("content-type", ct);
            }
            return builder
                .body(Body::from(body_bytes))
                .unwrap_or_else(|_| json_response(status, Value::Null));
        }

        last_error = if error_text.is_empty() {
            format!("HTTP {status}")
        } else {
            error_text
        };
        last_status = status;
    }

    // Hết danh sách model — 503 (provider tạm không dùng được) thay vì 406.
    let status = if last_status == 429 || last_status >= 500 {
        last_status
    } else {
        503
    };
    json_response(
        status,
        serde_json::json!({
            "error": { "message": if last_error.is_empty() { "Tất cả model trong combo đều không khả dụng".to_string() } else { last_error } }
        }),
    )
}
