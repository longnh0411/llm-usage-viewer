//! zuv-server — backend Rust của zcode-usage-viewer (thay Bun/Next.js API routes).
//! Bản Rust chạy song song cổng 3112 (env PORT) để so khớp golden fixture trước khi cutover.

mod auth;
mod claude;
mod static_assets;
mod combos;
mod context_window;
mod db;
mod opencode;
mod provider_keys;
mod queries;
mod quota;
mod router;
mod sources;
mod types;
#[cfg(target_os = "linux")]
mod tray;

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;

use crate::router::chat::detect_source_format;

use rust_embed::RustEmbed;

fn err_json(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "error": msg }))).into_response()
}

/// Map Err(message) của tầng query sang 404/500 đúng như bản TS.
fn map_query_err(msg: String) -> Response {
    if msg.starts_with("Session không tồn tại") {
        err_json(StatusCode::NOT_FOUND, &msg)
    } else {
        err_json(StatusCode::INTERNAL_SERVER_ERROR, &msg)
    }
}

#[derive(serde::Deserialize)]
struct ListParams {
    source: Option<String>,
    #[serde(rename = "q")]
    q: Option<String>,
    from: Option<String>,
    sub: Option<String>,
}

async fn h_sources() -> Response {
    let sources: Vec<Value> = sources::list_sources()
        .into_iter()
        .map(|s| serde_json::to_value(&s).unwrap_or(Value::Null))
        .collect();
    Json(json!({ "sources": sources, "selfLabel": db::machine_label() })).into_response()
}

async fn h_sessions(Query(p): Query<ListParams>) -> Response {
    let source = p.source.unwrap_or_else(|| "live".to_string());
    let Some(_known) = sources::find_source(&source) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Nguồn không tồn tại: {source}"), "sessions": [] })),
        )
            .into_response();
    };
    let from = p.from.as_ref().and_then(|f| js_date_parse(f));
    let opts = queries::ListSessionsOpts {
        q: p.q.filter(|q| !q.is_empty()),
        from,
        include_sub: p.sub.as_deref() == Some("1"),
    };
    let source2 = source.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let conn = sources::open_source(&source2)?;
        let conn = conn.lock().unwrap();
        let r = queries::list_sessions(&conn, &opts);
        Ok(serde_json::to_value(&r).unwrap_or(Value::Null))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "sessions": [] })),
        )
            .into_response(),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn h_session_detail(Path(id): Path<String>, Query(p): Query<HashMap<String, String>>) -> Response {
    let source = p.get("source").cloned().unwrap_or_else(|| "live".to_string());
    let Some(known) = sources::find_source(&source) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Nguồn không tồn tại: {source}") })),
        )
            .into_response();
    };
    let source_label = known.label.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<(Value, String), String> {
        let conn = sources::open_source(&source)?;
        let conn = conn.lock().unwrap();
        let detail = queries::get_session_detail(&conn, &id)?;
        Ok((serde_json::to_value(&detail).unwrap_or(Value::Null), source_label))
    })
    .await;
    match res {
        Ok(Ok((detail, label))) => Json(json!({ "detail": detail, "sourceLabel": label })).into_response(),
        Ok(Err(e)) => map_query_err(e),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn h_session_context(Path(id): Path<String>, Query(p): Query<HashMap<String, String>>) -> Response {
    let source = p.get("source").cloned().unwrap_or_else(|| "live".to_string());
    let limit = p.get("limit").and_then(|l| l.parse::<f64>().ok()).unwrap_or(40.0);
    let before = p.get("before").and_then(|b| b.parse::<i64>().ok());
    let Some(known) = sources::find_source(&source) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Nguồn không tồn tại: {source}") })),
        )
            .into_response();
    };

    // context window đo được cho mọi nguồn có model_usage — mở DB trước
    let source2 = source.clone();
    let id2 = id.clone();
    let window_info = tokio::task::spawn_blocking(move || -> Option<Value> {
        let conn = sources::open_source(&source2).ok()?;
        let conn = conn.lock().unwrap();
        queries::get_session_context_window(&conn, &id2)
            .map(|w| serde_json::to_value(&w).unwrap_or(Value::Null))
    })
    .await
    .unwrap_or(None);

    if known.kind == sources::SourceKind::Claude {
        return Json(json!({
            "available": false,
            "reason": "Nguồn Claude chỉ có transcript JSONL, không có bảng message/part.",
            "moreOlder": false,
            "oldestSeq": Value::Null,
            "messages": [],
            "window": window_info,
        }))
        .into_response();
    }

    let source3 = source.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let conn = sources::open_source(&source3)?;
        let conn = conn.lock().unwrap();
        let context = queries::get_session_context(&conn, &id, limit as i64, before)?;
        let mut v = serde_json::to_value(&context).unwrap_or(Value::Null);
        if let Value::Object(o) = &mut v {
            let available = o.get("available").and_then(|a| a.as_bool()).unwrap_or(false);
            o.insert(
                "window".into(),
                if available { window_info.unwrap_or(Value::Null) } else { Value::Null },
            );
        }
        Ok(v)
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => {
            if e.starts_with("Session không tồn tại") {
                err_json(StatusCode::NOT_FOUND, &e)
            } else {
                Json(json!({
                    "available": false,
                    "reason": "Lỗi đọc context",
                    "moreOlder": false,
                    "oldestSeq": Value::Null,
                    "messages": [],
                    "error": e,
                }))
                .into_response()
            }
        }
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[derive(serde::Deserialize)]
struct DailyParams {
    source: Option<String>,
    window: Option<String>,
    days: Option<String>,
}

async fn h_daily(Query(p): Query<DailyParams>) -> Response {
    let source = p.source.unwrap_or_else(|| "live".to_string());
    let opts = parse_window(p.window.as_deref(), p.days.as_deref());
    if sources::find_source(&source).is_none() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Nguồn không tồn tại: {source}"), "days": [] })),
        )
            .into_response();
    }
    let tz = std::env::var("APP_TZ").ok().filter(|t| !t.is_empty());
    let window_label = if opts.mode == queries::TimelineMode::Hour {
        "today".to_string()
    } else if opts.count < 0 {
        "all".to_string()
    } else {
        format!("{}d", opts.count)
    };
    let tz_env = tz.clone();
    let source2 = source.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let conn = sources::open_source(&source2)?;
        let conn = conn.lock().unwrap();
        let rows = queries::usage_timeline(&conn, &opts, tz_env.as_deref());
        Ok(json!({
            "days": rows,
            "tz": tz_env.unwrap_or_else(|| "Asia/Ho_Chi_Minh".to_string()),
            "window": window_label,
        }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "days": [] })),
        )
            .into_response(),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// Port parseWindow của app/api/daily/route.ts. '24h' giữ lại cho link cũ = "Hôm nay".
fn parse_window(w: Option<&str>, days: Option<&str>) -> queries::TimelineOpts {
    const WINDOWS: [&str; 5] = ["today", "7d", "30d", "90d", "all"];
    match w {
        Some("today") | Some("24h") => queries::TimelineOpts { mode: queries::TimelineMode::Hour, count: 24, today_only: true },
        Some(x) if WINDOWS.contains(&x) => {
            let count = match x {
                "7d" => 7,
                "30d" => 30,
                "90d" => 90,
                "all" => -1,
                _ => 30,
            };
            queries::TimelineOpts { mode: queries::TimelineMode::Day, count, today_only: false }
        }
        _ => {
            let n = days.and_then(|d| d.parse::<f64>().ok()).unwrap_or(30.0);
            let count = if n.is_finite() && n > 0.0 { n.round() as i64 } else { 30 };
            queries::TimelineOpts { mode: queries::TimelineMode::Day, count, today_only: false }
        }
    }
}

async fn h_live(Query(p): Query<HashMap<String, String>>) -> Response {
    let source = p.get("source").cloned().unwrap_or_else(|| "live".to_string());
    let id = p.get("id").cloned().unwrap_or_default();
    let Some(known) = sources::find_source(&source) else {
        return err_json(StatusCode::NOT_FOUND, &format!("Nguồn không tồn tại: {source}"));
    };
    // Claude cache theo jsonl nên không có feed theo giây; live + OpenCode thì có.
    if known.kind == sources::SourceKind::Claude {
        return Json(json!({
            "live": false,
            "reason": "Nguồn Claude đã cache khi jsonl đổi — không có feed theo giây.",
            "running": false,
            "totals": Value::Null,
            "buckets": [],
            "latest": Value::Null,
        }))
        .into_response();
    }
    let source2 = source.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let conn = sources::open_source(&source2)?;
        let conn = conn.lock().unwrap();
        let feed = queries::get_live_feed(&conn, &id, 60);
        Ok(serde_json::to_value(&feed).unwrap_or(Value::Null))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => Json(json!({
            "live": false,
            "error": e,
            "running": false,
            "totals": Value::Null,
            "buckets": [],
            "latest": Value::Null,
        }))
        .into_response(),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn h_quota() -> Response {
    match quota::ollama::get_ollama_quota_snapshot().await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "configured": true, "error": e })),
        )
            .into_response(),
    }
}

async fn h_zcode_quota() -> Response {
    Json(quota::zcode::get_zcode_quota_snapshot().await).into_response()
}
async fn h_commandcode_quota() -> Response {
    Json(quota::commandcode::get_command_code_quota_snapshot().await).into_response()
}
async fn h_opencode_quota() -> Response {
    Json(quota::opencode_free::get_opencode_free_quota_snapshot().await).into_response()
}

async fn h_provider_keys() -> Response {
    let mut keys = serde_json::Map::new();
    for name in ["ollama", "zcode", "commandcode"] {
        keys.insert(name.to_string(), provider_keys::provider_key_status(name));
    }
    Json(json!({ "keys": keys })).into_response()
}

async fn h_provider_keys_post(body: Result<Json<Value>, axum::extract::rejection::JsonRejection>) -> Response {
    const NAMES: [&str; 3] = ["ollama", "zcode", "commandcode"];
    let Ok(Json(body)) = body else {
        return err_json(StatusCode::INTERNAL_SERVER_ERROR, "Body không hợp lệ");
    };
    let provider = body.get("provider").and_then(|p| p.as_str()).unwrap_or("");
    if !NAMES.contains(&provider) {
        return err_json(StatusCode::BAD_REQUEST, "provider không hợp lệ");
    }
    let key = body.get("key").and_then(|k| k.as_str()).unwrap_or("");
    provider_keys::save_provider_key(provider, key);
    let mut keys = serde_json::Map::new();
    for name in NAMES {
        keys.insert(name.to_string(), provider_keys::provider_key_status(name));
    }
    Json(json!({ "ok": true, "keys": keys })).into_response()
}

async fn h_combos() -> Response {
    match combos::list_combos() {
        Ok(list) => Json(json!({ "combos": list })).into_response(),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

/// POST /api/combos — validate đúng như route TS (tên chỉ chữ/số/-/_. ; không trùng).
async fn h_combos_post(body: Result<Json<Value>, axum::extract::rejection::JsonRejection>) -> Response {
    let Ok(Json(body)) = body else {
        return err_json(StatusCode::BAD_REQUEST, "Body không hợp lệ");
    };
    let name = body
        .get("name")
        .and_then(|n| n.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return err_json(StatusCode::BAD_REQUEST, "Thiếu tên combo");
    }
    let valid =
        regex::Regex::new(r"^[a-zA-Z0-9_.-]+$").expect("regex hằng số");
    if !valid.is_match(&name) {
        return err_json(StatusCode::BAD_REQUEST, "Tên combo chỉ gồm chữ, số, -, _ và .");
    }
    if combos::get_combo_by_name(&name).is_some() {
        return err_json(StatusCode::BAD_REQUEST, &format!("Combo \"{name}\" đã tồn tại"));
    }
    let models: Vec<String> = body
        .get("models")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|m| m.as_str())
                .filter(|m| !m.trim().is_empty())
                .map(|m| m.to_string())
                .collect()
        })
        .unwrap_or_default();
    if models.is_empty() {
        return err_json(StatusCode::BAD_REQUEST, "Combo cần ít nhất 1 model");
    }
    match combos::create_combo(&name, &models) {
        Ok(combo) => (StatusCode::CREATED, Json(serde_json::to_value(&combo).unwrap_or(Value::Null))).into_response(),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

async fn h_combo_patch(Path(id): Path<String>, body: Result<Json<Value>, axum::extract::rejection::JsonRejection>) -> Response {
    let Ok(Json(body)) = body else {
        return err_json(StatusCode::BAD_REQUEST, "Body không hợp lệ");
    };
    match combos::update_combo(&id, &body) {
        Ok(Some(combo)) => Json(combo).into_response(),
        Ok(None) => err_json(StatusCode::NOT_FOUND, "Không tìm thấy combo"),
        Err(e) => err_json(StatusCode::BAD_REQUEST, &e),
    }
}

async fn h_combo_delete(Path(id): Path<String>) -> Response {
    match combos::delete_combo(&id) {
        Ok(true) => Json(json!({ "success": true })).into_response(),
        Ok(false) => err_json(StatusCode::NOT_FOUND, "Không tìm thấy combo"),
        Err(e) => err_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

async fn h_router_flow() -> Response {
    // P3: port lib/router/flow — hiện trả rỗng đúng shape
    Json(json!({ "active": [], "events": [] })).into_response()
}

/// Date.parse của JS cho chuỗi ISO — đủ dùng cho tham số `from` (ISO hoặc epoch ms).
fn js_date_parse(s: &str) -> Option<i64> {
    if let Ok(ms) = s.parse::<i64>() {
        return Some(ms);
    }
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3111);
    let app = Router::new()
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/status", get(auth::status))
        .route("/api/sources", get(h_sources))
        .route("/api/sessions", get(h_sessions))
        .route("/api/sessions/{id}", get(h_session_detail))
        .route("/api/sessions/{id}/context", get(h_session_context))
        .route("/api/daily", get(h_daily))
        .route("/api/live", get(h_live))
        .route("/api/quota", get(h_quota))
        .route("/api/zcode-quota", get(h_zcode_quota))
        .route("/api/commandcode-quota", get(h_commandcode_quota))
        .route("/api/opencode-quota", get(h_opencode_quota))
        .route("/api/provider-keys", get(h_provider_keys).post(h_provider_keys_post))
        .route("/api/combos", get(h_combos).post(h_combos_post))
        .route("/api/combos/{id}", axum::routing::patch(h_combo_patch).delete(h_combo_delete))
        .route("/api/router-flow", get(h_router_flow))
        // v1 proxy (P3): POST /api/v1/chat/completions + POST /api/v1/messages
        // (OPTIONS cho CORS).
        .route("/api/v1/chat/completions", post(handle_v1).options(handle_v1_options))
        .route("/api/v1/messages", post(handle_v1).options(handle_v1_options))
        .layer(axum::middleware::from_fn(auth::require_auth));

    // P4: gắn static frontend (Vite SPA build) vào binary; non-/api → index.html.
    let app = app.fallback_service(static_assets::static_routes());

    // P5: tray icon (Linux) — chạy thread riêng (backend KSNI tự lo event loop).
    #[cfg(target_os = "linux")]
    if std::env::var("ZUV_NO_TRAY").is_err() {
        tray::spawn(port);
    }

    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    println!("[zuv] listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    axum::serve(listener, app).await.unwrap();
}

async fn handle_v1(Json(body): Json<Value>) -> Response {
    let source_format = crate::router::chat::detect_source_format(&body);
    crate::router::chat::handle_router_chat(source_format, body).await
}
async fn handle_v1_options() -> Response {
    use axum::http::header;
    let mut resp = StatusCode::OK.into_response();
    let h = resp.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, header::HeaderValue::from_static("*"));
    h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, header::HeaderValue::from_static("GET, POST, OPTIONS"));
    h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, header::HeaderValue::from_static("*"));
    resp
}
