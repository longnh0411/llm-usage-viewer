//! Command Code (commandcode.ai) hạn mức — các endpoint nội bộ của CLI. Port từ lib/commandcode.ts:
//!   GET {host}/alpha/billing/credits        → credits + windowLimits 5h/tuần
//!   GET {host}/alpha/billing/subscriptions  → planId + currentPeriodStart/End
//!   GET {host}/alpha/usage/summary?since=…  → totalMonthlyCredits (credit tháng đã dùng trong kỳ)
//! Auth: Bearer <key user_…>. /alpha/* có thể TTFB 15s+ → timeout 30s, cache 60s + single-flight.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

use crate::provider_keys::get_provider_key;

const TTL_MS: i64 = 60_000;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(30_000))
        .build()
        .expect("tạo reqwest client cho commandcode")
});

struct CacheState {
    snapshot: Option<Value>,
    next_fetch_at: i64,
}

static CACHE: LazyLock<Mutex<CacheState>> = LazyLock::new(|| {
    Mutex::new(CacheState {
        snapshot: None,
        next_fetch_at: 0,
    })
});

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn host() -> String {
    std::env::var("COMMAND_CODE_HOST")
        .unwrap_or_else(|_| "https://api.commandcode.ai".to_string())
        .trim_end_matches('/')
        .to_string()
}

/// Tổng credit tháng theo gói (fallback khi env + usage/summary đều không có) — có thể lệch theo phiên bản CLI.
fn plan_monthly_credits(plan_id: &str) -> Option<i64> {
    match plan_id {
        "individual-go" => Some(10),
        "individual-goat" => Some(70),
        "individual-pro" => Some(30),
        "individual-pro-v1" => Some(80),
        "individual-provider" => Some(15),
        "individual-max" => Some(150),
        "individual-ultra" => Some(300),
        "teams-pro" => Some(40),
        _ => None,
    }
}

/// typeof v === 'number' của JS.
fn as_num(v: Option<&Value>) -> Option<f64> {
    v.filter(|v| v.is_number()).and_then(Value::as_f64)
}

/// f64 ra JSON đúng cách JSON.stringify của JS in số: 3.0 → 3, 12.3 → 12.3.
fn num_json(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        Value::from(x as i64)
    } else {
        json!(x)
    }
}

/// Math.min(100, Math.max(0, Math.round((used/cap)*1000)/10)).
fn clamp_pct(used: f64, cap: f64) -> f64 {
    if cap > 0.0 {
        ((used / cap * 1000.0).round() / 10.0).clamp(0.0, 100.0)
    } else {
        0.0
    }
}

/// encodeURIComponent của JS: giữ A-Za-z0-9 và -_.!~*'(), percent-encode phần còn lại theo byte UTF-8.
fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*'
            | b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn cc_get(path: &str, key: &str) -> Result<Value, String> {
    let url = format!("{}{}", host(), path);
    let res = CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {key}"))
        .header("User-Agent", "cli")
        .header("x-cli-environment", "production")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        let mut detail = format!("HTTP {status}");
        if let Ok(body) = res.json::<Value>().await {
            if let Some(msg) = body
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                if !msg.is_empty() {
                    detail = msg.to_string();
                }
            }
        }
        return Err(detail);
    }
    res.json::<Value>().await.map_err(|e| e.to_string())
}

fn parse_window(raw: Option<&Value>) -> Option<Value> {
    let rec = raw?.as_object()?;
    let used = as_num(rec.get("used"))?;
    let cap = as_num(rec.get("cap"))?;
    let reset_at = as_num(rec.get("resetAt"));
    let mut w = Map::new();
    w.insert("used".into(), num_json(used));
    w.insert("cap".into(), num_json(cap));
    w.insert("pctUsed".into(), num_json(clamp_pct(used, cap)));
    if let Some(r) = reset_at.filter(|r| *r > 0.0) {
        w.insert("resetsAtMs".into(), num_json(r));
    }
    // exceeded: giữ null khi upstream không trả boolean (đúng literal TS)
    match rec.get("exceeded").and_then(Value::as_bool) {
        Some(b) => w.insert("exceeded".into(), json!(b)),
        None => w.insert("exceeded".into(), Value::Null),
    };
    Some(Value::Object(w))
}

pub async fn get_command_code_quota_snapshot() -> Value {
    // Giữ lock suốt fetch = single-flight, thay cho inflight promise của TS.
    let mut cache = CACHE.lock().await;
    let now = now_ms();
    if cache.snapshot.is_some() && now < cache.next_fetch_at {
        return cache.snapshot.clone().unwrap_or(Value::Null);
    }

    let Some(key) = get_provider_key("commandcode") else {
        cache.snapshot = Some(json!({ "configured": false }));
        cache.next_fetch_at = now + TTL_MS;
        return cache.snapshot.clone().unwrap_or(Value::Null);
    };

    let snap = build_snapshot(&key).await;
    cache.snapshot = Some(snap.clone());
    cache.next_fetch_at = now_ms() + TTL_MS;
    snap
}

async fn build_snapshot(key: &str) -> Value {
    let mut errors: Vec<String> = Vec::new();

    // ---- Bước 1: credits ∥ subscriptions ----
    let (credits_res, subs_res) = tokio::join!(
        cc_get("/alpha/billing/credits", key),
        cc_get("/alpha/billing/subscriptions", key),
    );

    let mut monthly_remaining = 0.0;
    let mut purchased_remaining = 0.0;
    let mut free_remaining = 0.0;
    let mut below_threshold: Option<bool> = None;
    let mut window_limits = Map::new();
    let mut credits_ok = false;
    match credits_res {
        Ok(body) => {
            credits_ok = true;
            let c = body.get("credits").filter(|v| !v.is_null()).unwrap_or(&Value::Null);
            monthly_remaining = as_num(c.get("monthlyCredits")).unwrap_or(0.0);
            purchased_remaining = as_num(c.get("purchasedCredits")).unwrap_or(0.0);
            free_remaining = as_num(c.get("freeCredits")).unwrap_or(0.0);
            below_threshold = c.get("belowThreshold").and_then(Value::as_bool);
            if let Some(wl) = body.get("windowLimits").and_then(Value::as_object) {
                window_limits = wl.clone();
            }
        }
        Err(e) => errors.push(format!("credits: {e}")),
    }

    let mut plan_id: Option<String> = None;
    let mut period_start: Option<String> = None;
    let mut period_end: Option<String> = None;
    match subs_res {
        Ok(body) => {
            // TS: subsRes.value.data ?? subsRes.value
            let data = body.get("data").filter(|v| !v.is_null()).unwrap_or(&body);
            if let Some(p) = data.get("planId").and_then(Value::as_str) {
                plan_id = Some(p.to_string());
            }
            if let Some(p) = data.get("currentPeriodStart").and_then(Value::as_str) {
                period_start = Some(p.to_string());
            }
            if let Some(p) = data.get("currentPeriodEnd").and_then(Value::as_str) {
                period_end = Some(p.to_string());
            }
        }
        Err(e) => errors.push(format!("subscriptions: {e}")),
    }

    // ---- Bước 2: hạn mức tháng (usage/summary theo kỳ, có fallback) ----
    let mut monthly_used: Option<f64> = None;
    let mut monthly_allowance: Option<f64> = None;
    if credits_ok {
        let qs = match &period_start {
            Some(p) => format!("?since={}", encode_uri_component(p)),
            None => String::new(),
        };
        match cc_get(&format!("/alpha/usage/summary{qs}"), key).await {
            Ok(sum) => {
                let flat = sum.get("data").filter(|v| !v.is_null()).unwrap_or(&sum);
                if let Some(used_in_period) = as_num(flat.get("totalMonthlyCredits")) {
                    monthly_used = Some(used_in_period);
                    // allowance chính xác = đã dùng trong kỳ + phần tháng còn lại
                    monthly_allowance = Some(used_in_period + monthly_remaining);
                }
            }
            Err(e) => errors.push(format!("usage/summary: {e}")),
        }
    }
    if monthly_allowance.is_none() {
        let env_allowance = std::env::var("COMMAND_CODE_MONTHLY_CREDITS")
            .ok()
            .and_then(|v| v.trim().parse::<f64>().ok());
        monthly_allowance = match env_allowance {
            Some(v) if v.is_finite() && v > 0.0 => Some(v),
            _ => plan_id
                .as_deref()
                .and_then(plan_monthly_credits)
                .map(|v| v as f64),
        };
    }
    if monthly_used.is_none() {
        if let Some(allowance) = monthly_allowance {
            if credits_ok {
                // credits OK nhưng usage/summary lỗi: suy ra used từ allowance − còn lại
                monthly_used = Some((allowance - monthly_remaining).max(0.0));
            }
        }
    }

    let monthly = match (monthly_allowance, monthly_used) {
        (Some(allowance), Some(used)) if allowance > 0.0 => {
            let mut m = Map::new();
            m.insert("used".into(), num_json(used));
            m.insert("allowance".into(), num_json(allowance));
            m.insert("pctUsed".into(), num_json(clamp_pct(used, allowance)));
            if let Some(pe) = period_end.as_deref().filter(|p| !p.is_empty()) {
                // Date.parse lỗi ở TS cho NaN → JSON null
                m.insert(
                    "resetsAtMs".into(),
                    match chrono::DateTime::parse_from_rfc3339(pe) {
                        Ok(t) => num_json(t.timestamp_millis() as f64),
                        Err(_) => Value::Null,
                    },
                );
            }
            if let Some(p) = &plan_id {
                m.insert("planId".into(), json!(p));
            }
            Some(Value::Object(m))
        }
        _ => None,
    };

    let five_hour = parse_window(window_limits.get("fiveHour"));
    let weekly = parse_window(window_limits.get("weekly"));
    let usable = credits_ok || five_hour.is_some() || weekly.is_some() || monthly.is_some();

    if !usable {
        let msg = if errors.is_empty() {
            "Không lấy được hạn mức".to_string()
        } else {
            errors.join(" · ")
        };
        return json!({ "configured": true, "error": msg });
    }

    let mut s = Map::new();
    s.insert("configured".into(), json!(true));
    if credits_ok {
        let mut c = Map::new();
        c.insert("monthlyRemaining".into(), num_json(monthly_remaining));
        c.insert("purchasedRemaining".into(), num_json(purchased_remaining));
        c.insert("freeRemaining".into(), num_json(free_remaining));
        c.insert(
            "totalRemaining".into(),
            num_json(monthly_remaining + purchased_remaining + free_remaining),
        );
        if let Some(b) = below_threshold {
            c.insert("belowThreshold".into(), json!(b));
        }
        s.insert("credits".into(), Value::Object(c));
    }
    if let Some(w) = five_hour {
        s.insert("fiveHour".into(), w);
    }
    if let Some(w) = weekly {
        s.insert("weekly".into(), w);
    }
    if let Some(m) = monthly {
        s.insert("monthly".into(), m);
    }
    if let Some(l) = window_limits.get("limited").and_then(Value::as_bool) {
        s.insert("limited".into(), json!(l));
    }
    s.insert("fetchedAt".into(), num_json(now_ms() as f64));
    Value::Object(s)
}
