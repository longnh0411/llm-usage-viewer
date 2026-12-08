//! Hạn mức model FREE của OpenCode — KHÔNG có API công khai trả số còn lại.
//! Port từ lib/opencode-quota.ts: quota free tính theo IP, reset theo ngày UTC → panel này là
//! ƯỚC TÍNH: đếm message assistant của model free trong opencode.db theo ngày UTC,
//! so với cap cấu hình được (OPENCODE_FREE_DAILY_LIMIT, mặc định 200/ngày/model).
//! Model free lấy từ ~/.cache/opencode/models.json (cost input & output = 0) + mọi modelID *-free.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

const DAY_MS: i64 = 86_400_000;
const DEFAULT_DAILY_LIMIT: i64 = 200;
const TTL_MS: i64 = 30_000;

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

/// Port từ lib/opencode.ts: env OPENCODE_DB_PATH > ~/.local/share/opencode/opencode.db.
fn opencode_db_path() -> PathBuf {
    if let Some(p) = std::env::var_os("OPENCODE_DB_PATH") {
        return PathBuf::from(p);
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".local/share/opencode/opencode.db")
}

fn models_json_path() -> PathBuf {
    if let Some(p) = std::env::var_os("OPENCODE_MODELS_PATH") {
        return PathBuf::from(p);
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".cache/opencode/models.json")
}

fn daily_limit() -> i64 {
    std::env::var("OPENCODE_FREE_DAILY_LIMIT")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.floor() as i64)
        .unwrap_or(DEFAULT_DAILY_LIMIT)
}

/// modelID → tên hiển thị; chỉ gồm model free của provider opencode.
fn load_free_models() -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Ok(raw) = std::fs::read_to_string(models_json_path()) {
        if let Ok(catalog) = serde_json::from_str::<Value>(&raw) {
            if let Some(models) = catalog
                .get("opencode")
                .and_then(|o| o.get("models"))
                .and_then(Value::as_object)
            {
                for (id, m) in models {
                    if let Some(cost) = m.get("cost") {
                        let input = cost.get("input").and_then(Value::as_f64);
                        let output = cost.get("output").and_then(Value::as_f64);
                        if input == Some(0.0) && output == Some(0.0) {
                            let name = m.get("name").and_then(Value::as_str).unwrap_or(id);
                            out.insert(id.clone(), name.to_string());
                        }
                    }
                }
            }
        }
    }
    // thiếu/hỏng models.json → chỉ dựa vào suffix -free từ DB
    out
}

struct UsageRow {
    provider: Option<String>,
    requests: i64,
    input: i64,
    output: i64,
}

fn read_today_usage(file: &Path, start_ms: i64, end_ms: i64) -> Result<Vec<(String, UsageRow)>, String> {
    let db = rusqlite::Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    // OpenCode 2 (runtime v2) ghi vào session_message; bảng message chỉ là v1 cũ.
    let has_v2 = db
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
              WHERE type='table' AND name='session_message'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0
        && db
            .query_row("SELECT COUNT(*) FROM session_message", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0)
            > 0;
    let sql = if has_v2 {
        "SELECT json_extract(data, '$.model.id') AS model,
                json_extract(data, '$.model.providerID') AS provider,
                COUNT(*) AS requests,
                SUM(COALESCE(json_extract(data, '$.tokens.input'), 0)) AS input,
                SUM(COALESCE(json_extract(data, '$.tokens.output'), 0)) AS output
           FROM session_message
          WHERE type = 'assistant'
            AND time_created >= ?1 AND time_created < ?2
            AND json_extract(data, '$.model.id') IS NOT NULL
          GROUP BY model, provider"
    } else {
        "SELECT json_extract(data, '$.modelID') AS model,
                json_extract(data, '$.providerID') AS provider,
                COUNT(*) AS requests,
                SUM(COALESCE(json_extract(data, '$.tokens.input'), 0)) AS input,
                SUM(COALESCE(json_extract(data, '$.tokens.output'), 0)) AS output
           FROM message
          WHERE json_extract(data, '$.role') = 'assistant'
            AND time_created >= ?1 AND time_created < ?2
            AND json_extract(data, '$.modelID') IS NOT NULL
          GROUP BY model, provider"
    };
    let mut stmt = db.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![start_ms, end_ms], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                UsageRow {
                    provider: row.get(1)?,
                    requests: row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                    input: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    output: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
                },
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

fn is_free_id(id: &str, provider: Option<&str>) -> bool {
    id.ends_with("-free") && (provider.is_none() || provider == Some("opencode"))
}

/// f64 ra JSON đúng cách JSON.stringify của JS in số: 3.0 → 3, 12.3 → 12.3.
fn num_json(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        Value::from(x as i64)
    } else {
        json!(x)
    }
}

fn build_snapshot() -> Result<Value, String> {
    let file = opencode_db_path();
    if !file.exists() {
        return Ok(json!({
            "configured": false,
            "error": format!("Không thấy DB OpenCode tại {}", file.display()),
        }));
    }

    let now = chrono::Utc::now();
    let date = now.date_naive();
    let start_ms = date.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis();
    let end_ms = start_ms + DAY_MS;
    let limit = daily_limit();

    let free = load_free_models();
    let rows = read_today_usage(&file, start_ms, end_ms)?;

    // Map theo thứ tự chèn (giống Map của TS); key trùng thay value nhưng giữ vị trí
    let mut order: Vec<String> = Vec::new();
    let mut used: HashMap<String, UsageRow> = HashMap::new();
    for (model, row) in rows {
        if model.is_empty() {
            continue;
        }
        if free.contains_key(&model) || is_free_id(&model, row.provider.as_deref()) {
            if !used.contains_key(&model) {
                order.push(model.clone());
            }
            used.insert(model, row);
        }
    }

    let mut models: Vec<(i64, Value)> = order
        .iter()
        .map(|id| {
            let row = &used[id];
            let mut m = Map::new();
            m.insert("id".into(), json!(id));
            m.insert(
                "name".into(),
                json!(free.get(id).cloned().unwrap_or_else(|| id.clone())),
            );
            m.insert("requests".into(), json!(row.requests));
            m.insert("inputTokens".into(), json!(row.input));
            m.insert("outputTokens".into(), json!(row.output));
            m.insert("dailyLimit".into(), json!(limit));
            m.insert("pctUsed".into(), num_json(row.requests as f64 / limit as f64 * 100.0));
            (row.requests, Value::Object(m))
        })
        .collect();
    // sort ổn định, giảm dần theo requests (đúng Array.sort của JS hiện đại)
    models.sort_by(|a, b| b.0.cmp(&a.0));
    let models: Vec<Value> = models.into_iter().map(|(_, v)| v).collect();

    let total_requests: i64 = used.values().map(|r| r.requests).sum();

    let mut s = Map::new();
    s.insert("configured".into(), json!(true));
    s.insert("date".into(), json!(date.format("%Y-%m-%d").to_string()));
    s.insert("resetsAtMs".into(), json!(end_ms));
    s.insert("dailyLimit".into(), json!(limit));
    s.insert("models".into(), Value::Array(models));
    s.insert("totalRequests".into(), json!(total_requests));
    s.insert("freeModelCount".into(), json!(free.len()));
    s.insert("fetchedAt".into(), json!(now_ms()));
    Ok(Value::Object(s))
}

pub async fn get_opencode_free_quota_snapshot() -> Value {
    // Giữ lock suốt build = single-flight, thay cho inflight promise của TS.
    let mut cache = CACHE.lock().await;
    if cache.snapshot.is_some() && now_ms() < cache.next_fetch_at {
        return cache.snapshot.clone().unwrap_or(Value::Null);
    }

    match build_snapshot() {
        Ok(snap) => {
            cache.snapshot = Some(snap.clone());
            cache.next_fetch_at = now_ms() + TTL_MS;
            snap
        }
        Err(msg) => {
            // Lỗi không được cache (TS: nhánh .catch không đụng cache) — lần gọi sau thử lại ngay
            json!({ "configured": true, "error": msg })
        }
    }
}
