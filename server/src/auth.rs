//! Auth — port từ lib/router/auth/session.ts + login-limiter.ts + 3 route auth.
//! JWT HS256 hạn 24h, cookie `auth_token`; mật khẩu bcrypt trong `data/auth.json`,
//! mặc định "123456"; limiter 5 lần sai → khoá 30s → 2m → 10m → 30m.

use axum::extract::Request;
use axum::http::{header, HeaderValue};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const AUTH_COOKIE_NAME: &str = "auth_token";
const AUTH_COOKIE_MAX_AGE: i64 = 60 * 60 * 24;
const DEFAULT_PASSWORD: &str = "123456";
const NO_STORE: &str = "no-store";

#[derive(Serialize, Deserialize)]
struct Claims {
    authenticated: bool,
    #[serde(with = "jwt_numeric_date")]
    iat: u64,
    #[serde(with = "jwt_numeric_date")]
    exp: u64,
}

mod jwt_numeric_date {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &u64, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_i64(*v as i64)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
        Ok(i64::deserialize(d)? as u64)
    }
}

fn auth_file() -> PathBuf {
    crate::db::data_dir().join("auth.json")
}
fn secret_file() -> PathBuf {
    crate::db::data_dir().join("jwt-secret")
}

fn secret() -> &'static Vec<u8> {
    static SECRET: OnceLock<Vec<u8>> = OnceLock::new();
    SECRET.get_or_init(|| {
        if let Ok(from_env) = std::env::var("JWT_SECRET") {
            if !from_env.is_empty() {
                return from_env.into_bytes();
            }
        }
        if let Ok(raw) = std::fs::read_to_string(secret_file()) {
            let t = raw.trim();
            if !t.is_empty() {
                return t.as_bytes().to_vec();
            }
        }
        // chưa có file → sinh mới (32 byte random hex, chmod 600)
        let bytes: [u8; 32] = rand::random();
        let generated: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        if let Some(parent) = secret_file().parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut f) = std::fs::File::create(secret_file()) {
            use std::io::Write;
            let _ = f.write_all(generated.as_bytes());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600));
            }
        }
        generated.into_bytes()
    })
}

fn read_auth_settings() -> serde_json::Value {
    std::fs::read_to_string(auth_file())
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(|v: &serde_json::Value| v.is_object())
        .unwrap_or_else(|| json!({}))
}

fn stored_hash() -> Option<String> {
    read_auth_settings()
        .get("password")
        .and_then(|p| p.as_str())
        .map(|s| s.to_string())
}

/// Mật khẩu hiện tại: hash trong file, hoặc mặc định/env nếu chưa đặt.
fn current_password() -> String {
    if let Some(hash) = stored_hash() {
        return hash; // verify_password dùng trực tiếp
    }
    std::env::var("INITIAL_PASSWORD").unwrap_or_else(|_| DEFAULT_PASSWORD.to_string())
}

/// Kiểm tra mật khẩu: có hash → bcrypt; chưa đặt → so văn bản.
fn verify_password(password: &str) -> bool {
    if password.is_empty() {
        return false;
    }
    if let Some(hash) = stored_hash() {
        return bcrypt::verify(password, &hash).unwrap_or(false);
    }
    password == current_password()
}

fn has_custom_password() -> bool {
    stored_hash().is_some()
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn create_auth_token() -> String {
    let now = now_ms();
    let claims = Claims {
        authenticated: true,
        iat: now / 1000,
        exp: (now + 24 * 3600 * 1000) / 1000,
    };
    jsonwebtoken::encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret()),
    )
    .unwrap_or_default()
}

fn verify_auth_token(token: Option<&str>) -> bool {
    let Some(token) = token else { return false };
    if token.is_empty() {
        return false;
    }
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    jsonwebtoken::decode::<Claims>(token, &DecodingKey::from_secret(secret()), &validation).is_ok()
}

/* ---------- login limiter ---------- */

const MAX_FAILS_BEFORE_LOCK: u32 = 5;
const LOCK_STEPS_MS: [u64; 4] = [30_000, 120_000, 600_000, 1_800_000];
const FAIL_WINDOW_MS: u64 = 60 * 60 * 1000;

#[derive(Clone, Copy)]
struct Entry {
    fails: u32,
    lock_until: u64,
    lock_level: usize,
    last_fail_at: u64,
}

fn attempts() -> &'static Mutex<HashMap<String, Entry>> {
    static M: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_entry(ip: &str) -> Option<Entry> {
    let mut map = attempts().lock().unwrap();
    let e = map.get(ip).copied();
    if let Some(e) = e {
        let now = now_ms();
        if e.last_fail_at != 0
            && now.saturating_sub(e.last_fail_at) > FAIL_WINDOW_MS
            && (e.lock_until == 0 || now >= e.lock_until)
        {
            map.remove(ip);
            return None;
        }
    }
    e
}

fn check_lock(ip: &str) -> (bool, u64) {
    let Some(e) = get_entry(ip) else {
        return (false, 0);
    };
    if e.lock_until == 0 {
        return (false, 0);
    }
    let remaining = e.lock_until.saturating_sub(now_ms());
    if remaining == 0 {
        return (false, 0);
    }
    (true, remaining.div_ceil(1000))
}

fn record_fail(ip: &str) -> u32 {
    let now = now_ms();
    let mut map = attempts().lock().unwrap();
    let mut e = map.get(ip).copied().unwrap_or(Entry {
        fails: 0,
        lock_until: 0,
        lock_level: 0,
        last_fail_at: 0,
    });
    e.fails += 1;
    e.last_fail_at = now;
    if e.fails >= MAX_FAILS_BEFORE_LOCK {
        let step = LOCK_STEPS_MS[e.lock_level.min(LOCK_STEPS_MS.len() - 1)];
        e.lock_until = now + step;
        e.lock_level += 1;
        e.fails = 0;
    }
    let remaining = MAX_FAILS_BEFORE_LOCK.saturating_sub(e.fails);
    map.insert(ip.to_string(), e);
    remaining
}

fn record_success(ip: &str) {
    attempts().lock().unwrap().remove(ip);
}

/// Không tin header tùy ý (spoof được) — không proxy tin cậy thì dùng 1 bucket chung.
fn get_client_ip(headers: &axum::http::HeaderMap) -> String {
    if std::env::var("TRUST_PROXY").as_deref() == Ok("true") {
        if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = xff.split(',').next() {
                return first.trim().to_string();
            }
        }
    }
    "unknown".to_string()
}

/* ---------- handlers ---------- */

fn json_response(status: axum::http::StatusCode, body: serde_json::Value, no_store: bool) -> Response {
    let mut resp = (status, axum::Json(body)).into_response();
    if no_store {
        resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    }
    resp
}

fn should_use_secure_cookie(headers: &axum::http::HeaderMap) -> bool {
    if std::env::var("AUTH_COOKIE_SECURE").as_deref() == Ok("true") {
        return true;
    }
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|v| v == "https")
        .unwrap_or(false)
}

pub async fn login(
    headers: axum::http::HeaderMap,
    body: Result<axum::Json<serde_json::Value>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let ip = get_client_ip(&headers);
    let (locked, retry_after) = check_lock(&ip);
    if locked {
        return json_response(
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": format!("Quá nhiều lần thử sai. Thử lại sau {retry_after}s.") }),
            true,
        );
    }
    let password = match body {
        Ok(axum::Json(v)) => v.get("password").and_then(|p| p.as_str()).unwrap_or("").to_string(),
        _ => return json_response(axum::http::StatusCode::BAD_REQUEST, json!({ "error": "Body không hợp lệ" }), true),
    };

    if !verify_password(&password) {
        let remaining = record_fail(&ip);
        return json_response(
            axum::http::StatusCode::UNAUTHORIZED,
            json!({
                "error": format!("Mật khẩu sai. Còn {remaining} lần trước khi khóa."),
                "remainingBeforeLock": remaining,
            }),
            true,
        );
    }
    record_success(&ip);

    let token = create_auth_token();
    let secure = should_use_secure_cookie(&headers);
    let mut cookie = format!(
        "{AUTH_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={AUTH_COOKIE_MAX_AGE}"
    );
    if secure {
        cookie.push_str("; Secure");
    }
    let mut resp = json_response(axum::http::StatusCode::OK, json!({ "success": true }), true);
    if let Ok(v) = header::HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, v);
    }
    resp
}

pub async fn logout() -> Response {
    // xoá cookie: Max-Age=0
    let cookie = format!("{AUTH_COOKIE_NAME}=; Path=/; Max-Age=0");
    let mut resp = json_response(axum::http::StatusCode::OK, json!({ "success": true }), true);
    if let Ok(v) = header::HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, v);
    }
    resp
}

pub async fn status(headers: axum::http::HeaderMap) -> Response {
    let token = cookie_token(&headers, AUTH_COOKIE_NAME);
    let authenticated = verify_auth_token(token);
    json_response(
        axum::http::StatusCode::OK,
        json!({ "authenticated": authenticated, "hasCustomPassword": has_custom_password() }),
        true,
    )
}

fn cookie_token<'a>(headers: &'a axum::http::HeaderMap, name: &str) -> Option<&'a str> {
    let cookies = headers.get(header::COOKIE)?.to_str().ok()?;
    cookies
        .split(';')
        .map(|c| c.trim())
        .find_map(|c| c.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')))
}

/// Middleware: mọi /api/* trừ /api/auth/* và /api/v1/* phải có cookie hợp lệ.
pub async fn require_auth(request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let protected =
        path.starts_with("/api/") && !path.starts_with("/api/auth/") && !path.starts_with("/api/v1/");
    if protected {
        let token = cookie_token(request.headers(), AUTH_COOKIE_NAME);
        if !verify_auth_token(token) {
            return json_response(
                axum::http::StatusCode::UNAUTHORIZED,
                json!({ "error": "Unauthorized" }),
                false,
            );
        }
    }
    next.run(request).await
}
