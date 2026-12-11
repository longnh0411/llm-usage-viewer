//! Adapter KHAI BÁO (declarative) — Phase A.
//!
//! Thay vì viết thêm Rust cho từng agent mới, chỉ cần drop một file JSON vào
//! `~/.config/llm-usage-view/adapters/*.json` (override bằng
//! `ZUV_ADAPTERS_DIR`). App tự quét (auto-detect) file DB mà adapter khai báo,
//! chạy SQL, map cột về canonical schema (xem `canonical.rs`) rồi cache
//! in-memory như các adapter builtin.
//!
//! Ví dụ tối thiểu:
//! ```json
//! {
//!   "id": "codex",
//!   "label": "Codex CLI",
//!   "detect": { "files": ["~/.codex/state.sqlite"] },
//!   "sessions": {
//!     "sql": "SELECT id, cwd AS directory, title, created_at AS time_created,
//!                    updated_at AS time_updated, parent_id FROM threads",
//!     "map": { "time_created": "time_created", "time_updated": "time_updated" }
//!   },
//!   "usage": {
//!     "sql": "SELECT id, thread_id AS session_id, model_id, input_tokens,
//!                    output_tokens FROM turns"
//!   }
//! }
//! ```
//! Cột canonical lấy đúng tên trong `canonical.rs`; `map` cho phép đổi tên
//! (canonical → cột nguồn). Thiếu cột số → mặc định 0; thiếu text → NULL.

use crate::canonical;
use crate::sources::{SourceInfo, SourceKind};
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Descriptor {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub detect: Detect,
    #[serde(default)]
    pub sessions: Option<QuerySpec>,
    #[serde(default)]
    pub usage: Option<QuerySpec>,
    #[serde(default)]
    pub messages: Option<QuerySpec>,
    #[serde(default)]
    pub parts: Option<QuerySpec>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Detect {
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub globs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QuerySpec {
    pub sql: String,
    /// canonical field → tên cột trả về từ SQL.
    #[serde(default)]
    pub map: HashMap<String, String>,
    /// Giá trị mặc định bổ sung (canonical field → value).
    #[serde(default)]
    pub defaults: HashMap<String, Value>,
}

/* ---------- expand path + glob ---------- */

fn expand_path(raw: &str) -> PathBuf {
    // $VAR / ${VAR}
    let mut s = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(i) = rest.find('$') {
        s.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        let (name, after) = if let Some(stripped) = tail.strip_prefix('{') {
            match stripped.find('}') {
                Some(j) => (&stripped[..j], &stripped[j + 1..]),
                None => ("", tail),
            }
        } else {
            let end = tail
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(tail.len());
            (&tail[..end], &tail[end..])
        };
        if !name.is_empty() {
            if let Ok(v) = std::env::var(name) {
                s.push_str(&v);
                rest = after;
                continue;
            }
        }
        s.push('$');
        rest = tail;
    }
    s.push_str(rest);

    let s = if s == "~" {
        dirs::home_dir()
            .map(|h| h.to_string_lossy().into_owned())
            .unwrap_or(s)
    } else if let Some(rest) = s.strip_prefix("~/") {
        dirs::home_dir()
            .map(|h| h.join(rest).to_string_lossy().into_owned())
            .unwrap_or(s)
    } else {
        s
    };
    PathBuf::from(s)
}

fn glob_to_regex(pattern: &str) -> regex::Regex {
    let mut re = String::from("^");
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    i += 2;
                    if i < chars.len() && chars[i] == '/' {
                        re.push_str("(?:.*/)?");
                        i += 1;
                    } else {
                        re.push_str(".*");
                    }
                    continue;
                }
                re.push_str("[^/]*");
            }
            '?' => re.push_str("[^/]"),
            c @ ('.' | '+' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|' | '\\') => {
                re.push('\\');
                re.push(c);
            }
            c => re.push(c),
        }
        i += 1;
    }
    re.push('$');
    regex::Regex::new(&re).unwrap_or_else(|_| regex::Regex::new("$^").unwrap())
}

fn glob_base(pattern: &str) -> PathBuf {
    let cut = pattern
        .find(|c| c == '*' || c == '?' || c == '[')
        .unwrap_or(pattern.len());
    let prefix = &pattern[..cut];
    let dir = match prefix.rfind('/') {
        Some(i) => &prefix[..i],
        None => "",
    };
    if dir.is_empty() {
        PathBuf::from(".")
    } else {
        PathBuf::from(dir)
    }
}

fn walk_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            walk_files(&p, out);
        } else if ft.is_file() {
            out.push(p);
        }
    }
}

fn consider(best: &mut Option<(std::time::SystemTime, PathBuf)>, file: PathBuf) {
    let ts = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .unwrap_or(std::time::UNIX_EPOCH);
    if best.as_ref().map_or(true, |(t, _)| ts > *t) {
        *best = Some((ts, file));
    }
}

/// Auto-detect: file cụ thể trước, sau đó glob; chọn file mtime mới nhất.
fn detect_file(detect: &Detect) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for raw in &detect.files {
        let p = expand_path(raw);
        if p.is_file() {
            consider(&mut best, p);
        }
    }
    for raw in &detect.globs {
        let pattern = expand_path(raw).to_string_lossy().into_owned();
        let re = glob_to_regex(&pattern);
        let base = glob_base(&pattern);
        let mut files = Vec::new();
        walk_files(&base, &mut files);
        for f in files {
            if re.is_match(&f.to_string_lossy()) {
                consider(&mut best, f);
            }
        }
    }
    best.map(|(_, p)| p)
}

/* ---------- load descriptors ---------- */

fn adapter_dirs() -> Vec<PathBuf> {
    if let Some(raw) = std::env::var_os("ZUV_ADAPTERS_DIR") {
        return std::env::split_paths(&raw).collect();
    }
    match dirs::config_dir() {
        Some(d) => {
            let mut dirs = vec![d.join("llm-usage-view").join("adapters")];
            // Giữ tương thích với thư mục cấu hình của tên app cũ.
            let legacy = d.join("zcode-usage-viewer").join("adapters");
            if legacy.is_dir() {
                dirs.push(legacy);
            }
            dirs
        }
        None => Vec::new(),
    }
}

pub fn descriptors() -> Vec<Descriptor> {
    let mut out: Vec<Descriptor> = Vec::new();
    for dir in adapter_dirs() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
            .collect();
        paths.sort();
        for path in paths {
            let Ok(raw) = std::fs::read_to_string(&path) else {
                continue;
            };
            match serde_json::from_str::<Descriptor>(&raw) {
                Ok(d) if !d.id.trim().is_empty() => {
                    if !out.iter().any(|x| x.id == d.id) {
                        out.push(d);
                    }
                }
                Ok(_) => eprintln!("[adapters] {}: thiếu id", path.display()),
                Err(e) => eprintln!("[adapters] {}: JSON lỗi: {e}", path.display()),
            }
        }
    }
    out
}

fn find_descriptor(id: &str) -> Option<(Descriptor, PathBuf)> {
    for d in descriptors() {
        if d.id == id {
            if let Some(file) = detect_file(&d.detect) {
                return Some((d, file));
            }
            return None;
        }
    }
    None
}

/// Các nguồn khai báo đang detect được trên máy.
pub fn detected() -> Vec<SourceInfo> {
    let mut out = Vec::new();
    for d in descriptors() {
        let Some(file) = detect_file(&d.detect) else {
            continue;
        };
        let md = match std::fs::metadata(&file) {
            Ok(m) if m.is_file() => m,
            _ => continue,
        };
        // gồm cả -wal để fingerprint/mtime phản ánh ghi đang diễn ra
        let wal = PathBuf::from(format!("{}-wal", file.to_string_lossy()));
        let wal_md = std::fs::metadata(&wal).ok();
        let size_bytes = md.len() + wal_md.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = [Some(md.modified()), wal_md.map(|m| m.modified())]
            .into_iter()
            .flatten()
            .flatten()
            .max()
            .unwrap_or(std::time::UNIX_EPOCH);
        let mtime_ms = mtime
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        out.push(SourceInfo {
            id: d.id.clone(),
            kind: SourceKind::Declarative,
            label: d.label.clone().unwrap_or_else(|| d.id.clone()),
            file,
            size_bytes,
            mtime_ms,
            is_self: true,
        });
    }
    out
}

/* ---------- build canonical DB ---------- */

fn fingerprint(file: &Path, d: &Descriptor) -> String {
    let mut fp = serde_json::to_string(d).unwrap_or_default();
    let wal = PathBuf::from(format!("{}-wal", file.to_string_lossy()));
    for f in [file.to_path_buf(), wal] {
        if let Ok(md) = std::fs::metadata(&f) {
            let mtime = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|x| x.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            fp.push_str(&format!("|{mtime}:{}", md.len()));
        }
    }
    fp
}

struct CacheEntry {
    fp: String,
    db: Arc<Mutex<Connection>>,
}

fn cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

const SESSION_COLS: &[&str] = &[
    "id",
    "parent_id",
    "directory",
    "title",
    "time_created",
    "time_updated",
    "time_archived",
    "task_type",
];
const USAGE_COLS: &[&str] = &[
    "id",
    "session_id",
    "turn_id",
    "query_source",
    "provider_id",
    "model_id",
    "agent",
    "task_type",
    "status",
    "started_at",
    "completed_at",
    "tool_call_count",
    "input_tokens",
    "output_tokens",
    "reasoning_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "first_token_at",
    "duration_ms",
    "time_to_first_token_ms",
];
const MESSAGE_COLS: &[&str] = &["id", "session_id", "sequence", "data"];
const PART_COLS: &[&str] = &["id", "message_id", "session_id", "sequence", "data"];

fn value_to_json(v: SqlValue) -> Value {
    match v {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(i) => json!(i),
        SqlValue::Real(f) => json!(f),
        SqlValue::Text(t) => json!(t),
        SqlValue::Blob(_) => Value::Null,
    }
}

fn json_to_sql(v: Option<Value>) -> SqlValue {
    match v {
        None | Some(Value::Null) => SqlValue::Null,
        Some(Value::Bool(b)) => SqlValue::Integer(if b { 1 } else { 0 }),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else {
                SqlValue::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Some(Value::String(s)) => SqlValue::Text(s),
        Some(other) => SqlValue::Text(other.to_string()),
    }
}

/// Giá trị mặc định của canonical schema khi adapter không trả cột đó.
fn builtin_default(table: &str, col: &str) -> Option<Value> {
    let numeric = matches!(
        col,
        "time_created"
            | "time_updated"
            | "started_at"
            | "tool_call_count"
            | "input_tokens"
            | "output_tokens"
            | "reasoning_tokens"
            | "cache_read_input_tokens"
            | "cache_creation_input_tokens"
            | "duration_ms"
            | "output_bytes"
            | "sequence"
    );
    match table {
        "session" => match col {
            "task_type" => Some(json!("interactive")),
            _ if numeric => Some(json!(0)),
            _ => None,
        },
        "model_usage" => match col {
            "query_source" => Some(json!("main_turn")),
            "status" => Some(json!("completed")),
            "task_type" => Some(json!("interactive")),
            _ if numeric => Some(json!(0)),
            _ => None,
        },
        "tool_usage" => match col {
            "status" => Some(json!("completed")),
            _ if numeric => Some(json!(0)),
            _ => None,
        },
        "message" | "part" => match col {
            "sequence" => Some(json!(0)),
            "data" => Some(json!("{}")),
            _ => None,
        },
        _ => None,
    }
}

fn insert_rows(
    src: &Connection,
    tx: &rusqlite::Transaction<'_>,
    table: &str,
    cols: &[&str],
    spec: &QuerySpec,
) -> Result<(), String> {
    let mut stmt = src.prepare(&spec.sql).map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt
        .column_names()
        .iter()
        .map(|s| s.to_string())
        .collect();
    let placeholders = vec!["?"; cols.len()].join(",");
    let sql = format!(
        "INSERT OR REPLACE INTO {table} ({}) VALUES ({placeholders})",
        cols.join(",")
    );
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut obj: serde_json::Map<String, Value> = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            let v: SqlValue = row.get(i).map_err(|e| e.to_string())?;
            obj.insert(name.clone(), value_to_json(v));
        }
        let resolved = |canon: &str| -> Option<Value> {
            let src_name = spec.map.get(canon).map(|s| s.as_str()).unwrap_or(canon);
            obj.get(src_name)
                .cloned()
                .or_else(|| spec.defaults.get(canon).cloned())
                .or_else(|| builtin_default(table, canon))
        };
        let vals: Vec<SqlValue> = cols.iter().map(|c| json_to_sql(resolved(c))).collect();
        tx.execute(&sql, params_from_iter(vals))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn build(file: &Path, d: &Descriptor) -> Result<Connection, String> {
    let src = crate::db::open_readonly(file)
        .map_err(|e| format!("Không mở được DB adapter {}: {e}", file.display()))?;
    let db = Connection::open_in_memory().map_err(|e| e.to_string())?;
    db.execute_batch(canonical::DDL).map_err(|e| e.to_string())?;
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;

    if let Some(spec) = &d.sessions {
        insert_rows(&src, &tx, "session", SESSION_COLS, spec)?;
    }
    if let Some(spec) = &d.usage {
        insert_rows(&src, &tx, "model_usage", USAGE_COLS, spec)?;
    }
    if let Some(spec) = &d.messages {
        insert_rows(&src, &tx, "message", MESSAGE_COLS, spec)?;
    }
    if let Some(spec) = &d.parts {
        insert_rows(&src, &tx, "part", PART_COLS, spec)?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(db)
}

pub fn has(id: &str) -> bool {
    descriptors().iter().any(|d| d.id == id)
}

/// Mở nguồn khai báo (cache theo fingerprint DB + descriptor).
pub fn open(id: &str) -> Result<Arc<Mutex<Connection>>, String> {
    let (d, file) = find_descriptor(id).ok_or_else(|| {
        format!("Nguồn khai báo '{id}' không còn dữ liệu (kiểm tra detect trong adapter JSON)")
    })?;
    let fp = fingerprint(&file, &d);
    {
        let guard = cache().lock().unwrap();
        if let Some(c) = guard.get(id) {
            if c.fp == fp {
                return Ok(c.db.clone());
            }
        }
    }
    let db = Arc::new(Mutex::new(build(&file, &d)?));
    cache()
        .lock()
        .unwrap()
        .insert(id.to_string(), CacheEntry { fp, db: db.clone() });
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn glob_star_va_double_star() {
        assert!(glob_to_regex("/a/**/b.json").is_match("/a/x/y/b.json"));
        assert!(glob_to_regex("/a/**/b.json").is_match("/a/b.json"));
        assert!(glob_to_regex("/a/*.json").is_match("/a/x.json"));
        assert!(!glob_to_regex("/a/*.json").is_match("/a/x/y.json"));
        assert!(glob_to_regex("/a/?.db").is_match("/a/x.db"));
    }

    #[::core::prelude::v1::test]
    fn glob_base_cat_truoc_wildcard() {
        assert_eq!(glob_base("/a/b/**/*.db"), PathBuf::from("/a/b"));
        assert_eq!(glob_base("/a/b.db"), PathBuf::from("/a"));
    }

    #[::core::prelude::v1::test]
    fn parse_adapter_mau() {
        let raw = include_str!("../adapters/example-sqlite.json");
        let d: Descriptor = serde_json::from_str(raw).expect("mẫu adapter phải parse được");
        assert_eq!(d.id, "example-agent");
        assert!(d.sessions.is_some() && d.usage.is_some());
    }
}
