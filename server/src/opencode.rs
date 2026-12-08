//! Adapter OpenCode — port từ lib/opencode.ts.
//!
//! Đọc DB SQLite của OpenCode (~/.local/share/opencode/opencode.db) và ép về
//! schema bảng lớp ZCode (session/model_usage/tool_usage + message/part) thành
//! sqlite in-memory → dùng lại mọi SQL của viewer không sửa. OpenCode CLI và
//! app desktop dùng chung 1 DB này trên cùng máy.

use crate::sources::{SourceInfo, SourceKind};
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

pub const OPENCODE_SOURCE_ID: &str = "opencode-live";

const OPENCODE_TABLE_DDL: &str = r#"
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
CREATE TABLE message (
  id text primary key, session_id text, sequence integer, data text);
CREATE TABLE part (
  id text primary key, message_id text, session_id text, sequence integer, data text);
CREATE INDEX mu_session_idx ON model_usage(session_id);
CREATE INDEX tool_session_idx ON tool_usage(session_id);
CREATE INDEX message_session_idx ON message(session_id);
CREATE INDEX part_session_idx ON part(session_id);
"#;

pub fn opencode_db_path() -> PathBuf {
    if let Some(custom) = std::env::var("OPENCODE_DB_PATH").ok().filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db")
}

/// JS mtimeMs: ms lẻ (fractional) → giữ f64 trọn vẹn.
fn mtime_ms(md: &std::fs::Metadata) -> f64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn stat_files(file: &Path) -> Vec<std::fs::Metadata> {
    let mut out = Vec::new();
    // KHÔNG gồm -shm: đó chỉ là shared-memory index, mtime của nó đổi mỗi lần
    // có reader → fingerprint luôn khác → rebuild DB vô ích dù dữ liệu không đổi.
    let wal = PathBuf::from(format!("{}-wal", file.to_string_lossy()));
    for f in [file.to_path_buf(), wal] {
        if let Ok(md) = std::fs::metadata(&f) {
            out.push(md);
        }
    }
    out
}

fn fingerprint(file: &Path) -> String {
    stat_files(file)
        .iter()
        .map(|md| format!("{}:{}", mtime_ms(md), md.len()))
        .collect::<Vec<_>>()
        .join("|")
}

fn sqlerr(e: rusqlite::Error) -> String {
    e.to_string()
}

/// Số cột: đọc qua f64 để không vỡ khi OpenCode lưu REAL (n() của bản TS).
fn ri(r: &rusqlite::Row<'_>, i: usize) -> i64 {
    r.get::<_, Option<f64>>(i).ok().flatten().map(|f| f as i64).unwrap_or(0)
}

fn ro(r: &rusqlite::Row<'_>, i: usize) -> Option<i64> {
    r.get::<_, Option<f64>>(i).ok().flatten().map(|f| f as i64)
}

fn rstr(r: &rusqlite::Row<'_>, i: usize) -> Option<String> {
    r.get::<_, Option<String>>(i).ok().flatten()
}

/// n(v) của bản TS: số hữu hạn hoặc 0.
fn n(v: Option<&Value>) -> i64 {
    match v.and_then(|x| x.as_f64()) {
        Some(f) if f.is_finite() => f as i64,
        _ => 0,
    }
}

/// s(v) của bản TS.
fn s(v: Option<&Value>) -> Option<String> {
    v.and_then(|x| x.as_str()).map(String::from)
}

struct OcUsageRow {
    id: String,
    session_id: String,
    turn_id: String,
    provider_id: Option<String>,
    model_id: Option<String>,
    agent: Option<String>,
    task_type: String,
    status: String,
    started_at: i64,
    completed_at: Option<i64>,
    input: i64,
    output: i64,
    reasoning: i64,
    cache_read: i64,
    cache_write: i64,
}

struct OcToolRow {
    id: String,
    session_id: String,
    turn_id: Option<String>,
    call_id: String,
    name: String,
    status: String,
    started_at: i64,
    duration_ms: i64,
    output_bytes: i64,
}

/// OpenCode 2 (runtime v2) ghi hội thoại vào các bảng MỚI `session_v2` /
/// `session_message` / `session_part` trong CÙNG file opencode.db. Các bảng
/// `session` / `message` / `part` chỉ còn là dữ liệu v1 cũ (v2 đã migrate hết
/// sang bảng mới). Nếu có dữ liệu v2 thì đọc v2, nếu không mới quay về v1.
fn has_v2(src: &rusqlite::Connection) -> bool {
    let exists: i64 = src
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
              WHERE type='table' AND name IN ('session_v2','session_message','session_part')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if exists < 3 {
        return false;
    }
    src.query_row("SELECT COUNT(*) FROM session_message", [], |r| {
        r.get::<_, i64>(0)
    })
    .unwrap_or(0)
        > 0
}

/// v2 lưu kết quả tool trong `state.content[]` (mảng text) thay vì `state.output`.
fn v2_tool_output(state: Option<&Value>) -> String {
    if let Some(out) = state.and_then(|s| s.get("output")).and_then(|v| v.as_str()) {
        return out.to_string();
    }
    let mut buf = String::new();
    if let Some(items) = state.and_then(|s| s.get("content")).and_then(|v| v.as_array()) {
        for it in items {
            if let Some(t) = it.get("text").and_then(|v| v.as_str()) {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(t);
            }
        }
    }
    buf
}

/// Ép schema v2 (session_v2/session_message/session_part) về schema ZCode in-memory.
#[allow(clippy::too_many_arguments)]
fn ingest_v2(
    src: &rusqlite::Connection,
    tx: &rusqlite::Transaction<'_>,
    session_parent: &mut HashMap<String, Option<String>>,
    usage_rows: &mut Vec<OcUsageRow>,
    tool_rows: &mut Vec<OcToolRow>,
    turn_by_message: &mut HashMap<String, Option<String>>,
    tool_count_by_message: &mut HashMap<String, i64>,
    first_part_by_message: &mut HashMap<String, i64>,
) -> Result<(), String> {
    // session_v2 → session
    {
        let mut st = src
            .prepare(
                "SELECT id, parent_id, directory, title, time_created, time_updated, time_archived
                 FROM session_v2",
            )
            .map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok((rstr(r, 0), rstr(r, 1), rstr(r, 2), rstr(r, 3), ri(r, 4), ri(r, 5), ro(r, 6)))
            })
            .map_err(sqlerr)?;
        for row in rows {
            let (id, parent_id, directory, title, created, updated, archived) =
                row.map_err(sqlerr)?;
            let session_id = id.unwrap_or_default();
            let task_type = if parent_id
                .as_deref()
                .map_or(false, |p| p != session_id)
            {
                "subagent_child"
            } else {
                "interactive"
            };
            tx.execute(
                "INSERT OR REPLACE INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    session_id.as_str(),
                    parent_id.as_deref(),
                    directory.as_deref(),
                    title.as_deref(),
                    created,
                    updated,
                    archived,
                    task_type
                ],
            )
            .map_err(sqlerr)?;
            session_parent.insert(session_id, parent_id);
        }
    }

    // session_message → message (+ model_usage cho assistant)
    let mut last_user_by_session: HashMap<String, String> = HashMap::new();
    {
        let mut st = src
            .prepare(
                "SELECT id, session_id, type, seq, time_created, data
                 FROM session_message ORDER BY session_id, seq, id",
            )
            .map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    rstr(r, 0),
                    rstr(r, 1),
                    rstr(r, 2),
                    ri(r, 3),
                    ri(r, 4),
                    rstr(r, 5).unwrap_or_default(),
                ))
            })
            .map_err(sqlerr)?;
        for row in rows {
            let (id, session_id, ty, seq, time_created, data_raw) = row.map_err(sqlerr)?;
            let id = id.unwrap_or_default();
            let session_id = session_id.unwrap_or_default();
            let ty = ty.unwrap_or_default();
            // compaction/idle/model-switched/synthetic/system là timeline event, không phải chat
            let role = match ty.as_str() {
                "user" => "user",
                "assistant" => "assistant",
                _ => continue,
            };
            let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);
            let time = data.get("time");
            let created = match n(time.and_then(|t| t.get("created"))) {
                0 => time_created,
                c => c,
            };
            // v2: model nằm ở data.model {id, providerID}; v1 cũ ở data.modelID
            let model_id = s(data.get("model").and_then(|m| m.get("id")))
                .or_else(|| s(data.get("model").and_then(|m| m.get("modelID"))))
                .or_else(|| s(data.get("modelID")));
            let provider_id = s(data.get("model").and_then(|m| m.get("providerID")))
                .or_else(|| s(data.get("providerID")));

            // v2 không có parentID: turn = message user gần nhất cùng session
            let turn_id = if role == "user" {
                last_user_by_session.insert(session_id.clone(), id.clone());
                id.clone()
            } else {
                last_user_by_session
                    .get(&session_id)
                    .cloned()
                    .unwrap_or_else(|| id.clone())
            };

            let mut msg_obj = serde_json::Map::new();
            msg_obj.insert("role".into(), json!(role));
            msg_obj.insert("time".into(), json!({ "created": created }));
            msg_obj.insert("modelId".into(), json!(model_id));
            tx.execute(
                "INSERT OR REPLACE INTO message (id, session_id, sequence, data) VALUES (?1, ?2, ?3, ?4)",
                params![
                    id.as_str(),
                    session_id.as_str(),
                    seq,
                    Value::Object(msg_obj).to_string()
                ],
            )
            .map_err(sqlerr)?;
            turn_by_message.insert(id.clone(), Some(turn_id.clone()));

            if role != "assistant" {
                continue;
            }
            let tokens = data.get("tokens");
            let cache = tokens.and_then(|t| t.get("cache"));
            let input = n(tokens.and_then(|t| t.get("input")));
            let output = n(tokens.and_then(|t| t.get("output")));
            let reasoning = n(tokens.and_then(|t| t.get("reasoning")));
            let cache_read = n(cache.and_then(|c| c.get("read")));
            let cache_write = n(cache.and_then(|c| c.get("write")));
            let total = match n(tokens.and_then(|t| t.get("total"))) {
                0 => input + output + reasoning + cache_read + cache_write,
                t => t,
            };
            if total <= 0 {
                continue;
            }
            let completed_at = match n(time.and_then(|t| t.get("completed"))) {
                0 => None,
                c => Some(c),
            };
            let session_parent_id = session_parent.get(&session_id).cloned().flatten();
            let task_type = if session_parent_id
                .as_deref()
                .map_or(false, |p| p != session_id)
            {
                "subagent_child"
            } else {
                "interactive"
            };
            usage_rows.push(OcUsageRow {
                id,
                session_id,
                turn_id,
                provider_id,
                model_id,
                agent: s(data.get("agent")),
                task_type: task_type.to_string(),
                status: if completed_at.is_some() {
                    "completed"
                } else {
                    "running"
                }
                .to_string(),
                started_at: created,
                completed_at,
                input: input + cache_read + cache_write,
                output,
                reasoning,
                cache_read,
                cache_write,
            });
        }
    }

    // session_part → part (+ tool_usage)
    {
        let mut st = src
            .prepare(
                "SELECT message_id, session_id, ordinal, type, time_created, time_updated, data
                 FROM session_part ORDER BY session_id, message_id, ordinal",
            )
            .map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    rstr(r, 0),
                    rstr(r, 1),
                    ri(r, 2),
                    rstr(r, 3),
                    ri(r, 4),
                    ri(r, 5),
                    rstr(r, 6).unwrap_or_default(),
                ))
            })
            .map_err(sqlerr)?;
        for row in rows {
            let (message_id, session_id, ordinal, ty, started_at, time_updated, data_raw) =
                row.map_err(sqlerr)?;
            let message_id = message_id.unwrap_or_default();
            let session_id = session_id.unwrap_or_default();
            let ty = ty.unwrap_or_default();
            let id = format!("{message_id}:{ordinal}");
            let duration_ms = (time_updated - started_at).max(0);
            let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);

            // v1 mong đợi {type,tool,callID,state.output}; v2 dùng {type,name,id,state.content[]}
            let out_data = if ty == "tool" {
                let state = data.get("state");
                let name = s(data.get("name"))
                    .or_else(|| s(data.get("tool")))
                    .unwrap_or_else(|| "tool".to_string());
                let call_id = s(data.get("id"))
                    .or_else(|| s(data.get("callID")))
                    .unwrap_or_else(|| id.clone());
                let output = v2_tool_output(state);
                let status = s(state.and_then(|s| s.get("status")))
                    .unwrap_or_else(|| "completed".to_string());
                json!({
                    "type": "tool",
                    "tool": name,
                    "callID": call_id,
                    "state": { "status": status, "output": output }
                })
            } else {
                data
            };

            tx.execute(
                "INSERT OR REPLACE INTO part (id, message_id, session_id, sequence, data) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id.as_str(),
                    message_id.as_str(),
                    session_id.as_str(),
                    ordinal,
                    out_data.to_string()
                ],
            )
            .map_err(sqlerr)?;

            let first = first_part_by_message.entry(message_id.clone()).or_insert(started_at);
            if started_at < *first {
                *first = started_at;
            }

            if out_data.get("type").and_then(|v| v.as_str()) != Some("tool") {
                continue;
            }
            let state = out_data.get("state");
            *tool_count_by_message.entry(message_id.clone()).or_insert(0) += 1;
            tool_rows.push(OcToolRow {
                turn_id: turn_by_message.get(&message_id).cloned().flatten(),
                call_id: s(out_data.get("callID")).unwrap_or_else(|| id.clone()),
                name: s(out_data.get("tool")).unwrap_or_else(|| "tool".to_string()),
                status: s(state.and_then(|s| s.get("status")))
                    .unwrap_or_else(|| "completed".to_string()),
                output_bytes: state
                    .and_then(|s| s.get("output"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.len() as i64)
                    .unwrap_or(0),
                id,
                session_id,
                started_at,
                duration_ms,
            });
        }
    }

    Ok(())
}

fn build_opencode_db(file: &Path) -> Result<rusqlite::Connection, String> {
    let src = crate::db::open_readonly(file)
        .map_err(|e| format!("Không mở được DB OpenCode {}: {e}", file.display()))?;
    let db = rusqlite::Connection::open_in_memory().map_err(sqlerr)?;
    db.execute_batch(OPENCODE_TABLE_DDL).map_err(sqlerr)?;
    let tx = db.unchecked_transaction().map_err(sqlerr)?;

    // Phải dò v2 TRƯỚC khi query bảng v1: DB OpenCode 2 không còn bảng `session`.
    let use_v2 = has_v2(&src);
    let mut session_parent: HashMap<String, Option<String>> = HashMap::new();

    if !use_v2 {
        // session (v1)
        {
            let mut st = src
                .prepare(
                    "SELECT id, parent_id, directory, title, time_created, time_updated, time_archived
                     FROM session",
                )
                .map_err(sqlerr)?;
            let rows = st
                .query_map([], |r| {
                    Ok((rstr(r, 0), rstr(r, 1), rstr(r, 2), rstr(r, 3), ri(r, 4), ri(r, 5), ro(r, 6)))
                })
                .map_err(sqlerr)?;
            for row in rows {
                let (id, parent_id, directory, title, created, updated, archived) =
                    row.map_err(sqlerr)?;
                let session_id = id.unwrap_or_default();
                let task_type = if parent_id
                    .as_deref()
                    .map_or(false, |p| p != session_id)
                {
                    "subagent_child"
                } else {
                    "interactive"
                };
                tx.execute(
                    "INSERT OR REPLACE INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        session_id.as_str(),
                        parent_id.as_deref(),
                        directory.as_deref(),
                        title.as_deref(),
                        created,
                        updated,
                        archived,
                        task_type
                    ],
                )
                .map_err(sqlerr)?;
            }
        }

        {
            let mut st = src
                .prepare("SELECT id, parent_id FROM session")
                .map_err(sqlerr)?;
            let rows = st
                .query_map([], |r| Ok((rstr(r, 0), rstr(r, 1))))
                .map_err(sqlerr)?;
            for row in rows {
                let (id, parent_id) = row.map_err(sqlerr)?;
                session_parent.insert(id.unwrap_or_default(), parent_id);
            }
        }
    }

    let mut usage_rows: Vec<OcUsageRow> = Vec::new();
    let mut tool_rows: Vec<OcToolRow> = Vec::new();
    let mut turn_by_message: HashMap<String, Option<String>> = HashMap::new();
    let mut seq_by_session: HashMap<String, i64> = HashMap::new();
    let mut seq_by_message: HashMap<String, i64> = HashMap::new();
    let mut tool_count_by_message: HashMap<String, i64> = HashMap::new();
    let mut first_part_by_message: HashMap<String, i64> = HashMap::new();

    // OpenCode 2 (v2 runtime) đọc bảng mới; chỉ fallback về bảng v1 khi DB chưa có v2.
    if use_v2 {
        ingest_v2(
            &src,
            &tx,
            &mut session_parent,
            &mut usage_rows,
            &mut tool_rows,
            &mut turn_by_message,
            &mut tool_count_by_message,
            &mut first_part_by_message,
        )?;
    }

    if !use_v2 {
    // message
    {
        let mut st = src
            .prepare(
                "SELECT id, session_id, time_created, data FROM message
                 ORDER BY session_id, time_created, id",
            )
            .map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok((rstr(r, 0), rstr(r, 1), ri(r, 2), rstr(r, 3).unwrap_or_default()))
            })
            .map_err(sqlerr)?;
        for row in rows {
            let (id, session_id, time_created, data_raw) = row.map_err(sqlerr)?;
            let id = id.unwrap_or_default();
            let session_id = session_id.unwrap_or_default();
            let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);

            let seq = seq_by_session.get(&session_id).copied().unwrap_or(0) + 1;
            seq_by_session.insert(session_id.clone(), seq);

            let role = if data.get("role").and_then(|v| v.as_str()) == Some("user") {
                "user"
            } else {
                "assistant"
            };
            let time = data.get("time");
            // n(time.created) || n(row.time_created)
            let created = match n(time.and_then(|t| t.get("created"))) {
                0 => time_created,
                c => c,
            };
            let model_id = s(data.get("modelID"))
                .or_else(|| s(data.get("model").and_then(|m| m.get("modelID"))));
            let parent_id = s(data.get("parentID"));

            // TS JSON.stringify bỏ key khi value undefined → chỉ chèn semantics khi có
            let mut msg_obj = serde_json::Map::new();
            msg_obj.insert("role".into(), json!(role));
            msg_obj.insert("time".into(), json!({ "created": created }));
            msg_obj.insert("modelId".into(), json!(model_id));
            if let Some(sem) = data.get("semantics") {
                msg_obj.insert("semantics".into(), sem.clone());
            }
            tx.execute(
                "INSERT OR REPLACE INTO message (id, session_id, sequence, data) VALUES (?1, ?2, ?3, ?4)",
                params![id.as_str(), session_id.as_str(), seq, Value::Object(msg_obj).to_string()],
            )
            .map_err(sqlerr)?;
            turn_by_message.insert(id.clone(), parent_id.clone());

            if role != "assistant" {
                continue;
            }
            let tokens = data.get("tokens");
            let cache = tokens.and_then(|t| t.get("cache"));
            let input = n(tokens.and_then(|t| t.get("input")));
            let output = n(tokens.and_then(|t| t.get("output")));
            let reasoning = n(tokens.and_then(|t| t.get("reasoning")));
            let cache_read = n(cache.and_then(|c| c.get("read")));
            let cache_write = n(cache.and_then(|c| c.get("write")));
            let total = match n(tokens.and_then(|t| t.get("total"))) {
                0 => input + output + reasoning + cache_read + cache_write,
                t => t,
            };
            if total <= 0 {
                continue;
            }

            let started_at = created;
            let completed_at = match n(time.and_then(|t| t.get("completed"))) {
                0 => None,
                c => Some(c),
            };
            let session_parent_id = session_parent.get(&session_id).cloned().flatten();
            let task_type = if session_parent_id
                .as_deref()
                .map_or(false, |p| p != session_id)
            {
                "subagent_child"
            } else {
                "interactive"
            };
            usage_rows.push(OcUsageRow {
                turn_id: parent_id.unwrap_or_else(|| id.clone()),
                // Chuẩn hoá giống Claude: input_tokens = TỔNG context (gồm cache)
                // để công thức fresh = input − cacheRead của viewer giữ nguyên.
                input: input + cache_read + cache_write,
                id,
                session_id,
                provider_id: s(data.get("providerID"))
                    .or_else(|| s(data.get("model").and_then(|m| m.get("providerID")))),
                model_id,
                agent: s(data.get("agent")),
                task_type: task_type.to_string(),
                status: if completed_at.is_some() { "completed" } else { "running" }.to_string(),
                started_at,
                completed_at,
                output,
                reasoning,
                cache_read,
                cache_write,
            });
        }
    }

    // part
    {
        let mut st = src
            .prepare(
                "SELECT id, message_id, session_id, time_created, time_updated, data FROM part
                 ORDER BY session_id, message_id, time_created, id",
            )
            .map_err(sqlerr)?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    rstr(r, 0),
                    rstr(r, 1),
                    rstr(r, 2),
                    ri(r, 3),
                    ri(r, 4),
                    rstr(r, 5).unwrap_or_default(),
                ))
            })
            .map_err(sqlerr)?;
        for row in rows {
            let (id, message_id, session_id, started_at, time_updated, data_raw) =
                row.map_err(sqlerr)?;
            let id = id.unwrap_or_default();
            let message_id = message_id.unwrap_or_default();
            let session_id = session_id.unwrap_or_default();
            let duration_ms = (time_updated - started_at).max(0);
            let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);

            let seq = seq_by_message.get(&message_id).copied().unwrap_or(0) + 1;
            seq_by_message.insert(message_id.clone(), seq);
            tx.execute(
                "INSERT OR REPLACE INTO part (id, message_id, session_id, sequence, data) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id.as_str(), message_id.as_str(), session_id.as_str(), seq, data.to_string()],
            )
            .map_err(sqlerr)?;

            let first = first_part_by_message.entry(message_id.clone()).or_insert(started_at);
            if started_at < *first {
                *first = started_at;
            }

            if data.get("type").and_then(|v| v.as_str()) != Some("tool") {
                continue;
            }
            let state = data.get("state");
            let output = state
                .and_then(|st| st.get("output"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            *tool_count_by_message.entry(message_id.clone()).or_insert(0) += 1;
            tool_rows.push(OcToolRow {
                turn_id: turn_by_message.get(&message_id).cloned().flatten(),
                call_id: s(data.get("callID")).unwrap_or_else(|| id.clone()),
                name: s(data.get("tool")).unwrap_or_else(|| "tool".to_string()),
                status: s(state.and_then(|st| st.get("status")))
                    .unwrap_or_else(|| "completed".to_string()),
                output_bytes: output.len() as i64,
                id,
                session_id,
                started_at,
                duration_ms,
            });
        }
    }
    } // !use_v2

    for u in &usage_rows {
        let first_part = first_part_by_message.get(&u.id);
        let ttft = match first_part {
            Some(&fp) if fp > u.started_at => Some(fp - u.started_at),
            _ => None,
        };
        let duration = match u.completed_at {
            Some(c) if c > u.started_at => Some(c - u.started_at),
            _ => None,
        };
        tx.execute(
            "INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id, model_id, agent, task_type, status,
               started_at, completed_at, tool_call_count, input_tokens, output_tokens, reasoning_tokens,
               cache_read_input_tokens, cache_creation_input_tokens, first_token_at, duration_ms, time_to_first_token_ms)
             VALUES (?1, ?2, ?3, 'main_turn', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                u.id.as_str(),
                u.session_id.as_str(),
                u.turn_id.as_str(),
                u.provider_id.as_deref(),
                u.model_id.as_deref(),
                u.agent.as_deref(),
                u.task_type.as_str(),
                u.status.as_str(),
                u.started_at,
                u.completed_at,
                tool_count_by_message.get(&u.id).copied().unwrap_or(0),
                u.input,
                u.output,
                u.reasoning,
                u.cache_read,
                u.cache_write,
                first_part.copied(),
                duration,
                ttft
            ],
        )
        .map_err(sqlerr)?;
    }

    for t in &tool_rows {
        tx.execute(
            "INSERT INTO tool_usage (id, session_id, turn_id, tool_call_id, tool_name, status, started_at, duration_ms, output_bytes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                t.id.as_str(),
                t.session_id.as_str(),
                t.turn_id.as_deref(),
                t.call_id.as_str(),
                t.name.as_str(),
                t.status.as_str(),
                t.started_at,
                t.duration_ms,
                t.output_bytes
            ],
        )
        .map_err(sqlerr)?;
    }

    tx.commit().map_err(sqlerr)?;
    drop(src); // đóng DB nguồn
    Ok(db)
}

/* ---------- cache theo mtime + size của db/wal ---------- */

struct OcCache {
    fp: String,
    db: Arc<Mutex<rusqlite::Connection>>,
}

fn cache_slot() -> &'static Mutex<Option<OcCache>> {
    static CACHE: OnceLock<Mutex<Option<OcCache>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn opencode_source_info() -> Option<SourceInfo> {
    let file = opencode_db_path();
    let md = std::fs::metadata(&file).ok()?;
    if !md.is_file() {
        return None;
    }

    let stats = stat_files(&file);
    Some(SourceInfo {
        id: OPENCODE_SOURCE_ID.to_string(),
        kind: SourceKind::Opencode,
        label: "OpenCode".to_string(),
        file: file.clone(),
        size_bytes: stats.iter().map(|x| x.len()).sum(),
        mtime_ms: stats
            .iter()
            .map(|x| mtime_ms(x))
            .fold(f64::NEG_INFINITY, f64::max),
        is_self: true,
    })
}

pub fn open_opencode_db() -> Result<Arc<Mutex<rusqlite::Connection>>, String> {
    let file = opencode_db_path();
    let fp = fingerprint(&file);
    let mut guard = cache_slot().lock().unwrap();
    if let Some(c) = guard.as_ref() {
        if c.fp == fp {
            return Ok(c.db.clone());
        }
    }
    // Rebuild khi DB/WAL đổi: build xong mới thay cache; connection cũ được bỏ
    // khỏi cache và đóng thật sự khi không còn ai giữ Arc.
    let db = Arc::new(Mutex::new(build_opencode_db(&file)?));
    *guard = Some(OcCache { fp, db: db.clone() });
    Ok(db)
}
