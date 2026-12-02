//! Adapter Claude Code — port từ lib/claude.ts.
//!
//! Đọc transcript JSONL (~/.claude/projects/**.jsonl) và ép về schema bảng lớp
//! ZCode (session/model_usage/tool_usage). Cache bền vững trong
//! `data/claude-cache.sqlite` (đặt trong data_dir chuẩn OS): transcript là
//! append-only → mỗi lần chỉ đọc phần byte MỚI; trạng thái parse (read_pos,
//! carry) lưu bảng `parsed_file` → restart server không đọc lại toàn bộ.
//!
//! Vì rusqlite Connection không Sync, connection cache bền vững giữ trong
//! Arc<Mutex<Connection>> — sources.rs nhận đúng connection này mỗi lần gọi.

use crate::sources::{SourceInfo, SourceKind};
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

pub const CLAUDE_SOURCE_ID: &str = "claude-live";

/// Cache bền vững trong thư mục data chuẩn OS (bản TS dùng `process.cwd()/data`).
fn cache_file() -> PathBuf {
    crate::db::data_dir().join("claude-cache.sqlite")
}

const CACHE_SCHEMA: &str = r#"
-- bảng chính (viewer đọc bảng này)
CREATE TABLE IF NOT EXISTS session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE IF NOT EXISTS model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer);
CREATE TABLE IF NOT EXISTS tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);

-- bảng phụ: message đã parse, gắn với file nguồn
-- synced = 0 → message mới, chưa chép sang bảng chính
CREATE TABLE IF NOT EXISTS file_msg (
  src_path text, session_id text, message_id text, turn_id text, model_id text,
  started_at integer, tool_call_count integer,
  input_tokens integer, output_tokens integer, reasoning_tokens integer,
  cache_read integer, cache_write integer, synced integer not null default 0,
  PRIMARY KEY (src_path, message_id));
CREATE TABLE IF NOT EXISTS file_tool (
  src_path text, session_id text, turn_id text, tool_call_id text, tool_name text,
  started_at integer, synced integer not null default 0,
  PRIMARY KEY (src_path, turn_id, tool_call_id));

-- trạng thái parse từng file
CREATE TABLE IF NOT EXISTS parsed_file (
  path text primary key, session_id text, size integer, mtime_ms real,
  read_pos integer, carry blob, title text, first_user_title text, cwd text,
  created integer, updated integer);

CREATE INDEX IF NOT EXISTS mu_started_idx ON model_usage(started_at);
CREATE INDEX IF NOT EXISTS mu_session_idx ON model_usage(session_id);
CREATE INDEX IF NOT EXISTS tool_session_idx ON tool_usage(session_id);
CREATE INDEX IF NOT EXISTS fm_path_idx ON file_msg(src_path);
CREATE INDEX IF NOT EXISTS ft_path_idx ON file_tool(src_path);
"#;

/// Index phụ thêm sau migration (cột `synced` có thể chưa tồn tại ở cache cũ).
const SYNC_INDEXES: &str = r#"
CREATE INDEX IF NOT EXISTS fm_unsynced_idx ON file_msg(synced, src_path);
CREATE INDEX IF NOT EXISTS ft_unsynced_idx ON file_tool(synced, src_path);
"#;

fn sqlerr(e: rusqlite::Error) -> String {
    e.to_string()
}

fn claude_projects_dir() -> PathBuf {
    if let Some(custom) = std::env::var("CLAUDE_PROJECTS_DIR").ok().filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    first_existing_dir(vec![home.join(".claude").join("projects")])
}

fn first_existing_dir(paths: Vec<PathBuf>) -> PathBuf {
    for p in &paths {
        if p.is_dir() {
            return p.clone();
        }
    }
    paths.last().expect("candidates rỗng").clone()
}

/// JS mtimeMs: ms lẻ (fractional) → giữ f64 trọn vẹn.
fn mtime_ms(md: &std::fs::Metadata) -> f64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

struct ClaudeFile {
    file: String,
    mtime_ms: f64,
    size: i64,
}

fn list_claude_files() -> Vec<ClaudeFile> {
    let root = claude_projects_dir();
    let mut out: Vec<ClaudeFile> = Vec::new();
    let entries = match std::fs::read_dir(&root) {
        Ok(e) => e,
        Err(_) => return out,
    };
    for proj in entries.flatten() {
        let dir = proj.path();
        let is_dir = std::fs::metadata(&dir).map(|m| m.is_dir()).unwrap_or(false);
        if !is_dir {
            continue;
        }
        let files = match std::fs::read_dir(&dir) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for f in files.flatten() {
            let p = f.path();
            if !p.to_string_lossy().ends_with(".jsonl") {
                continue;
            }
            match std::fs::metadata(&p) {
                // file biến mất giữa lúc quét → bỏ qua
                Ok(md) => out.push(ClaudeFile {
                    file: p.to_string_lossy().into_owned(),
                    mtime_ms: mtime_ms(&md),
                    size: md.len() as i64,
                }),
                Err(_) => continue,
            }
        }
    }
    out
}

/* ---------- parse ---------- */

struct UsageRec {
    mid: String,
    started_at: i64,
    model: Option<String>,
    input: i64,
    output: i64,
    reasoning: i64,
    cache_read: i64,
    cache_write: i64,
    tools: Vec<(String, String)>,
}

struct Chunk {
    title: Option<String>,
    first_user_title: Option<String>,
    cwd: Option<String>,
    created: Option<i64>,
    updated: Option<i64>,
    usage: Vec<UsageRec>,
}

fn num(v: Option<&serde_json::Value>) -> i64 {
    match v.and_then(|x| x.as_f64()) {
        Some(f) if f.is_finite() => f as i64,
        _ => 0,
    }
}

fn parse_ts(iso: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

// shortcut: regex gốc `<(tag|…)[\s\S]*?</\1>` dùng backreference mà crate regex
// không hỗ trợ — scanner tay dưới đây khớp đúng ý định: với mỗi tag đã biết,
// thay `<tag…</tag>` (mốc đóng là `</tag>` đầu tiên gặp) bằng 1 khoảng trắng.
fn strip_ide_meta(text: &str) -> String {
    const TAGS: [&str; 5] = [
        "ide_selection",
        "ide_open",
        "system-reminder",
        "command-name",
        "local-command-stdout",
    ];
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0usize;
    'outer: while i < bytes.len() {
        if bytes[i] == b'<' {
            for tag in TAGS {
                if let Some(after) = text[i + 1..].strip_prefix(tag) {
                    let close = format!("</{tag}>");
                    if let Some(pos) = after.find(&close) {
                        i += 1 + tag.len() + pos + close.len();
                        out.push(' ');
                        continue 'outer;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().expect("vị trí byte hợp lệ");
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn first_user_text(d: &serde_json::Value) -> Option<String> {
    let m = d.get("message")?;
    let content = m.get("content")?;
    let text: &str = if let Some(s) = content.as_str() {
        s
    } else if let Some(arr) = content.as_array() {
        arr.iter()
            .find(|c| c.get("type").and_then(|v| v.as_str()) == Some("text"))
            .and_then(|c| c.get("text"))
            .and_then(|v| v.as_str())?
    } else {
        return None;
    };
    // bỏ phần meta IDE-selection/heading tag phổ biến trong log claude
    let trimmed = strip_ide_meta(text).trim().to_string();
    if trimmed.is_empty() || trimmed.starts_with('<') {
        return None;
    }
    Some(trimmed.chars().take(120).collect())
}

/// Parse các dòng đã lọc của 1 chunk byte.
/// Giữ bản CUỐI của mỗi message trong chunk (streaming ghi lại nhiều lần).
fn parse_chunk(lines: &[String]) -> Chunk {
    let mut chunk = Chunk {
        title: None,
        first_user_title: None,
        cwd: None,
        created: None,
        updated: None,
        usage: Vec::new(),
    };
    let mut by_mid: HashMap<String, UsageRec> = HashMap::new();

    for line in lines {
        let d: serde_json::Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue, // dòng hỏng giữa chừng khi đang ghi
        };

        let ts = d.get("timestamp").and_then(|v| v.as_str()).and_then(parse_ts);
        if let Some(ts) = ts {
            if chunk.created.map_or(true, |c| ts < c) {
                chunk.created = Some(ts);
            }
            if chunk.updated.map_or(true, |u| ts > u) {
                chunk.updated = Some(ts);
            }
        }
        if chunk.cwd.is_none() {
            if let Some(c) = d.get("cwd").and_then(|v| v.as_str()) {
                chunk.cwd = Some(c.to_string());
            }
        }

        match d.get("type").and_then(|v| v.as_str()) {
            Some("ai-title") => {
                if let Some(t) = d.get("aiTitle").and_then(|v| v.as_str()) {
                    chunk.title = Some(t.to_string());
                }
                continue;
            }
            Some("user") => {
                if d.get("isMeta").and_then(|v| v.as_bool()).unwrap_or(false) {
                    continue;
                }
                if chunk.first_user_title.is_none() {
                    chunk.first_user_title = first_user_text(&d);
                }
                continue;
            }
            Some("assistant") => {}
            _ => continue,
        }

        let m = match d.get("message") {
            Some(m) if m.is_object() => m,
            _ => continue,
        };
        let mid = match m.get("id").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => continue,
        };
        let usage = m.get("usage");
        let mut tools: Vec<(String, String)> = Vec::new();
        if let Some(content) = m.get("content").and_then(|v| v.as_array()) {
            for c in content {
                if c.get("type").and_then(|v| v.as_str()) != Some("tool_use") {
                    continue;
                }
                if let Some(name) = c.get("name").and_then(|v| v.as_str()) {
                    let id = c
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                        .unwrap_or_else(|| format!("t{}", tools.len()));
                    tools.push((id, name.to_string()));
                }
            }
        }

        by_mid.insert(
            mid.clone(),
            UsageRec {
                mid,
                started_at: ts.unwrap_or(0),
                model: m.get("model").and_then(|v| v.as_str()).map(String::from),
                input: num(usage.and_then(|u| u.get("input_tokens"))),
                output: num(usage.and_then(|u| u.get("output_tokens"))),
                reasoning: num(usage.and_then(|u| u.get("reasoning_tokens"))),
                cache_read: num(usage.and_then(|u| u.get("cache_read_input_tokens"))),
                cache_write: num(usage.and_then(|u| u.get("cache_creation_input_tokens"))),
                tools,
            },
        );
    }

    chunk.usage = by_mid.into_values().collect();
    chunk
}

/// Trạng thái parse đã lưu của 1 file.
#[derive(Clone)]
struct FileState {
    read_pos: i64,
    carry: Vec<u8>,
    title: Option<String>,
    first_user_title: Option<String>,
    cwd: Option<String>,
    created: Option<i64>,
    updated: Option<i64>,
}

struct FileRow {
    path: String,
    session_id: String,
    size: i64,
    mtime_ms: f64,
    read_pos: i64,
    carry: Option<Vec<u8>>,
    title: Option<String>,
    first_user_title: Option<String>,
    cwd: Option<String>,
    created: Option<i64>,
    updated: Option<i64>,
}

fn row_to_state(row: Option<&FileRow>) -> FileState {
    match row {
        None => FileState {
            read_pos: 0,
            carry: Vec::new(),
            title: None,
            first_user_title: None,
            cwd: None,
            created: None,
            updated: None,
        },
        Some(r) => FileState {
            read_pos: r.read_pos,
            carry: r.carry.clone().unwrap_or_default(),
            title: r.title.clone(),
            first_user_title: r.first_user_title.clone(),
            cwd: r.cwd.clone(),
            created: r.created,
            updated: r.updated,
        },
    }
}

/// Byte nào chứa chuỗi type cần parse mới đáng decode (tránh tạo string thừa).
fn hay_has(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Đọc phần byte MỚI của file (append-only) → trả chunk đã parse + trạng thái mới.
fn read_new_bytes(
    file: &str,
    size: i64,
    mut next: FileState,
) -> Result<(Chunk, FileState, bool), String> {
    let mut truncated = false;

    // file bị truncate / ghi lại → đọc lại từ đầu
    if size < next.read_pos {
        truncated = true;
        next.read_pos = 0;
        next.carry = Vec::new();
    }
    if size == next.read_pos {
        return Ok((parse_chunk(&[]), next, truncated));
    }

    let mut all = std::mem::take(&mut next.carry);
    if next.read_pos == 0 && all.is_empty() {
        // lần đầu: đọc cả file nhanh hơn đọc từng khúc
        all = std::fs::read(file).map_err(|e| format!("Lỗi đọc file Claude {file}: {e}"))?;
        next.read_pos = all.len() as i64;
    } else {
        let mut f = std::fs::File::open(file)
            .map_err(|e| format!("Lỗi mở file Claude {file}: {e}"))?;
        f.seek(SeekFrom::Start(next.read_pos as u64))
            .map_err(|e| format!("Lỗi seek file Claude {file}: {e}"))?;
        let want = (size - next.read_pos) as usize;
        let mut consumed = 0usize;
        while consumed < want {
            let cap = usize::min(want - consumed, 4 << 20);
            let start = all.len();
            all.resize(start + cap, 0);
            match f.read(&mut all[start..]) {
                Ok(0) => {
                    all.truncate(start);
                    break;
                }
                Ok(n) => {
                    all.truncate(start + n);
                    consumed += n;
                }
                Err(e) => return Err(format!("Lỗi đọc file Claude {file}: {e}")),
            }
        }
        next.read_pos += consumed as i64;
    }

    let nl = all.iter().rposition(|&b| b == b'\n');
    let Some(nl) = nl else {
        // chưa có dòng hoàn chỉnh nào → giữ lại byte cho lần sau
        next.carry = all;
        return Ok((parse_chunk(&[]), next, truncated));
    };
    let complete = &all[..nl + 1];
    next.carry = all[nl + 1..].to_vec();

    // Chỉ decode dòng thực sự cần: dòng nào chứa "type":"assistant|ai-title|user"
    // mới decode (so khớp byte, không tạo string cho dòng khác).
    let mut lines: Vec<String> = Vec::new();
    {
        let mut start = 0usize;
        while start <= complete.len() {
            let end = complete[start..]
                .iter()
                .position(|&b| b == b'\n')
                .map(|p| start + p);
            let seg = &complete[start..end.unwrap_or(complete.len())];
            if !seg.is_empty()
                && (hay_has(seg, b"\"type\":\"assistant\"")
                    || hay_has(seg, b"\"type\":\"ai-title\"")
                    || hay_has(seg, b"\"type\":\"user\""))
            {
                lines.push(String::from_utf8_lossy(seg).into_owned());
            }
            match end {
                Some(e) => start = e + 1,
                None => break,
            }
        }
    }

    let chunk = parse_chunk(&lines);

    // gộp metadata chunk mới vào trạng thái (giữ giá trị cũ nếu chunk mới không có)
    if chunk.title.is_some() {
        next.title = chunk.title.clone();
    }
    if next.first_user_title.is_none() {
        next.first_user_title = chunk.first_user_title.clone();
    }
    if chunk.cwd.is_some() {
        next.cwd = chunk.cwd.clone();
    }
    if chunk.created.is_some() {
        next.created = match next.created {
            None => chunk.created,
            Some(a) => Some(a.min(chunk.created.unwrap_or(a))),
        };
    }
    if chunk.updated.is_some() {
        next.updated = match next.updated {
            None => chunk.updated,
            Some(a) => Some(a.max(chunk.updated.unwrap_or(a))),
        };
    }

    Ok((chunk, next, truncated))
}

/* ---------- cache DB ---------- */

fn has_column(conn: &rusqlite::Connection, table: &str, col: &str) -> bool {
    conn.prepare(&format!("PRAGMA table_info({table})"))
        .ok()
        .and_then(|mut st| {
            st.query_map([], |r| r.get::<_, String>(1))
                .ok()
                .map(|rows| rows.flatten().any(|name| name == col))
        })
        .unwrap_or(false)
}

/// Connection cache bền vững: mở đúng 1 lần cho cả tiến trình.
fn cached_conn() -> Result<Arc<Mutex<rusqlite::Connection>>, String> {
    static CONN: OnceLock<Result<Arc<Mutex<rusqlite::Connection>>, String>> = OnceLock::new();
    CONN.get_or_init(|| {
        let file = cache_file();
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục data: {e}"))?;
        }
        let conn = rusqlite::Connection::open(&file)
            .map_err(|e| format!("Không mở được cache Claude: {e}"))?;
        conn.execute_batch(CACHE_SCHEMA).map_err(sqlerr)?;

        // migration: cache tạo ở bản cũ chưa có cột `synced` → thêm và đánh dấu
        // toàn bộ message là đã sync (bảng chính đã có chúng rồi).
        for t in ["file_msg", "file_tool"] {
            if !has_column(&conn, t, "synced") {
                conn.execute_batch(&format!(
                    "ALTER TABLE {t} ADD COLUMN synced integer NOT NULL DEFAULT 1"
                ))
                .map_err(sqlerr)?;
            }
        }

        conn.execute_batch(SYNC_INDEXES).map_err(sqlerr)?;
        Ok(Arc::new(Mutex::new(conn)))
    })
    .clone()
}

/**
 * Chép message MỚI (synced = 0) của file chủ sang bảng chính.
 *
 * Cờ `synced` tránh phải so khớp từng dòng với bảng chính (NOT EXISTS trên
 * `model_usage.id` không có index → O(n²)).
 * `full=true` dùng khi file bị truncate → xoá hẳn rồi chép lại từ đầu.
 */
fn rebuild_session(
    conn: &rusqlite::Connection,
    session_id: &str,
    owner_path: &str,
    full: bool,
) -> Result<(), String> {
    if full {
        conn.execute(
            "DELETE FROM model_usage WHERE session_id = ?1",
            params![session_id],
        )
        .map_err(sqlerr)?;
        conn.execute(
            "DELETE FROM tool_usage WHERE session_id = ?1",
            params![session_id],
        )
        .map_err(sqlerr)?;
        conn.execute(
            "UPDATE file_msg SET synced = 0 WHERE src_path = ?1",
            params![owner_path],
        )
        .map_err(sqlerr)?;
        conn.execute(
            "UPDATE file_tool SET synced = 0 WHERE src_path = ?1",
            params![owner_path],
        )
        .map_err(sqlerr)?;
    }

    let owner: Option<(Option<String>, Option<String>, Option<String>, Option<i64>, Option<i64>)> =
        conn.query_row(
            "SELECT title, first_user_title, cwd, created, updated FROM parsed_file WHERE path = ?1",
            params![owner_path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .ok();
    let Some((title, first_user_title, cwd, created, updated)) = owner else {
        conn.execute("DELETE FROM session WHERE id = ?1", params![session_id])
            .map_err(sqlerr)?;
        return Ok(());
    };

    conn.execute(
        "INSERT OR REPLACE INTO session
         (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
         VALUES (?1, NULL, ?2, ?3, ?4, ?5, NULL, 'interactive')",
        params![
            session_id,
            cwd,
            title.or(first_user_title),
            created.unwrap_or(0),
            updated.unwrap_or(0)
        ],
    )
    .map_err(sqlerr)?;

    // Claude: input_tokens = CHỈ token mới (tách riêng cache_read/cache_creation).
    // ZCode: input_tokens = TỔNG context gửi đi (bao gồm cả cache).
    // → chuẩn hoá: zc_input = claude_in + cacheR + cacheW để công thức
    //   "fresh = input − cacheRead" giữ nguyên.
    conn.execute(
        "INSERT OR REPLACE INTO model_usage
         (id, session_id, turn_id, query_source, provider_id, model_id, agent, task_type, status,
          started_at, completed_at, tool_call_count, input_tokens, output_tokens, reasoning_tokens,
          cache_read_input_tokens, cache_creation_input_tokens)
         SELECT ?1 || ':' || m.message_id, ?2, m.message_id, 'main_turn', NULL, m.model_id, NULL, 'interactive',
                'completed', m.started_at, m.started_at, m.tool_call_count,
                m.input_tokens + m.cache_read + m.cache_write, m.output_tokens, m.reasoning_tokens,
                m.cache_read, m.cache_write
         FROM file_msg m
         WHERE m.src_path = ?3 AND m.synced = 0",
        params![session_id, session_id, owner_path],
    )
    .map_err(sqlerr)?;

    conn.execute(
        "INSERT OR REPLACE INTO tool_usage
         (id, session_id, turn_id, tool_call_id, tool_name, status, started_at, duration_ms, output_bytes)
         SELECT ?1 || ':' || t.turn_id || ':' || t.tool_call_id, ?2, t.turn_id, t.tool_call_id, t.tool_name,
                'completed', t.started_at, 0, 0
         FROM file_tool t
         WHERE t.src_path = ?3 AND t.synced = 0",
        params![session_id, session_id, owner_path],
    )
    .map_err(sqlerr)?;

    conn.execute(
        "UPDATE file_msg SET synced = 1 WHERE src_path = ?1 AND synced = 0",
        params![owner_path],
    )
    .map_err(sqlerr)?;
    conn.execute(
        "UPDATE file_tool SET synced = 1 WHERE src_path = ?1 AND synced = 0",
        params![owner_path],
    )
    .map_err(sqlerr)?;
    Ok(())
}

/// Đồng bộ cache với trạng thái đĩa hiện tại:
/// file không đổi → bỏ qua; file đổi → đọc byte mới; nhiều file cùng session →
/// file MỚI NHẤT là chủ; file bị xoá → dọn dữ liệu.
fn sync_cache(conn: &mut rusqlite::Connection, files: &[ClaudeFile]) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(sqlerr)?;

    let mut known: HashMap<String, FileRow> = HashMap::new();
    {
        let mut st = tx.prepare("SELECT * FROM parsed_file").map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok(FileRow {
                    path: r.get(0)?,
                    session_id: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    size: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                    mtime_ms: r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
                    read_pos: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    carry: r.get(5)?,
                    title: r.get(6)?,
                    first_user_title: r.get(7)?,
                    cwd: r.get(8)?,
                    created: r.get(9)?,
                    updated: r.get(10)?,
                })
            })
            .map_err(sqlerr)?;
        for row in rows {
            let row = row.map_err(sqlerr)?;
            known.insert(row.path.clone(), row);
        }
    }

    // mới nhất trước → session trùng sẽ do file mới hơn làm chủ
    let mut sorted: Vec<&ClaudeFile> = files.iter().collect();
    sorted.sort_by(|a, b| {
        b.mtime_ms
            .partial_cmp(&a.mtime_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut owner: HashMap<String, String> = HashMap::new(); // sessionId → path chủ
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut touched_sessions: HashSet<String> = HashSet::new();
    let mut truncated_sessions: HashSet<String> = HashSet::new();

    for f in &sorted {
        seen_paths.insert(f.file.clone());
        let session_id = Path::new(&f.file)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        if !owner.contains_key(&session_id) {
            owner.insert(session_id.clone(), f.file.clone());
        }

        let prev = known.get(&f.file);
        let unchanged = prev.map_or(false, |p| p.size == f.size && p.mtime_ms == f.mtime_ms);
        if unchanged {
            continue;
        }

        let state = row_to_state(prev);
        let (chunk, next, truncated) = read_new_bytes(&f.file, f.size, state)?;

        if truncated {
            // file bị ghi lại → xoá dữ liệu cũ của file này rồi nạp lại
            tx.execute(
                "DELETE FROM file_msg WHERE src_path = ?1",
                params![f.file.as_str()],
            )
            .map_err(sqlerr)?;
            tx.execute(
                "DELETE FROM file_tool WHERE src_path = ?1",
                params![f.file.as_str()],
            )
            .map_err(sqlerr)?;
            truncated_sessions.insert(session_id.clone());
        }

        for rec in &chunk.usage {
            // synced = 0 → message mới, chưa chép sang bảng chính.
            // Streaming ghi lại cùng message id nhiều lần → REPLACE giữ bản cuối
            // (bản sau có usage đầy đủ hơn). Nhưng nếu message đã synced=1 thì
            // REPLACE sẽ reset cờ → message cần chép lại (đúng, vì usage đổi).
            tx.execute(
                "INSERT OR REPLACE INTO file_msg
                 (src_path, session_id, message_id, turn_id, model_id, started_at, tool_call_count,
                  input_tokens, output_tokens, reasoning_tokens, cache_read, cache_write, synced)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0)",
                params![
                    f.file.as_str(),
                    session_id.as_str(),
                    rec.mid.as_str(),
                    rec.mid.as_str(),
                    rec.model.as_deref(),
                    rec.started_at,
                    rec.tools.len() as i64,
                    rec.input,
                    rec.output,
                    rec.reasoning,
                    rec.cache_read,
                    rec.cache_write
                ],
            )
            .map_err(sqlerr)?;
            for (tid, tname) in &rec.tools {
                tx.execute(
                    "INSERT OR REPLACE INTO file_tool
                     (src_path, session_id, turn_id, tool_call_id, tool_name, started_at, synced)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
                    params![
                        f.file.as_str(),
                        session_id.as_str(),
                        rec.mid.as_str(),
                        tid.as_str(),
                        tname.as_str(),
                        rec.started_at
                    ],
                )
                .map_err(sqlerr)?;
            }
        }

        tx.execute(
            "INSERT OR REPLACE INTO parsed_file
             (path, session_id, size, mtime_ms, read_pos, carry, title, first_user_title, cwd, created, updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                f.file.as_str(),
                session_id.as_str(),
                f.size,
                f.mtime_ms,
                next.read_pos,
                if next.carry.is_empty() { None } else { Some(next.carry.as_slice()) },
                next.title.as_deref(),
                next.first_user_title.as_deref(),
                next.cwd.as_deref(),
                next.created,
                next.updated
            ],
        )
        .map_err(sqlerr)?;

        touched_sessions.insert(session_id);
    }

    // dọn file đã bị xoá khỏi đĩa
    for (p, row) in &known {
        if seen_paths.contains(p) {
            continue;
        }
        tx.execute("DELETE FROM file_msg WHERE src_path = ?1", params![p.as_str()])
            .map_err(sqlerr)?;
        tx.execute("DELETE FROM file_tool WHERE src_path = ?1", params![p.as_str()])
            .map_err(sqlerr)?;
        tx.execute("DELETE FROM parsed_file WHERE path = ?1", params![p.as_str()])
            .map_err(sqlerr)?;
        touched_sessions.insert(row.session_id.clone());
    }

    // dựng lại bảng chính cho các session bị đụng
    for session_id in &touched_sessions {
        match owner.get(session_id) {
            Some(owner_path) => {
                rebuild_session(
                    &tx,
                    session_id,
                    owner_path,
                    truncated_sessions.contains(session_id),
                )?;
            }
            None => {
                // không còn file nào giữ phiên này → xoá hẳn
                tx.execute(
                    "DELETE FROM model_usage WHERE session_id = ?1",
                    params![session_id.as_str()],
                )
                .map_err(sqlerr)?;
                tx.execute(
                    "DELETE FROM tool_usage WHERE session_id = ?1",
                    params![session_id.as_str()],
                )
                .map_err(sqlerr)?;
                tx.execute(
                    "DELETE FROM session WHERE id = ?1",
                    params![session_id.as_str()],
                )
                .map_err(sqlerr)?;
            }
        }
    }

    tx.commit().map_err(sqlerr)
}

/* ---------- cache theo mtime + size (Claude Code ghi file liên tục) ---------- */

/// fingerprint: path → "mtimeMs:size"
fn fingerprint(files: &[ClaudeFile]) -> HashMap<String, String> {
    files
        .iter()
        .map(|f| (f.file.clone(), format!("{}:{}", f.mtime_ms, f.size)))
        .collect()
}

fn same_fingerprint(a: &HashMap<String, String>, b: &HashMap<String, String>) -> bool {
    a.len() == b.len() && a.iter().all(|(k, v)| b.get(k) == Some(v))
}

fn cache_slot() -> &'static Mutex<Option<HashMap<String, String>>> {
    static CACHE: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// đang có 1 lần sync nền đã hẹn → không hẹn thêm (dedupe).
static SYNC_SCHEDULED: AtomicBool = AtomicBool::new(false);

pub fn claude_source_info() -> Option<SourceInfo> {
    let files = list_claude_files();
    if files.is_empty() {
        return None;
    }
    Some(SourceInfo {
        id: CLAUDE_SOURCE_ID.to_string(),
        kind: SourceKind::Claude,
        label: "Claude Code".to_string(),
        file: claude_projects_dir(),
        size_bytes: files.iter().map(|f| f.size as u64).sum(),
        mtime_ms: files
            .iter()
            .map(|f| f.mtime_ms)
            .fold(f64::NEG_INFINITY, f64::max),
        is_self: true,
    })
}

pub fn open_claude_db() -> Result<Arc<Mutex<rusqlite::Connection>>, String> {
    let conn_arc = cached_conn()?;
    let files = list_claude_files();
    let fp = fingerprint(&files);

    let mut guard = cache_slot().lock().unwrap();
    let have_cache = guard.is_some();
    if let Some(cached) = guard.as_ref() {
        if same_fingerprint(cached, &fp) {
            return Ok(conn_arc);
        }
    }

    // Stale-while-revalidate: file jsonl vừa đổi (Claude Code đang chạy) → nếu
    // sync ngay thì mọi API khác phải xếp hàng sau (sync chặn thread).
    // Trả DB cũ (lệch vài chục ms, không ai thấy) và sync ở tick sau.
    //
    // Dedupe: nhiều route gọi cùng lúc (dashboard gọi /api/sessions + /api/daily)
    // → chỉ hẹn MỘT lần sync, không sync song song.
    if have_cache {
        if !SYNC_SCHEDULED.swap(true, Ordering::SeqCst) {
            let conn_bg = conn_arc.clone();
            std::thread::spawn(move || {
                SYNC_SCHEDULED.store(false, Ordering::SeqCst);
                let f2 = list_claude_files();
                let fp2 = fingerprint(&f2);
                let mut g = cache_slot().lock().unwrap();
                let stale = match g.as_ref() {
                    Some(cached) => !same_fingerprint(cached, &fp2),
                    None => false,
                };
                if stale {
                    let mut conn = conn_bg.lock().unwrap();
                    match sync_cache(&mut conn, &f2) {
                        Ok(()) => {
                            if let Some(cached) = g.as_mut() {
                                *cached = fp2;
                            }
                        }
                        // sync lỗi → giữ fingerprint cũ, lần gọi sau sẽ hẹn lại
                        Err(e) => eprintln!("[zuv] sync cache Claude lỗi: {e}"),
                    }
                }
            });
        }
        return Ok(conn_arc);
    }

    // lần đầu: sync đồng bộ trước khi trả DB
    {
        let mut conn = conn_arc.lock().unwrap();
        sync_cache(&mut conn, &files)?;
    }
    *guard = Some(fp);
    Ok(conn_arc)
}
