//! Đồng bộ usage giữa nhiều máy bằng **snapshot SQLite** nhỏ.
//!
//! Máy A xuất `usage-<machine>-<tool>.db` (chỉ `session` + `model_usage` +
//! `tool_usage`, không transcript, không key) vào thư mục chung (Syncthing /
//! OneDrive / Drive). Viewer quét thư mục đó và mở các file như nguồn phụ —
//! chart và bảng phiên tự cộng thêm, không cần server trung tâm.
//!
//! Thư mục chung lấy từ env `ZUV_SYNC_DIR`. Mỗi máy chỉ ghi file của chính nó
//! nên không bao giờ conflict khi sync.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};

use crate::db;
use crate::sources::{self, SourceInfo, SourceKind};

/// Schema đích: superset của Claude + OpenCode (cột thiếu được điền NULL).
const SNAPSHOT_DDL: &str = r#"
CREATE TABLE session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer,
  first_token_at integer, duration_ms integer, time_to_first_token_ms integer);
CREATE TABLE tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);
CREATE TABLE meta (key text primary key, value text);
CREATE INDEX mu_started_idx ON model_usage(started_at);
CREATE INDEX mu_session_idx ON model_usage(session_id);
CREATE INDEX tool_session_idx ON tool_usage(session_id);
"#;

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

const MODEL_COLS: &[&str] = &[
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

const TOOL_COLS: &[&str] = &[
    "id",
    "session_id",
    "turn_id",
    "tool_call_id",
    "tool_name",
    "status",
    "started_at",
    "duration_ms",
    "output_bytes",
];

/// Thư mục sync do người dùng cấu hình (`ZUV_SYNC_DIR`). None = tắt đồng bộ.
pub fn sync_dir() -> Option<PathBuf> {
    std::env::var_os("ZUV_SYNC_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// Thư mục mặc định khi chạy `--export-usage` không truyền path.
pub fn default_export_dir() -> PathBuf {
    sync_dir().unwrap_or_else(|| {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Sync")
            .join("zuv-usage")
    })
}

fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn tool_key(kind: SourceKind) -> &'static str {
    match kind {
        SourceKind::Claude => "claude",
        SourceKind::Opencode => "opencode",
        SourceKind::Live => "live",
        SourceKind::Declarative => "declarative",
    }
}

fn tool_label(kind: SourceKind) -> &'static str {
    match kind {
        SourceKind::Claude => "Claude Code",
        SourceKind::Opencode => "OpenCode",
        SourceKind::Live => "ZCode",
        SourceKind::Declarative => "Adapter",
    }
}

fn state_path() -> PathBuf {
    db::data_dir().join(".sync-state.json")
}

fn load_state() -> HashMap<String, f64> {
    std::fs::read_to_string(state_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(state: &HashMap<String, f64>) {
    if let Ok(s) = serde_json::to_string(state) {
        let _ = std::fs::write(state_path(), s);
    }
}

/// Xuất snapshot của mọi nguồn local vào `dir`. `force` = bỏ qua fingerprint.
/// Trả về các file đã ghi (rỗng nếu dữ liệu chưa đổi từ lần trước).
pub fn export_usage(dir: &Path, force: bool) -> Result<Vec<PathBuf>, String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("Không tạo được thư mục sync {}: {e}", dir.display()))?;

    let machine = db::machine_label();
    let mut state = load_state();
    let mut written = Vec::new();

    for src in sources::list_sources() {
        if !src.is_self {
            continue;
        }
        let tool = tool_key(src.kind);
        let out = dir.join(format!(
            "usage-{}-{}.db",
            sanitize(&machine),
            sanitize(tool)
        ));

        if !force {
            let unchanged = state
                .get(&src.id)
                .map(|prev| (*prev - src.mtime_ms).abs() < 0.5)
                .unwrap_or(false);
            if unchanged && out.exists() {
                continue;
            }
        }

        let conn = sources::open_source(&src.id)?;
        let guard = conn
            .lock()
            .map_err(|_| format!("Không khoá được DB {}", src.id))?;
        write_snapshot(&guard, &out, &machine, &src)?;
        drop(guard);
        state.insert(src.id.clone(), src.mtime_ms);
        written.push(out);
    }

    save_state(&state);
    Ok(written)
}

fn write_snapshot(
    src: &Connection,
    out: &Path,
    machine: &str,
    info: &SourceInfo,
) -> Result<(), String> {
    let tmp = out.with_extension("db.tmp");
    let _ = std::fs::remove_file(&tmp);
    {
        let dest = Connection::open(&tmp)
            .map_err(|e| format!("Không tạo được snapshot {}: {e}", tmp.display()))?;
        dest.execute_batch(SNAPSHOT_DDL).map_err(sqlerr)?;
        copy_table(src, &dest, "session", SESSION_COLS)?;
        copy_table(src, &dest, "model_usage", MODEL_COLS)?;
        copy_table(src, &dest, "tool_usage", TOOL_COLS)?;

        let exported_at = chrono::Utc::now().timestamp_millis();
        let meta = [
            ("machine", machine),
            ("tool", tool_key(info.kind)),
            ("label", tool_label(info.kind)),
            ("source_id", info.id.as_str()),
            ("format", "zuv-usage-v1"),
        ];
        for (k, v) in meta {
            dest.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                rusqlite::params![k, v],
            )
            .map_err(sqlerr)?;
        }
        dest.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('exported_at', ?1)",
            rusqlite::params![exported_at.to_string()],
        )
        .map_err(sqlerr)?;
        dest.execute_batch("PRAGMA journal_mode=DELETE;").map_err(sqlerr)?;
    } // đóng file trước khi rename

    // Windows: rename không ghi đè được file đang tồn tại.
    let _ = std::fs::remove_file(out);
    std::fs::rename(&tmp, out)
        .map_err(|e| format!("Không ghi được snapshot {}: {e}", out.display()))?;
    Ok(())
}

fn copy_table(
    src: &Connection,
    dest: &Connection,
    table: &str,
    target: &[&str],
) -> Result<(), String> {
    let have = columns(src, table)?;
    if have.is_empty() {
        // DB cũ có thể thiếu bảng (vd. tool_usage) — bỏ qua.
        return Ok(());
    }
    let exprs: Vec<String> = target
        .iter()
        .map(|c| {
            if have.iter().any(|h| h == c) {
                format!("\"{c}\"")
            } else {
                "NULL".to_string()
            }
        })
        .collect();
    let select = format!("SELECT {} FROM \"{}\"", exprs.join(", "), table);
    let insert = format!(
        "INSERT INTO \"{}\" ({}) VALUES ({})",
        table,
        target.join(", "),
        (1..=target.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ")
    );

    let mut st = src.prepare(&select).map_err(sqlerr)?;
    let mut rows = st.query([]).map_err(sqlerr)?;
    let mut ins = dest.prepare(&insert).map_err(sqlerr)?;
    while let Some(row) = rows.next().map_err(sqlerr)? {
        let mut vals: Vec<Value> = Vec::with_capacity(target.len());
        for i in 0..target.len() {
            vals.push(row.get::<_, Value>(i).map_err(sqlerr)?);
        }
        ins.execute(params_from_iter(vals.iter())).map_err(sqlerr)?;
    }
    Ok(())
}

fn columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let mut st = conn
        .prepare(&format!("PRAGMA table_info(\"{table}\")"))
        .map_err(sqlerr)?;
    let mut rows = st.query([]).map_err(sqlerr)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(sqlerr)? {
        out.push(row.get::<_, String>(1).map_err(sqlerr)?);
    }
    Ok(out)
}

fn read_meta(path: &Path) -> Option<HashMap<String, String>> {
    let conn = crate::db::open_readonly(path).ok()?;
    let mut st = conn.prepare("SELECT key, value FROM meta").ok()?;
    let mut rows = st.query([]).ok()?;
    let mut out = HashMap::new();
    while let Some(row) = rows.next().ok()? {
        let k: String = row.get(0).ok()?;
        let v: String = row.get(1).ok()?;
        out.insert(k, v);
    }
    Some(out)
}

/// Quét thư mục sync, trả các snapshot của **máy khác** dưới dạng nguồn phụ.
/// Bỏ file của chính máy này vì đã có nguồn local (tránh đếm đôi).
pub fn list_snapshots() -> Vec<SourceInfo> {
    let Some(dir) = sync_dir() else {
        return Vec::new();
    };
    let self_label = db::machine_label();
    let mut best: HashMap<String, SourceInfo> = HashMap::new();

    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("usage-") || !name.ends_with(".db") {
            continue;
        }
        let Ok(md) = entry.metadata() else {
            continue;
        };
        if !md.is_file() {
            continue;
        }
        let Some(meta) = read_meta(&path) else {
            continue;
        };
        let (Some(machine), Some(tool)) = (meta.get("machine"), meta.get("tool")) else {
            continue;
        };
        if machine.is_empty() || *machine == self_label {
            continue;
        }
        let kind = match tool.as_str() {
            "claude" => SourceKind::Claude,
            "opencode" => SourceKind::Opencode,
            _ => continue,
        };
        let id = format!("snap:{machine}:{tool}");
        let mtime = md
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let info = SourceInfo {
            id: id.clone(),
            kind,
            label: format!("{} · {}", machine, tool_label(kind)),
            file: path,
            size_bytes: md.len(),
            mtime_ms: mtime,
            is_self: false,
        };
        match best.get(&id) {
            Some(prev) if prev.mtime_ms >= info.mtime_ms => {}
            _ => {
                best.insert(id, info);
            }
        }
    }

    let mut out: Vec<SourceInfo> = best.into_values().collect();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

fn sqlerr(e: rusqlite::Error) -> String {
    e.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_bo_ky_tu_la() {
        assert_eq!(sanitize("DESKTOP-ABC"), "DESKTOP-ABC");
        assert_eq!(sanitize("long's PC"), "long_s_PC");
        assert_eq!(sanitize("a/b:c"), "a_b_c");
    }

    #[test]
    fn file_stem_on_dinh() {
        assert_eq!(
            format!("usage-{}-{}.db", sanitize("work"), sanitize("claude")),
            "usage-work-claude.db"
        );
    }
}
