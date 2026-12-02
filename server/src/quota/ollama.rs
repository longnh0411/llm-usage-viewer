//! Ollama Cloud hạn mức + usage. Port từ lib/ollama.ts:
//!   GET {host}/api/balance        → kind + resets_at (legacy) / credits USD (gói mới)
//!   GET {host}/api/usage?range=7d&group_by=model → tổng request 7 ngày + model theo tuần
//! Auth: `Authorization: Bearer <key>`; nếu 401 thử lại với key thô (không Bearer — cách
//! extension đang dùng). Giới hạn 10 req/phút → cache 60s + single-flight; 429 lùi theo Retry-After.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

use crate::provider_keys::get_provider_key;

const TTL_MS: i64 = 60_000;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(10_000))
        .build()
        .expect("tạo reqwest client cho ollama")
});

struct CacheState {
    snapshot: Option<Value>,
    /// Thời điểm được phép fetch tiếp — sau chu kỳ là +TTL; khi 429 lùi theo Retry-After
    next_fetch_at: i64,
    /// key đã dùng để lấy snapshot — đổi key thì bỏ cache
    key_used: Option<String>,
}

static CACHE: LazyLock<Mutex<CacheState>> = LazyLock::new(|| {
    Mutex::new(CacheState {
        snapshot: None,
        next_fetch_at: 0,
        key_used: None,
    })
});

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn host() -> String {
    std::env::var("OLLAMA_HOST")
        .unwrap_or_else(|_| "https://ollama.com".to_string())
        .trim_end_matches('/')
        .to_string()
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

/// Math.round(x*10)/10.
fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

async fn get_with_auth(url: &str, auth: &str) -> Result<reqwest::Response, String> {
    CLIENT
        .get(url)
        .header("Accept", "application/json")
        .header("Authorization", auth)
        .send()
        .await
        .map_err(|e| e.to_string())
}

async fn ollama_get(path: &str, key: &str, next_fetch_at: &mut i64) -> Result<Value, String> {
    let url = format!("{}{}", host(), path);
    let mut res = get_with_auth(&url, &format!("Bearer {key}")).await?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        res = get_with_auth(&url, key).await?; // key thô — cách auth của extension
    }
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        let retry_after = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(0.0);
        let mut detail = format!("HTTP {status}");
        if let Ok(body) = res.json::<Value>().await {
            if let Some(e) = body.get("error").and_then(Value::as_str) {
                if !e.is_empty() {
                    detail = e.to_string();
                }
            }
        }
        if status == 429 {
            *next_fetch_at = now_ms() + (retry_after.max(1.0) * 1000.0) as i64;
            return Err(if retry_after != 0.0 {
                format!("Vượt giới hạn API (429) — thử lại sau {}s", num_str(retry_after))
            } else {
                "Vượt giới hạn API (429)".to_string()
            });
        }
        return Err(detail);
    }
    res.json::<Value>().await.map_err(|e| e.to_string())
}

/// Number → chuỗi như template literal của JS (5 → "5", 5.5 → "5.5").
fn num_str(x: f64) -> String {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        format!("{}", x as i64)
    } else {
        format!("{}", x)
    }
}

pub async fn get_ollama_quota_snapshot() -> Result<Value, String> {
    // Giữ lock suốt fetch = single-flight, thay cho inflight promise của TS.
    let mut cache = CACHE.lock().await;
    let now = now_ms();

    let key = get_provider_key("ollama");
    if let Some(snap) = &cache.snapshot {
        if cache.key_used == key && now < cache.next_fetch_at {
            return Ok(snap.clone());
        }
    }

    let Some(key) = key else {
        cache.snapshot = Some(json!({ "configured": false }));
        cache.key_used = None;
        cache.next_fetch_at = now + TTL_MS;
        return Ok(json!({ "configured": false }));
    };

    let snap = build_snapshot(&key, &mut cache.next_fetch_at).await;
    cache.snapshot = Some(snap.clone());
    cache.key_used = Some(key);
    cache.next_fetch_at = cache.next_fetch_at.max(now_ms() + TTL_MS);
    Ok(snap)
}

async fn build_snapshot(key: &str, next_fetch_at: &mut i64) -> Value {
    let mut errors: Vec<String> = Vec::new();

    // ---- balance: kind + resets_at (legacy) / credits (gói mới) ----
    let mut kind: Option<&'static str> = None;
    let mut credits: Option<Value> = None;
    let mut purchased_usd: Option<f64> = None;
    let mut session_reset_at: Option<String> = None;
    let mut weekly_reset_at: Option<String> = None;
    let mut legacy_session_pct_used: Option<f64> = None;
    let mut legacy_weekly_pct_used: Option<f64> = None;
    match ollama_get("/api/balance", key, next_fetch_at).await {
        Ok(b) => {
            let included = b.get("included").filter(|v| !v.is_null()).unwrap_or(&Value::Null);
            purchased_usd = as_num(
                b.get("purchased")
                    .and_then(|p| p.get("balance_usd")),
            );
            let session_rem = as_num(
                included
                    .get("session")
                    .and_then(|s| s.get("remaining_percent")),
            );
            let weekly_rem = as_num(
                included
                    .get("weekly")
                    .and_then(|w| w.get("remaining_percent")),
            );
            if session_rem.is_some() || weekly_rem.is_some() {
                kind = Some("legacy");
                legacy_session_pct_used = Some(100.0 - session_rem.unwrap_or(0.0));
                legacy_weekly_pct_used = Some(100.0 - weekly_rem.unwrap_or(0.0));
                if let Some(r) = included
                    .get("session")
                    .and_then(|s| s.get("resets_at"))
                    .and_then(Value::as_str)
                {
                    session_reset_at = Some(r.to_string());
                }
                if let Some(r) = included
                    .get("weekly")
                    .and_then(|w| w.get("resets_at"))
                    .and_then(Value::as_str)
                {
                    weekly_reset_at = Some(r.to_string());
                }
            } else {
                let remaining = as_num(included.get("balance_usd")).unwrap_or(0.0);
                let allowance = as_num(included.get("allowance_usd")).unwrap_or(0.0);
                kind = Some("credits");
                let mut c = Map::new();
                c.insert("remainingUsd".into(), num_json(remaining));
                c.insert("allowanceUsd".into(), num_json(allowance));
                if allowance > 0.0 {
                    let pct = ((remaining / allowance) * 100.0).round().clamp(0.0, 100.0);
                    c.insert("pctRemaining".into(), num_json(pct));
                }
                if let Some(f) = included
                    .get("period")
                    .and_then(|p| p.get("from"))
                    .and_then(Value::as_str)
                {
                    c.insert("periodFrom".into(), json!(f));
                }
                if let Some(u) = included
                    .get("period")
                    .and_then(|p| p.get("until"))
                    .and_then(Value::as_str)
                {
                    c.insert("periodUntil".into(), json!(u));
                }
                credits = Some(Value::Object(c));
            }
        }
        Err(e) => errors.push(format!("balance: {e}")),
    }

    // ---- models theo tuần (API chỉ hỗ trợ range 24h/7d/30d; group_by=model) ----
    // Session models không có endpoint → dùng chung tỉ lệ model tuần để chia đoạn bar.
    let mut weekly_models: Vec<Value> = Vec::new();
    let mut requests_7d: Option<f64> = None;
    match ollama_get("/api/usage?range=7d&group_by=model", key, next_fetch_at).await {
        Ok(seven) => {
            let totals = seven.get("totals");
            requests_7d = as_num(totals.and_then(|t| t.get("request_count")));
            if let Some(groups) = totals
                .and_then(|t| t.get("groups"))
                .and_then(Value::as_array)
            {
                for g in groups {
                    weekly_models.push(json!({
                        "name": g.get("model").and_then(Value::as_str).unwrap_or("—"),
                        "requestCount": num_json(as_num(g.get("request_count")).unwrap_or(0.0)),
                    }));
                }
            }
        }
        Err(e) => errors.push(format!("usage: {e}")),
    }
    // sort ổn định, giảm dần theo requestCount (đúng Array.sort của JS hiện đại)
    weekly_models.sort_by(|a, z| {
        let a = as_num(a.get("requestCount")).unwrap_or(0.0);
        let z = as_num(z.get("requestCount")).unwrap_or(0.0);
        z.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut session: Option<Value> = None;
    let mut weekly: Option<Value> = None;
    if let Some(pct) = legacy_session_pct_used {
        let mut w = Map::new();
        w.insert("usedPct".into(), num_json(round1(pct)));
        if let Some(r) = &session_reset_at {
            w.insert("resetsAt".into(), json!(r));
        }
        w.insert("models".into(), Value::Array(weekly_models.clone()));
        session = Some(Value::Object(w));
    }
    if let Some(pct) = legacy_weekly_pct_used {
        let mut w = Map::new();
        w.insert("usedPct".into(), num_json(round1(pct)));
        if let Some(r) = &weekly_reset_at {
            w.insert("resetsAt".into(), json!(r));
        }
        w.insert("models".into(), Value::Array(weekly_models.clone()));
        weekly = Some(Value::Object(w));
    }

    let usable = kind.is_some() || session.is_some() || weekly.is_some() || requests_7d.is_some();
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
    // TS: kind ?? (session || weekly ? 'legacy' : undefined)
    let kind_final =
        kind.or_else(|| (session.is_some() || weekly.is_some()).then_some("legacy"));
    if let Some(k) = kind_final {
        s.insert("kind".into(), json!(k));
    }
    if let Some(c) = credits {
        s.insert("credits".into(), c);
    }
    if let Some(p) = purchased_usd {
        s.insert("purchasedUsd".into(), num_json(p));
    }
    if let Some(w) = session {
        s.insert("session".into(), w);
    }
    if let Some(w) = weekly {
        s.insert("weekly".into(), w);
    }
    if let Some(r) = requests_7d {
        s.insert("requests7d".into(), num_json(r));
    }
    s.insert("fetchedAt".into(), num_json(now_ms() as f64));
    if !errors.is_empty() {
        s.insert("errors".into(), json!(errors));
    }
    Value::Object(s)
}
