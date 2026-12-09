//! Nguồn dữ liệu — port từ lib/sources.ts. Claude/OpenCode adapter do module riêng cung cấp;
//! connection cache theo source id (Arc<Mutex<Connection>> — rusqlite không Sync).

use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Live,
    Claude,
    Opencode,
    Declarative,
}

#[derive(Clone, Serialize)]
pub struct SourceInfo {
    pub id: String,
    pub kind: SourceKind,
    /// Nhãn hiển thị (nhãn máy / Claude Code)
    pub label: String,
    #[serde(skip)]
    pub file: PathBuf,
    #[serde(rename = "sizeBytes")]
    pub size_bytes: u64,
    #[serde(rename = "mtimeMs")]
    pub mtime_ms: f64,
    /// Nguồn thuộc máy hiện tại
    #[serde(rename = "isSelf")]
    pub is_self: bool,
}

/// Liệt kê nguồn của máy: Claude Code (jsonl) + OpenCode (sqlite), cộng các
/// snapshot usage của máy khác trong `ZUV_SYNC_DIR` (nếu có).
pub fn list_sources() -> Vec<SourceInfo> {
    let mut out = Vec::new();
    if let Some(s) = crate::claude::claude_source_info() {
        out.push(s);
    }
    if let Some(s) = crate::opencode::opencode_source_info() {
        out.push(s);
    }
    out.extend(crate::sync::list_snapshots());
    // Adapter khai báo: auto-detect theo file/glob trong ~/.config/.../adapters.
    for s in crate::declarative::detected() {
        if !out.iter().any(|x| x.id == s.id) {
            out.push(s);
        }
    }
    out
}

pub fn find_source(id: &str) -> Option<SourceInfo> {
    list_sources().into_iter().find(|s| s.id == id)
}

fn pool() -> &'static Mutex<HashMap<String, (f64, Arc<Mutex<rusqlite::Connection>>)>> {
    static POOL: OnceLock<Mutex<HashMap<String, (f64, Arc<Mutex<rusqlite::Connection>>)>>> =
        OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Mở connection (cache theo source id). Err = message tiếng Việt giống bản TS.
pub fn open_source(id: &str) -> Result<Arc<Mutex<rusqlite::Connection>>, String> {
    // Claude: mở QUA open_claude_db() mỗi lần — nó tự sync theo fingerprint jsonl
    // (cache bền vững trong data_dir, giữ 1 connection duy nhất).
    if id == crate::claude::CLAUDE_SOURCE_ID {
        if crate::claude::claude_source_info().is_none() {
            return Err("Máy này không có lịch sử Claude Code (~/.claude/projects)".to_string());
        }
        return crate::claude::open_claude_db();
    }

    // OpenCode: rebuild in-memory khi DB/WAL đổi — open_opencode_db tự đóng cache cũ.
    if id == crate::opencode::OPENCODE_SOURCE_ID {
        if crate::opencode::opencode_source_info().is_none() {
            return Err(
                "Máy này không có dữ liệu OpenCode (~/.local/share/opencode/opencode.db)".to_string(),
            );
        }
        return crate::opencode::open_opencode_db();
    }

    // Adapter khai báo (config JSON) → dựng canonical schema in-memory.
    if crate::declarative::has(id) {
        return crate::declarative::open(id);
    }

    let cached = pool().lock().unwrap().get(id).cloned();
    if let Some((mtime, c)) = cached {
        // Snapshot trong thư mục sync bị máy kia ghi đè → mtime đổi → mở lại.
        let src = find_source(id);
        if let Some(src) = src {
            if (mtime - src.mtime_ms).abs() < 0.5 {
                return Ok(c);
            }
        } else {
            return Ok(c);
        }
    }

    let src = find_source(id).ok_or_else(|| format!("Không tìm thấy nguồn dữ liệu: {id}"))?;
    let conn = crate::db::open_readonly(&src.file)
        .map_err(|e| e.to_string())?;
    // file phải là DB ZCode hợp lệ
    if conn
        .query_row("SELECT count(*) FROM session", [], |r| r.get::<_, i64>(0))
        .is_err()
    {
        return Err(format!("File không phải DB ZCode hợp lệ: {}", src.file.display()));
    }
    let arc = Arc::new(Mutex::new(conn));
    pool()
        .lock()
        .unwrap()
        .insert(id.to_string(), (src.mtime_ms, arc.clone()));
    Ok(arc)
}
