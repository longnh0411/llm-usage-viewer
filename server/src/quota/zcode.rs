//! Hạn mức ZCode (Z.ai coding plan) — clone y chang call của ZCode Desktop.
//! Port từ lib/zcode-quota.ts:
//!   GET {HOST}{PATH}  header: authorization: <raw key> (KHÔNG Bearer)
//! Key: data/provider-keys.json (provider 'zcode'). Cache 60s + single-flight qua lock.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

use crate::provider_keys::get_provider_key;

const TTL_MS: i64 = 60_000;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(12_000))
        .build()
        .expect("tạo reqwest client cho zcode")
});

struct CacheState {
    snapshot: Option<Value>,
    next_fetch_at: i64,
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

/// HOST/PATH có env override, bỏ hết dấu "/" cuối (giống regex /\/+$/ của TS).
fn host() -> String {
    std::env::var("ZCODE_QUOTA_HOST")
        .unwrap_or_else(|_| "https://api.z.ai".to_string())
        .trim_end_matches('/')
        .to_string()
}

fn path() -> String {
    std::env::var("ZCODE_QUOTA_PATH")
        .unwrap_or_else(|_| "/api/monitor/usage/quota/limit".to_string())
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

/// Giống `a ?? b` của JS: chọn giá trị đầu tiên không nullish.
fn pick<'a>(rec: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .find_map(|k| rec.get(*k).filter(|v| !v.is_null()))
}

/// Math.round(x*10)/10.
fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// Cắt chuỗi như slice(0, n) của JS (theo ký tự, không cắt giữa code point).
fn trunc(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Number → chuỗi chèn vào template literal của JS (5.0 → "5", 5.5 → "5.5").
fn fmt_num(x: f64) -> String {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        format!("{}", x as i64)
    } else {
        format!("{}", x)
    }
}

#[derive(Default)]
struct Usage {
    // port đủ {used, limit, pct} như TS dù snapshot chỉ đọc pct
    #[allow(dead_code)]
    used: Option<f64>,
    #[allow(dead_code)]
    limit: Option<f64>,
    pct: Option<f64>,
}

/// Quét đệ quy tìm cặp {used, limit} (hoặc usedPct/percent) đầu tiên trong JSON.
fn find_usage(o: &Value, depth: u32) -> Option<Usage> {
    if depth > 6 {
        return None;
    }
    match o {
        Value::Object(rec) => {
            let used = as_num(rec.get("used"));
            let limit = as_num(rec.get("limit"));
            if let (Some(u), Some(l)) = (used, limit) {
                if l > 0.0 {
                    return Some(Usage {
                        used: Some(u),
                        limit: Some(l),
                        pct: Some(u / l * 100.0),
                    });
                }
            }
            for key in ["usedPct", "percent", "pct", "usage_percent", "usagePct"] {
                if let Some(v) = as_num(rec.get(key)) {
                    return Some(Usage {
                        pct: Some(if v > 1.0 { v } else { v * 100.0 }),
                        ..Default::default()
                    });
                }
            }
            // JS Object.values cả mảng nên mảng con cũng được duyệt ở nhánh dưới
            for v in rec.values() {
                if let Some(found) = find_usage(v, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        // JS typeof mảng vẫn là 'object' → duyệt phần tử như object rỗng có values
        Value::Array(items) => items.iter().find_map(|v| find_usage(v, depth + 1)),
        _ => None,
    }
}

#[derive(Default)]
struct Meta {
    level: Option<String>,
    #[allow(dead_code)] // port đủ walker dù snapshot chỉ dùng level
    remaining: Option<f64>,
    #[allow(dead_code)]
    next_refresh_at_ms: Option<f64>,
}

/// Quét đệ quy metadata: remaining (cùng cụm used/limit), level, next_refresh_at (giây hoặc ms).
fn scan_meta(o: &Value, depth: u32, acc: &mut Meta) {
    if depth > 6 {
        return;
    }
    let rec = match o {
        Value::Object(rec) => rec,
        Value::Array(items) => {
            for v in items {
                scan_meta(v, depth + 1, acc);
            }
            return;
        }
        _ => return,
    };
    if acc.level.is_none() {
        if let Some(level) = rec.get("level").and_then(Value::as_str) {
            acc.level = Some(level.to_string());
        }
    }
    if acc.remaining.is_none() {
        if let (Some(r), Some(_), Some(_)) = (
            as_num(rec.get("remaining")),
            as_num(rec.get("used")),
            as_num(rec.get("limit")),
        ) {
            acc.remaining = Some(r);
        }
    }
    if acc.next_refresh_at_ms.is_none() {
        if let Some(t) = as_num(pick(rec, &["next_refresh_at", "nextRefreshAt", "resets_at"])) {
            if t > 1e9 {
                acc.next_refresh_at_ms = Some(if t < 1e12 { t * 1000.0 } else { t });
            }
        }
    }
    for v in rec.values() {
        scan_meta(v, depth + 1, acc);
    }
}

/// Parse `data.limits[]`: mỗi window {usage=hạn mức, currentValue=đã dùng, remaining, percentage, nextResetTime}.
/// unit 3/number 5 = cửa sổ 5 giờ; unit 6 = tuần.
fn parse_limits(o: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    walk(o, 0, &mut out);

    fn walk(v: &Value, depth: u32, out: &mut Vec<Value>) {
        if depth > 6 {
            return;
        }
        match v {
            Value::Array(items) => {
                for item in items {
                    walk(item, depth + 1, out);
                }
            }
            Value::Object(rec) => {
                let pct = as_num(rec.get("percentage"));
                let limit = as_num(rec.get("usage"));
                let used = as_num(pick(rec, &["currentValue", "used"]));
                if let (Some(pct), Some(limit), Some(used)) = (pct, limit, used) {
                    if limit > 0.0 {
                        let unit = as_num(rec.get("unit"));
                        let num = as_num(rec.get("number"));
                        let title = if unit == Some(3.0) {
                            format!(
                                "Dùng trong {} giờ",
                                num.map(fmt_num).unwrap_or_else(|| "5".to_string())
                            )
                        } else if unit == Some(6.0) {
                            "Dùng trong tuần".to_string()
                        } else {
                            format!(
                                "Hạn mức {}/{}",
                                unit.map(fmt_num).unwrap_or_else(|| "?".to_string()),
                                num.map(fmt_num).unwrap_or_else(|| "?".to_string())
                            )
                        };
                        let resets = as_num(rec.get("nextResetTime"))
                            .filter(|r| *r > 1e9)
                            .map(|r| if r < 1e12 { r * 1000.0 } else { r });
                        let mut entry = Map::new();
                        entry.insert("title".into(), json!(title));
                        entry.insert("used".into(), num_json(used));
                        entry.insert("limit".into(), num_json(limit));
                        let remaining = match as_num(rec.get("remaining")) {
                            Some(r) => r,
                            None => (limit - used).max(0.0),
                        };
                        entry.insert("remaining".into(), num_json(remaining));
                        entry.insert("pct".into(), num_json(round1(pct)));
                        if let Some(r) = resets {
                            entry.insert("resetsAtMs".into(), num_json(r));
                        }
                        out.push(Value::Object(entry));
                        return;
                    }
                }
                for child in rec.values() {
                    walk(child, depth + 1, out);
                }
            }
            _ => {}
        }
    }

    out
}

pub async fn get_zcode_quota_snapshot() -> Value {
    // Giữ lock suốt fetch = single-flight, thay cho inflight promise của TS.
    let mut cache = CACHE.lock().await;
    let now = now_ms();

    let key = get_provider_key("zcode");
    let Some(key) = key else {
        cache.snapshot = Some(json!({ "configured": false }));
        cache.next_fetch_at = now + TTL_MS;
        return cache.snapshot.clone().unwrap_or(Value::Null);
    };
    if let Some(snap) = &cache.snapshot {
        if cache.key_used.as_deref() == Some(key.as_str()) && now < cache.next_fetch_at {
            return snap.clone();
        }
    }

    match fetch_snapshot(&key).await {
        Ok(snap) => {
            cache.snapshot = Some(snap.clone());
            cache.key_used = Some(key);
            cache.next_fetch_at = now_ms() + TTL_MS;
            snap
        }
        Err(msg) => {
            // Lỗi không ghi đè snapshot cũ — chỉ lùi lần fetch kế tiếp (đúng nhánh catch của TS)
            cache.next_fetch_at = now_ms() + TTL_MS;
            json!({ "configured": true, "error": msg })
        }
    }
}

async fn fetch_snapshot(key: &str) -> Result<Value, String> {
    let url = format!("{}{}", host(), path());
    let res = CLIENT
        .get(&url)
        .header("authorization", key)
        .header("Accept", "application/json")
        .header("User-Agent", "llm-usage-viewer")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(|e| e.to_string())?;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {}: {}", status, trunc(&body, 160)));
    }
    let parsed: Value = serde_json::from_str(&body)
        .map_err(|_| format!("Response không phải JSON: {}", trunc(&body, 120)))?;

    let usage = find_usage(&parsed, 0);
    let limits = parse_limits(&parsed);
    let mut meta = Meta::default();
    scan_meta(&parsed, 0, &mut meta);

    let worst_pct: Option<f64> = if !limits.is_empty() {
        limits
            .iter()
            .filter_map(|l| as_num(l.get("pct")))
            .fold(f64::NEG_INFINITY, f64::max)
            .into()
    } else {
        usage.as_ref().and_then(|u| u.pct)
    };

    let mut snap = Map::new();
    snap.insert("configured".into(), json!(true));
    snap.insert("raw".into(), parsed);
    if let Some(p) = worst_pct {
        snap.insert("pctUsed".into(), num_json(round1(p)));
    }
    if !limits.is_empty() {
        snap.insert("limits".into(), Value::Array(limits));
    }
    if let Some(level) = meta.level {
        snap.insert("level".into(), json!(level));
    }
    snap.insert("fetchedAt".into(), num_json(now_ms() as f64));
    Ok(Value::Object(snap))
}
