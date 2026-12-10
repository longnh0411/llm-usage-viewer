//! Tầng truy vấn — port từ lib/queries.ts, giữ nguyên SQL + shape JSON của bản TS
//! (shape được khoá bằng struct trong `types.rs`).

use std::collections::{HashMap, HashSet};

use chrono::{TimeZone, Utc};
use chrono_tz::Tz;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, ToSql};
use serde::Serialize;

use crate::types::{
    AgentRow, ContextMessage, ContextPart, ContextWindowInfo, DailyRow, LiveBucket, LiveFeed,
    LiveLatest, ModelRow, NoToolTokens, SessionContext, SessionDetail, SessionRow, ToolRow,
    TurnRow, Usage,
};

/* ---------- helpers ---------- */

/// Bản TS n(): số không hợp lệ → 0. Cột SUM/COUNT có thể NULL → Option rồi unwrap 0.
fn oi(r: &rusqlite::Row, i: usize) -> i64 {
    r.get::<_, Option<i64>>(i).ok().flatten().unwrap_or(0)
}

fn like_pattern(q: &str) -> String {
    let mut out = String::from("%");
    for c in q.chars() {
        if c == '\\' || c == '%' || c == '_' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

/* ---------- danh sách session ---------- */

#[derive(Clone, Copy, PartialEq)]
pub enum TimelineMode {
    Hour,
    Day,
}

pub struct TimelineOpts {
    pub mode: TimelineMode,
    pub count: i64,
    /// mode 'hour': chỉ lấy từ 00:00 hôm nay (không lăn ngược 24h)
    pub today_only: bool,
}

#[derive(Default, Clone)]
pub struct ListSessionsOpts {
    pub q: Option<String>,
    /// unix ms
    pub from: Option<i64>,
    /// bản TS cũng khai báo nhưng listSessions không dùng — giữ cho khớp interface
    #[allow(dead_code)]
    pub include_sub: bool,
}

#[derive(Serialize, Clone)]
pub struct ListSessionsResult {
    pub sessions: Vec<SessionRow>,
    /// Số dòng bị ẩn vì hoàn toàn không có dữ liệu (0 request, 0 tool call, 0 agent)
    #[serde(rename = "hiddenEmpty")]
    pub hidden_empty: i64,
}

struct RawUsage {
    req_count: i64,
    input: i64,
    output: i64,
    reasoning: i64,
    cache_read: i64,
    cache_write: i64,
}

struct RawChildUsage {
    req_count: i64,
    input: i64,
    output: i64,
    cache_read: i64,
}

struct RawSession {
    id: String,
    title: Option<String>,
    parent_id: Option<String>,
    directory: Option<String>,
    created: i64,
    updated: i64,
    task_type: String,
}

pub fn list_sessions(db: &Connection, opts: &ListSessionsOpts) -> ListSessionsResult {
    let mut where_clauses: Vec<String> = Vec::new();
    let mut bind: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(q) = &opts.q {
        let pat = like_pattern(q);
        where_clauses.push("(s.title LIKE ? ESCAPE '\\' OR s.directory LIKE ? ESCAPE '\\')".into());
        bind.push(Box::new(pat.clone()));
        bind.push(Box::new(pat));
    }
    if let Some(from) = opts.from {
        where_clauses.push("s.time_updated >= ?".into());
        bind.push(Box::new(from));
    }
    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_clauses.join(" AND "))
    };
    // lấy cả 2 tầng (main + subagent) trong 1 query — subagent được gom vào card cha ở listSessions
    let sql = format!(
        "SELECT s.id, s.title, s.parent_id, s.directory,
                s.time_created AS created, s.time_updated AS updated,
                s.task_type AS taskType
         FROM session s
         {where_sql}
         ORDER BY s.time_updated DESC
         LIMIT 5000"
    );

    let mut rows: Vec<RawSession> = Vec::new();
    if let Ok(mut stmt) = db.prepare(&sql) {
        if let Ok(mut rs) = stmt.query(params_from_iter(bind.iter().map(|b| b.as_ref() as &dyn ToSql))) {
            while let Ok(Some(r)) = rs.next() {
                rows.push(RawSession {
                    id: r.get::<_, String>(0).unwrap_or_default(),
                    title: r.get::<_, Option<String>>(1).unwrap_or(None),
                    parent_id: r.get::<_, Option<String>>(2).unwrap_or(None),
                    directory: r.get::<_, Option<String>>(3).unwrap_or(None),
                    created: oi(&r, 4),
                    updated: oi(&r, 5),
                    task_type: r.get::<_, Option<String>>(6).unwrap_or(None).unwrap_or_default(),
                });
            }
        }
    }

    let mut usage: HashMap<String, RawUsage> = HashMap::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT session_id, COUNT(*), SUM(input_tokens), SUM(output_tokens),
                SUM(reasoning_tokens), SUM(cache_read_input_tokens),
                SUM(cache_creation_input_tokens)
         FROM model_usage GROUP BY session_id",
    ) {
        if let Ok(mut rs) = stmt.query([]) {
            while let Ok(Some(r)) = rs.next() {
                if let Ok(sid) = r.get::<_, String>(0) {
                    usage.insert(
                        sid,
                        RawUsage {
                            req_count: oi(&r, 1),
                            input: oi(&r, 2),
                            output: oi(&r, 3),
                            reasoning: oi(&r, 4),
                            cache_read: oi(&r, 5),
                            cache_write: oi(&r, 6),
                        },
                    );
                }
            }
        }
    }

    // model từng phiên — sắp theo LẦN DÙNG GẦN NHẤT (models[0] = model mới nhất)
    let mut models: HashMap<String, Vec<String>> = HashMap::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT session_id, model_id, MAX(completed_at)
         FROM model_usage WHERE model_id IS NOT NULL
         GROUP BY session_id, model_id",
    ) {
        if let Ok(mut rs) = stmt.query([]) {
            let mut by_sid: HashMap<String, Vec<(i64, String)>> = HashMap::new();
            while let Ok(Some(r)) = rs.next() {
                if let (Ok(sid), Ok(model)) = (r.get::<_, String>(0), r.get::<_, String>(1)) {
                    let last_at = r.get::<_, Option<i64>>(2).unwrap_or(None).unwrap_or(0);
                    by_sid.entry(sid).or_default().push((last_at, model));
                }
            }
            for (sid, mut list) in by_sid {
                list.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
                models.insert(sid, list.into_iter().map(|x| x.1).collect());
            }
        }
    }

    let mut tools: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = db.prepare("SELECT session_id, COUNT(*) FROM tool_usage GROUP BY session_id") {
        if let Ok(mut rs) = stmt.query([]) {
            while let Ok(Some(r)) = rs.next() {
                if let (Ok(sid), c) = (r.get::<_, String>(0), oi(&r, 1)) {
                    tools.insert(sid, c);
                }
            }
        }
    }

    let mut child_count: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT parent_id, COUNT(*)
         FROM session WHERE parent_id IS NOT NULL AND parent_id != id
         GROUP BY parent_id",
    ) {
        if let Ok(mut rs) = stmt.query([]) {
            while let Ok(Some(r)) = rs.next() {
                if let (Ok(pid), c) = (r.get::<_, String>(0), oi(&r, 1)) {
                    child_count.insert(pid, c);
                }
            }
        }
    }

    let mut child_usage: HashMap<String, RawChildUsage> = HashMap::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT se.parent_id AS pid, COUNT(mu.id),
                SUM(mu.input_tokens), SUM(mu.output_tokens),
                SUM(mu.cache_read_input_tokens)
         FROM model_usage mu JOIN session se ON se.id = mu.session_id
         WHERE se.parent_id IS NOT NULL AND se.parent_id != se.id
         GROUP BY pid",
    ) {
        if let Ok(mut rs) = stmt.query([]) {
            while let Ok(Some(r)) = rs.next() {
                if let Ok(pid) = r.get::<_, String>(0) {
                    child_usage.insert(
                        pid,
                        RawChildUsage {
                            req_count: oi(&r, 1),
                            input: oi(&r, 2),
                            output: oi(&r, 3),
                            cache_read: oi(&r, 4),
                        },
                    );
                }
            }
        }
    }

    let to_row = |r: &RawSession| -> SessionRow {
        let u = usage.get(&r.id);
        let cu = child_usage.get(&r.id);
        let cu_in = cu.map(|c| c.input).unwrap_or(0);
        let cu_cache = cu.map(|c| c.cache_read).unwrap_or(0);
        SessionRow {
            id: r.id.clone(),
            title: r.title.clone(),
            parent_id: r.parent_id.clone(),
            directory: r.directory.clone(),
            created: r.created,
            updated: r.updated,
            task_type: r.task_type.clone(),
            req_count: u.map(|u| u.req_count).unwrap_or(0),
            input_tokens: u.map(|u| u.input).unwrap_or(0),
            output_tokens: u.map(|u| u.output).unwrap_or(0),
            reasoning_tokens: u.map(|u| u.reasoning).unwrap_or(0),
            cache_read: u.map(|u| u.cache_read).unwrap_or(0),
            cache_write: u.map(|u| u.cache_write).unwrap_or(0),
            tool_calls: tools.get(&r.id).copied().unwrap_or(0),
            models: models.get(&r.id).cloned().unwrap_or_default(),
            agent_count: child_count.get(&r.id).copied().unwrap_or(0),
            agent_req_count: cu.map(|c| c.req_count).unwrap_or(0),
            agent_fresh_in: (cu_in - cu_cache).max(0),
            agent_out: cu.map(|c| c.output).unwrap_or(0),
            agent_cache_read: cu_cache,
            children: None,
        }
    };

    // ẩn phiên hoàn toàn không có dữ liệu (0 request + 0 tool call + 0 agent)
    let has_data = |s: &SessionRow| s.req_count > 0 || s.tool_calls > 0 || s.agent_req_count > 0;

    // gom subagent đã lọc rỗng vào card cha
    let mut children_by_parent: HashMap<String, Vec<SessionRow>> = HashMap::new();
    let mut hidden_children: i64 = 0;
    for r in &rows {
        let is_main = match &r.parent_id {
            None => true,
            Some(p) => p == &r.id,
        };
        if is_main {
            continue;
        }
        let child = to_row(r);
        if !has_data(&child) {
            hidden_children += 1;
            continue;
        }
        children_by_parent
            .entry(r.parent_id.clone().unwrap_or_default())
            .or_default()
            .push(child);
    }

    let mut sessions: Vec<SessionRow> = Vec::new();
    let mut hidden_mains: i64 = 0;
    for r in &rows {
        let is_main = match &r.parent_id {
            None => true,
            Some(p) => p == &r.id,
        };
        if !is_main {
            continue;
        }
        let mut parent = to_row(r);
        parent.children = Some(children_by_parent.remove(&parent.id).unwrap_or_default());
        if has_data(&parent) {
            sessions.push(parent);
        } else {
            hidden_mains += 1;
        }
    }

    ListSessionsResult { sessions, hidden_empty: hidden_mains + hidden_children }
}

/* ---------- token theo ngày ---------- */

fn date_key(ts: i64, tz: &Tz) -> Option<String> {
    if ts == 0 {
        return None;
    }
    Utc.timestamp_millis_opt(ts)
        .single()
        .map(|d| d.with_timezone(tz).format("%Y-%m-%d").to_string())
}

fn hour_key(ts: i64, tz: &Tz) -> String {
    Utc.timestamp_millis_opt(ts)
        .single()
        .map(|d| d.with_timezone(tz).format("%H").to_string())
        .unwrap_or_default()
}

fn iso_of(ts: i64, tz: &Tz) -> String {
    date_key(ts, tz).unwrap_or_else(|| {
        Utc.timestamp_millis_opt(ts)
            .single()
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default()
    })
}

/// lệch múi giờ (ms) — format giờ-wall rồi chênh so với UTC
fn tz_offset_ms(tz: &Tz, utc_ms: i64) -> i64 {
    Utc.timestamp_millis_opt(utc_ms)
        .single()
        .map(|d| d.with_timezone(tz).naive_local().and_utc().timestamp_millis() - utc_ms)
        .unwrap_or(7 * 3_600_000)
}

/// Date.parse(`${key}T00:00:00Z`)
fn parse_utc_midnight(key: &str) -> i64 {
    chrono::NaiveDate::parse_from_str(key, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .map(|dt| dt.and_utc().timestamp_millis())
        .unwrap_or(0)
}

/// Gộp model_usage thành timeline: mode 'hour' (cột theo giờ) hoặc 'day' (n ngày quá khứ; count<0 = toàn bộ).
pub fn usage_timeline(db: &Connection, opts: &TimelineOpts, tz: Option<&str>) -> Vec<DailyRow> {
    let tz_name = tz.map(str::trim).filter(|t| !t.is_empty()).unwrap_or("Asia/Ho_Chi_Minh");
    let tz: Tz = tz_name.parse().unwrap_or(chrono_tz::Asia::Ho_Chi_Minh);
    let now = Utc::now().timestamp_millis();
    let new_bucket = |k: String| DailyRow {
        date: k,
        fresh_in: 0,
        cache_read: 0,
        output: 0,
        reasoning: 0,
        req_count: 0,
        agent_fresh_in: 0,
        tool_calls: 0,
    };
    let today_key = date_key(now, &tz).unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    // nửa đêm local (VN = UTC+7 → midnight local = midnight-UTC TRỪ offset)
    let midnight_utc = parse_utc_midnight(&today_key);
    let midnight_local = midnight_utc - tz_offset_ms(&tz, midnight_utc);
    let from_ts: i64;
    let keys: Vec<String>;

    match opts.mode {
        TimelineMode::Hour => {
            if opts.today_only {
                // 'Hôm nay': các cột giờ từ 00:00 hôm nay tới giờ hiện tại
                from_ts = midnight_local;
                let count = ((now - midnight_local).div_euclid(3_600_000) + 1).max(1);
                keys = (0..count)
                    .map(|i| {
                        let t = from_ts + i * 3_600_000;
                        format!("{} {}:00", date_key(t, &tz).unwrap_or_default(), hour_key(t, &tz))
                    })
                    .collect();
            } else {
                // lăn N giờ kể từ giờ hiện tại
                let now_hour = now.div_euclid(3_600_000) * 3_600_000;
                let count = opts.count.clamp(1, 240);
                from_ts = now_hour - (count - 1) * 3_600_000;
                keys = (0..count)
                    .map(|i| {
                        let t = from_ts + i * 3_600_000;
                        format!("{} {}:00", date_key(t, &tz).unwrap_or_default(), hour_key(t, &tz))
                    })
                    .collect();
            }
        }
        TimelineMode::Day => {
            let count: i64;
            if opts.count < 0 {
                // 'all': tính từ ngày request đầu tiên trong nguồn (capped 400 ngày cho chart khả thi)
                let min_ts = db
                    .query_row(
                        "SELECT MIN(started_at) FROM model_usage WHERE started_at IS NOT NULL",
                        [],
                        |r| r.get::<_, Option<i64>>(0),
                    )
                    .ok()
                    .flatten()
                    .unwrap_or(now);
                let min_key = date_key(min_ts, &tz).unwrap_or_else(|| today_key.clone());
                let min_midnight = parse_utc_midnight(&min_key);
                let diff_days =
                    ((midnight_local - (min_midnight - tz_offset_ms(&tz, min_midnight))) as f64
                        / 86_400_000.0)
                        .round() as i64;
                count = (diff_days + 1).clamp(1, 400);
            } else {
                count = opts.count.clamp(1, 400);
            }
            from_ts = midnight_local - (count - 1) * 86_400_000;
            // đi LÙI từ hôm nay: keys[0] ngày cũ nhất … keys[last] hôm nay
            keys = (0..count)
                .map(|i| iso_of(midnight_local - (count - 1 - i) * 86_400_000, &tz))
                .collect();
        }
    }

    let sql = "SELECT started_at, input_tokens, output_tokens,
              reasoning_tokens, cache_read_input_tokens,
              cache_creation_input_tokens, task_type,
              tool_call_count
       FROM model_usage
       WHERE started_at >= ? AND started_at IS NOT NULL
       ORDER BY started_at";
    let mut raw_rows: Vec<[i64; 7]> = Vec::new();
    let mut raw_tasks: Vec<String> = Vec::new();
    if let Ok(mut stmt) = db.prepare(sql) {
        if let Ok(mut rs) = stmt.query([from_ts]) {
            while let Ok(Some(r)) = rs.next() {
                raw_rows.push([
                    oi(&r, 0),
                    oi(&r, 1),
                    oi(&r, 2),
                    oi(&r, 3),
                    oi(&r, 4),
                    oi(&r, 5),
                    oi(&r, 7),
                ]);
                raw_tasks.push(r.get::<_, Option<String>>(6).unwrap_or(None).unwrap_or_default());
            }
        }
    }

    let mut buckets: Vec<DailyRow> = keys.iter().map(|k| new_bucket(k.clone())).collect();
    let idx: HashMap<&str, usize> = keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();

    for (i, r) in raw_rows.iter().enumerate() {
        let started_at = r[0];
        let key = match opts.mode {
            TimelineMode::Hour => format!(
                "{} {}:00",
                date_key(started_at, &tz).unwrap_or_default(),
                hour_key(started_at, &tz)
            ),
            TimelineMode::Day => date_key(started_at, &tz).unwrap_or_default(),
        };
        let Some(&bi) = idx.get(key.as_str()) else { continue };
        let b = &mut buckets[bi];
        let cache_read = r[4];
        let fresh = (r[1] - cache_read).max(0);
        if raw_tasks[i] == "subagent_child" {
            b.agent_fresh_in += fresh;
        } else {
            b.fresh_in += fresh;
        }
        b.cache_read += cache_read;
        b.output += r[2];
        b.reasoning += r[3];
        b.req_count += 1;
        b.tool_calls += r[6];
    }
    buckets
}

/* ---------- chi tiết 1 session ---------- */

fn empty_usage() -> Usage {
    Usage::default()
}

fn usage_of(db: &Connection, session_id: &str) -> rusqlite::Result<Usage> {
    db.query_row(
        "SELECT COUNT(*), SUM(input_tokens), SUM(output_tokens),
                SUM(reasoning_tokens), SUM(cache_read_input_tokens),
                SUM(cache_creation_input_tokens), SUM(tool_call_count)
         FROM model_usage WHERE session_id = ?",
        [session_id],
        |r| {
            Ok(Usage {
                req_count: oi(r, 0),
                input_tokens: oi(r, 1),
                output_tokens: oi(r, 2),
                reasoning_tokens: oi(r, 3),
                cache_read: oi(r, 4),
                cache_write: oi(r, 5),
                tool_calls: oi(r, 6),
            })
        },
    )
}

pub fn session_not_found() -> String {
    "Session không tồn tại trong nguồn dữ liệu này".to_string()
}

pub fn get_session_detail(db: &Connection, id: &str) -> Result<SessionDetail, String> {
    let row = db
        .query_row(
            "SELECT id, title, directory, task_type, time_created,
                    time_updated, time_archived, parent_id
             FROM session WHERE id = ?",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0).unwrap_or_default(),
                    r.get::<_, Option<String>>(1).unwrap_or(None),
                    r.get::<_, Option<String>>(2).unwrap_or(None),
                    r.get::<_, Option<String>>(3).unwrap_or(None),
                    oi(r, 4),
                    oi(r, 5),
                    r.get::<_, Option<rusqlite::types::Value>>(6).unwrap_or(None),
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((id_out, title, directory, task_type, created, updated, archived_val)) = row else {
        return Err(session_not_found());
    };
    // archived != null (có giá trị, kể cả NULL-text? bản TS chỉ check != null)
    let archived = !matches!(archived_val, None | Some(rusqlite::types::Value::Null));

    let totals = usage_of(db, id).map_err(|e| e.to_string())?;

    // model gộp theo từng model_id (+provider) — mỗi request đều ghi model đã dùng
    let mut models: Vec<ModelRow> = Vec::new();
    {
        let mut stmt = db
            .prepare(
                "SELECT model_id, provider_id, COUNT(*),
                        SUM(input_tokens), SUM(output_tokens), SUM(reasoning_tokens),
                        SUM(cache_read_input_tokens), SUM(cache_creation_input_tokens)
                 FROM model_usage WHERE session_id = ? AND model_id IS NOT NULL
                 GROUP BY model_id, provider_id",
            )
            .map_err(|e| e.to_string())?;
        let mut rs = stmt.query([id]).map_err(|e| e.to_string())?;
        while let Some(r) = rs.next().map_err(|e| e.to_string())? {
            let input = oi(r, 3);
            let cache_read = oi(r, 6);
            models.push(ModelRow {
                model_id: r.get::<_, String>(0).unwrap_or_default(),
                provider_id: r.get(1).unwrap_or(None),
                req_count: oi(r, 2),
                fresh_in: (input - cache_read).max(0),
                cache_read,
                output: oi(r, 4),
                reasoning: oi(r, 5),
                cache_write: oi(r, 7),
            });
        }
    }
    models.sort_by(|a, b| b.fresh_in.cmp(&a.fresh_in).then(b.req_count.cmp(&a.req_count)));

    // turns — nguồn chân lý là model_usage theo turn_id
    let mut turns: Vec<TurnRow> = Vec::new();
    {
        let mut stmt = db
            .prepare(
                "SELECT turn_id, COUNT(*),
                        MIN(started_at), MAX(completed_at),
                        SUM(input_tokens), SUM(output_tokens),
                        SUM(reasoning_tokens), SUM(cache_read_input_tokens),
                        SUM(cache_creation_input_tokens), SUM(tool_call_count)
                 FROM model_usage
                 WHERE session_id = ? AND turn_id IS NOT NULL
                 GROUP BY turn_id
                 ORDER BY MIN(started_at)",
            )
            .map_err(|e| e.to_string())?;
        let mut rs = stmt.query([id]).map_err(|e| e.to_string())?;
        while let Some(r) = rs.next().map_err(|e| e.to_string())? {
            turns.push(TurnRow {
                turn_id: r.get::<_, String>(0).unwrap_or_default(),
                started_at: r.get(2).unwrap_or(None),
                completed_at: r.get(3).unwrap_or(None),
                req_count: oi(r, 1),
                input_tokens: oi(r, 4),
                output_tokens: oi(r, 5),
                reasoning_tokens: oi(r, 6),
                cache_read: oi(r, 7),
                cache_write: oi(r, 8),
                tool_calls: oi(r, 9),
            });
        }
    }

    // tool theo (turn, tool) — token sẽ phân bổ từ turn
    struct RawTool {
        turn_id: Option<String>,
        name: String,
        calls: i64,
        dur_ms: i64,
        out_bytes: i64,
        errs: i64,
    }
    let mut tool_rows: Vec<RawTool> = Vec::new();
    {
        let mut stmt = db
            .prepare(
                "SELECT turn_id, tool_name, COUNT(*),
                        SUM(duration_ms), SUM(output_bytes),
                        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END)
                 FROM tool_usage
                 WHERE session_id = ?
                 GROUP BY turn_id, tool_name",
            )
            .map_err(|e| e.to_string())?;
        let mut rs = stmt.query([id]).map_err(|e| e.to_string())?;
        while let Some(r) = rs.next().map_err(|e| e.to_string())? {
            tool_rows.push(RawTool {
                turn_id: r.get(0).unwrap_or(None),
                name: r.get::<_, String>(1).unwrap_or_default(),
                calls: oi(r, 2),
                dur_ms: oi(r, 3),
                out_bytes: oi(r, 4),
                errs: oi(r, 5),
            });
        }
    }

    #[derive(Default, Clone, Copy)]
    struct Budget {
        fresh: i64,
        cache_read: i64,
        output: i64,
        reasoning: i64,
    }

    // giữ thứ tự turn theo mảng turns (giống Set của JS) để sort ổn định (khớp bản web cũ)
    let mut turn_fresh: HashMap<String, Budget> = HashMap::new();
    let mut turn_order: Vec<String> = Vec::new();
    for t in &turns {
        turn_fresh.insert(
            t.turn_id.clone(),
            Budget {
                fresh: (t.input_tokens - t.cache_read).max(0),
                cache_read: t.cache_read,
                output: t.output_tokens,
                reasoning: t.reasoning_tokens,
            },
        );
        turn_order.push(t.turn_id.clone());
    }
    let mut by_turn: HashMap<String, Vec<&RawTool>> = HashMap::new();
    let mut by_turn_order: Vec<String> = Vec::new();
    for tr in &tool_rows {
        let key = tr.turn_id.clone().unwrap_or_else(|| "__none__".into());
        match by_turn.get_mut(&key) {
            Some(list) => list.push(tr),
            None => {
                by_turn.insert(key.clone(), vec![tr]);
                by_turn_order.push(key);
            }
        }
    }

    let mut tool_map: Vec<ToolRow> = Vec::new();
    let mut no_tool = NoToolTokens { fresh_in: 0, cache_read: 0, output: 0, reasoning: 0 };
    let mut budget_with_tools = Budget::default();

    // Set của JS: keys của turnFresh trước, rồi key của byTurn chưa gặp
    let mut union_seen: HashSet<&str> = HashSet::new();
    let mut union_order: Vec<String> = Vec::new();
    for k in turn_order.iter().chain(by_turn_order.iter()) {
        if union_seen.insert(k.as_str()) {
            union_order.push(k.clone());
        }
    }

    let share = |v: i64, calls: i64, cnt: i64| -> i64 {
        ((v as f64 * calls as f64) / cnt as f64).round() as i64
    };

    for turn_id in &union_order {
        let tools_in_turn = by_turn.get(turn_id).map(Vec::as_slice).unwrap_or(&[]);
        let budget = turn_fresh.get(turn_id).copied().unwrap_or_default();
        if turn_id == "__none__" || tools_in_turn.is_empty() {
            no_tool.fresh_in += budget.fresh;
            no_tool.cache_read += budget.cache_read;
            no_tool.output += budget.output;
            no_tool.reasoning += budget.reasoning;
            continue;
        }
        budget_with_tools.fresh += budget.fresh;
        budget_with_tools.cache_read += budget.cache_read;
        budget_with_tools.output += budget.output;
        budget_with_tools.reasoning += budget.reasoning;
        let cnt = 1.max(tools_in_turn.iter().map(|t| t.calls).sum::<i64>());
        for tr in tools_in_turn {
            let calls = 1.max(tr.calls);
            let pos = tool_map.iter().position(|t| t.name == tr.name);
            let idx = match pos {
                Some(i) => i,
                None => {
                    tool_map.push(ToolRow {
                        name: tr.name.clone(),
                        calls: 0,
                        errors: 0,
                        dur_ms: 0,
                        out_bytes: 0,
                        fresh_in: 0,
                        cache_read: 0,
                        output: 0,
                        reasoning: 0,
                    });
                    tool_map.len() - 1
                }
            };
            let cur = &mut tool_map[idx];
            cur.calls += tr.calls;
            cur.errors += tr.errs;
            cur.dur_ms += tr.dur_ms;
            cur.out_bytes += tr.out_bytes;
            cur.fresh_in += share(budget.fresh, calls, cnt);
            cur.cache_read += share(budget.cache_read, calls, cnt);
            cur.output += share(budget.output, calls, cnt);
            cur.reasoning += share(budget.reasoning, calls, cnt);
        }
    }
    // Hiệu chỉnh tỉnh: chênh lệch làm tròn được sửa lại cho từng category, dồn vào tool có token lớn nhất
    let mut biggest: Option<usize> = None;
    for (i, t) in tool_map.iter().enumerate() {
        match biggest {
            None => biggest = Some(i),
            Some(b) if t.fresh_in > tool_map[b].fresh_in => biggest = Some(i),
            _ => {}
        }
    }
    if let Some(b) = biggest {
        let mut alloc = Budget::default();
        for t in &tool_map {
            alloc.fresh += t.fresh_in;
            alloc.cache_read += t.cache_read;
            alloc.output += t.output;
            alloc.reasoning += t.reasoning;
        }
        let big = &mut tool_map[b];
        big.fresh_in = (big.fresh_in + budget_with_tools.fresh - alloc.fresh).max(0);
        big.cache_read = (big.cache_read + budget_with_tools.cache_read - alloc.cache_read).max(0);
        big.output = (big.output + budget_with_tools.output - alloc.output).max(0);
        big.reasoning = (big.reasoning + budget_with_tools.reasoning - alloc.reasoning).max(0);
    }

    tool_map.sort_by(|a, b| b.fresh_in.cmp(&a.fresh_in));

    // agent (phiên con) — mỗi task chạy bằng Agent tool là 1 session có parent_id
    let mut agents: Vec<AgentRow> = Vec::new();
    {
        let mut stmt = db
            .prepare(
                "SELECT c.id, c.title, c.time_created, c.time_updated,
                        COUNT(mu.id),
                        SUM(mu.input_tokens), SUM(mu.output_tokens),
                        SUM(mu.reasoning_tokens), SUM(mu.cache_read_input_tokens),
                        SUM(mu.cache_creation_input_tokens), SUM(mu.tool_call_count),
                        (SELECT MAX(agent) FROM model_usage m2 WHERE m2.session_id = c.id)
                 FROM session c
                 LEFT JOIN model_usage mu ON mu.session_id = c.id
                 WHERE c.parent_id = ? AND c.parent_id != c.id
                 GROUP BY c.id
                 ORDER BY c.time_updated DESC",
            )
            .map_err(|e| e.to_string())?;
        let mut rs = stmt.query([id]).map_err(|e| e.to_string())?;
        while let Some(r) = rs.next().map_err(|e| e.to_string())? {
            agents.push(AgentRow {
                id: r.get::<_, String>(0).unwrap_or_default(),
                title: r.get::<_, Option<String>>(1).unwrap_or(None),
                agent_name: r.get(11).unwrap_or(None),
                created: oi(r, 2),
                updated: oi(r, 3),
                req_count: oi(r, 4),
                input_tokens: oi(r, 5),
                output_tokens: oi(r, 6),
                reasoning_tokens: oi(r, 7),
                cache_read: oi(r, 8),
                cache_write: oi(r, 9),
                tool_calls: oi(r, 10),
            });
        }
    }

    // agent không chạy model/tool nào cũng là session rỗng — ẩn khỏi bảng task
    let active_agents: Vec<AgentRow> = agents
        .into_iter()
        .filter(|a| a.req_count > 0 || a.tool_calls > 0)
        .collect();

    let mut agents_totals = empty_usage();
    for a in &active_agents {
        agents_totals.req_count += a.req_count;
        agents_totals.input_tokens += a.input_tokens;
        agents_totals.output_tokens += a.output_tokens;
        agents_totals.reasoning_tokens += a.reasoning_tokens;
        agents_totals.cache_read += a.cache_read;
        agents_totals.cache_write += a.cache_write;
        agents_totals.tool_calls += a.tool_calls;
    }

    Ok(SessionDetail {
        id: id_out,
        title,
        directory,
        task_type: task_type.unwrap_or_else(|| "interactive".to_string()),
        created,
        updated,
        archived,
        totals,
        models,
        turns,
        tools: tool_map,
        no_tool,
        agents: active_agents,
        agents_totals,
    })
}

/* ---------- feed realtime (chỉ nguồn live — model_usage có cột ms) ---------- */

fn not_available(reason: &str) -> LiveFeed {
    LiveFeed {
        live: false,
        reason: Some(reason.to_string()),
        running: false,
        totals: empty_usage(),
        buckets: vec![],
        latest: None,
    }
}

/// Cột timestamp miligiây của live DB (first_token_at/duration_ms) — claude adapter không có.
fn has_live_columns(db: &Connection) -> bool {
    db.prepare("SELECT first_token_at, completed_at, duration_ms FROM model_usage LIMIT 0").is_ok()
}

/// Nạp feed realtime của 1 phiên: tổng token + buckets token/s 60 giây cũ → mới + request mới nhất.
pub fn get_live_feed(db: &Connection, id: &str, window_sec: i64) -> LiveFeed {
    if !has_live_columns(db) {
        return not_available("Nguồn này không ghi được real-time (chỉ có DB live của máy này)");
    }

    // tổng token của phiên (include cả cancelled/error khi có token — cùng kỳ vọng getSessionDetail)
    let totals = usage_of(db, id).unwrap_or_default();

    let now_ms = Utc::now().timestamp_millis();
    let now_sec = now_ms.div_euclid(1000);
    let mut buckets: Vec<LiveBucket> = (0..window_sec)
        .map(|i| LiveBucket { sec: now_sec - window_sec + 1 + i, fresh: 0, gen: 0, req: 0 })
        .collect();

    if let Ok(mut stmt) = db.prepare(
        "SELECT CAST(completed_at/1000 AS INTEGER) AS sec,
                SUM(input_tokens - cache_read_input_tokens) AS fresh,
                SUM(output_tokens + reasoning_tokens) AS gen,
                COUNT(*) AS req
         FROM model_usage
         WHERE session_id = ? AND status = 'completed'
           AND completed_at IS NOT NULL AND completed_at >= ?
         GROUP BY sec",
    ) {
        if let Ok(mut rs) = stmt.query(params![id, (now_sec - window_sec) * 1000]) {
            while let Ok(Some(r)) = rs.next() {
                let sec: i64 = oi(r, 0);
                if let Some(b) = buckets.iter_mut().find(|b| b.sec == sec) {
                    b.fresh = oi(r, 1);
                    b.gen = oi(r, 2);
                    b.req = oi(r, 3);
                }
            }
        }
    }

    let last = db
        .query_row(
            "SELECT model_id, completed_at, duration_ms, time_to_first_token_ms,
                    output_tokens, reasoning_tokens
             FROM model_usage
             WHERE session_id = ? AND completed_at IS NOT NULL
             ORDER BY completed_at DESC LIMIT 1",
            [id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0).unwrap_or(None),
                    oi(r, 1),
                    oi(r, 2),
                    oi(r, 3),
                    oi(r, 4),
                    oi(r, 5),
                ))
            },
        )
        .ok();

    let latest = last.map(|(model_id, completed_at, dur, ttft, out, reasoning)| {
        let gen = out + reasoning;
        LiveLatest {
            model_id,
            completed_at,
            duration_ms: if dur > 0 { Some(dur) } else { None },
            ttft_ms: if ttft > 0 { Some(ttft) } else { None },
            gen_tok_s: if dur > 0 {
                Some(((gen as f64 * 1000.0) / dur as f64).round() as i64)
            } else {
                None
            },
            out_tokens: gen,
        }
    });

    // "đang chạy": có request được ghi started_at (kể cả chưa hoàn tất) mới hơn completed_at cuối
    let running = db
        .query_row(
            "SELECT MAX(started_at), MAX(completed_at) FROM model_usage WHERE session_id = ?",
            [id],
            |r| {
                let ms = oi(r, 0);
                let mc = oi(r, 1);
                Ok(ms > mc && ms > 0)
            },
        )
        .unwrap_or(false);

    LiveFeed { live: true, reason: None, running, totals, buckets, latest }
}

/* ---------- context (transcript) của phiên — đọc message + part (chỉ live) ---------- */

fn has_tables(db: &Connection, tables: &[&str]) -> bool {
    let mut names: HashSet<String> = HashSet::new();
    if let Ok(mut stmt) = db.prepare("SELECT name FROM sqlite_master WHERE type='table'") {
        if let Ok(mut rs) = stmt.query([]) {
            while let Ok(Some(r)) = rs.next() {
                if let Ok(n) = r.get::<_, String>(0) {
                    names.insert(n);
                }
            }
        }
    }
    tables.iter().all(|t| names.contains(*t))
}

const CLIP: usize = 240;

/// N transcript của phiên: user prompt → assistant (text/reasoning gập/tool) — chỉ DB live có bảng message/part.
pub fn get_session_context(
    db: &Connection,
    id: &str,
    limit: i64,
    before_seq: Option<i64>,
) -> Result<SessionContext, String> {
    if !has_tables(db, &["message", "part"]) {
        return Ok(SessionContext {
            available: false,
            reason: Some(
                "Database này không có bảng chat (message/part) — chỉ DB sống của ZCode có."
                    .to_string(),
            ),
            more_older: false,
            oldest_seq: None,
            messages: vec![],
        });
    }

    let max_load = 200.min(10.max(limit));
    let mut bind: Vec<Box<dyn ToSql>> = vec![Box::new(id.to_string())];
    let mut older_where = String::new();
    if let Some(bs) = before_seq {
        older_where = " AND sequence < ?".to_string();
        bind.push(Box::new(bs));
    }
    bind.push(Box::new(max_load));

    // lấy TỚI maxLoad message MỚI XUỐNG CUỐI (order desc), rồi lật lại chronologically
    let sql = format!(
        "SELECT sequence, id, data FROM message
         WHERE session_id = ?{older_where}
         ORDER BY sequence DESC LIMIT ?"
    );
    let mut raw: Vec<(Option<i64>, String, String)> = Vec::new();
    {
        let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rs = stmt
            .query(params_from_iter(bind.iter().map(|b| b.as_ref() as &dyn ToSql)))
            .map_err(|e| e.to_string())?;
        while let Some(r) = rs.next().map_err(|e| e.to_string())? {
            raw.push((
                r.get::<_, Option<i64>>(0).unwrap_or(None),
                r.get::<_, String>(1).unwrap_or_default(),
                r.get::<_, String>(2).unwrap_or_default(),
            ));
        }
    }
    raw.reverse();

    if raw.is_empty() {
        return Ok(SessionContext {
            available: true,
            reason: None,
            more_older: false,
            oldest_seq: None,
            messages: vec![],
        });
    }

    let ids: Vec<String> = raw.iter().map(|m| m.1.clone()).collect();
    let named = vec!["?"; ids.len()].join(",");
    let mut pbind: Vec<Box<dyn ToSql>> = vec![Box::new(id.to_string())];
    for i in &ids {
        pbind.push(Box::new(i.clone()));
    }
    let psql = format!(
        "SELECT message_id, data FROM part
         WHERE session_id = ? AND message_id IN ({named})
         ORDER BY sequence"
    );
    // JSON dở dang của 1 part bị bỏ qua — không chết cả message
    let mut parts_by: HashMap<String, Vec<serde_json::Value>> = HashMap::new();
    if let Ok(mut stmt) = db.prepare(&psql) {
        if let Ok(mut rs) = stmt.query(params_from_iter(pbind.iter().map(|b| b.as_ref() as &dyn ToSql))) {
            while let Ok(Some(r)) = rs.next() {
                let mid: String = match r.get(0) {
                    Ok(m) => m,
                    Err(_) => continue,
                };
                let data: String = match r.get(1) {
                    Ok(d) => d,
                    Err(_) => continue,
                };
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&data) {
                    parts_by.entry(mid).or_default().push(parsed);
                }
            }
        }
    }

    let mut messages: Vec<ContextMessage> = Vec::new();
    for (seq, mid, data_str) in &raw {
        let data: Option<serde_json::Value> = serde_json::from_str(data_str).ok();
        let d = data.as_ref();
        let role = if d.and_then(|v| v.get("role")).and_then(|v| v.as_str()) == Some("user") {
            "user"
        } else {
            "assistant"
        };
        // assistant trống là timeline event hệ thống (đổi model, compact…) — không phải nội dung chat
        if role == "assistant"
            && d.and_then(|v| v.get("semantics")).and_then(|v| v.get("kind")).and_then(|v| v.as_str())
                == Some("timeline_event")
        {
            continue;
        }
        let time = d
            .and_then(|v| v.get("time"))
            .and_then(|v| v.get("created"))
            .and_then(|v| v.as_i64())
            .filter(|t| *t > 0);
        let model = d.and_then(|v| v.get("modelId")).and_then(|v| v.as_str()).map(str::to_string);

        let parts_of = parts_by.get(mid).map(Vec::as_slice).unwrap_or(&[]);
        let mut parts: Vec<ContextPart> = Vec::new();
        for pd in parts_of {
            match pd.get("type").and_then(|v| v.as_str()) {
                Some("text") | Some("reasoning") => {
                    if let Some(text) = pd.get("text").and_then(|v| v.as_str()) {
                        if !text.trim().is_empty() {
                            if pd.get("type").and_then(|v| v.as_str()) == Some("text") {
                                parts.push(ContextPart::Text { text: text.to_string() });
                            } else {
                                parts.push(ContextPart::Reasoning { text: text.to_string() });
                            }
                        }
                    }
                }
                Some("tool") => {
                    let st = pd.get("state");
                    let mut preview: Option<String> = None;
                    if let Some(out) = st.and_then(|s| s.get("output")).and_then(|v| v.as_str()) {
                        if !out.trim().is_empty() {
                            preview = Some(if out.chars().count() > CLIP {
                                format!("{}…", out.chars().take(CLIP).collect::<String>())
                            } else {
                                out.to_string()
                            });
                        }
                    }
                    let d_tool = pd.get("tool").and_then(|v| v.as_str());
                    let st_title = st.and_then(|s| s.get("title")).and_then(|v| v.as_str());
                    let tool_name = d_tool.or(st_title).unwrap_or("tool");
                    let tool_name = tool_name.strip_prefix("zcode-").unwrap_or(tool_name);
                    let status = st
                        .and_then(|s| s.get("status"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    parts.push(ContextPart::Tool {
                        tool_name: tool_name.to_string(),
                        status,
                        output: preview,
                    });
                }
                Some("file") => parts.push(ContextPart::System {
                    text: "📎 tool result kèm ảnh / file".to_string(),
                }),
                Some("compaction") => {
                    parts.push(ContextPart::System { text: "↻ compact context".to_string() })
                }
                _ => {}
            }
        }
        // step-finish mang context-size của request
        let mut context_tokens: Option<i64> = None;
        for pd in parts_of {
            if pd.get("type").and_then(|v| v.as_str()) == Some("step-finish") {
                let tk = pd.get("tokens").and_then(|v| v.get("total")).and_then(|v| v.as_i64());
                if let Some(t) = tk {
                    if t > 0 {
                        context_tokens = Some(t);
                    }
                }
            }
        }

        messages.push(ContextMessage {
            id: mid.clone(),
            role: role.to_string(),
            time,
            model,
            context_tokens,
            seq: seq.unwrap_or(0),
            parts,
        });
    }

    // chỉ được "moreOlder" nếu tầng message còn nhiều hơn maxLoad phía trước
    let more_older = raw.len() as i64 >= max_load;
    let oldest_seq = raw.first().and_then(|m| m.0);

    Ok(SessionContext {
        available: true,
        reason: None,
        more_older,
        oldest_seq,
        messages,
    })
}

/// Context window của phiên: input_tokens request hoàn tất MỚI NHẤT / limit theo model catalog ZCode.
pub fn get_session_context_window(db: &Connection, id: &str) -> Option<ContextWindowInfo> {
    let last = db
        .query_row(
            "SELECT input_tokens, model_id
             FROM model_usage
             WHERE session_id = ? AND input_tokens IS NOT NULL
               AND completed_at IS NOT NULL
             ORDER BY completed_at DESC LIMIT 1",
            [id],
            |r| Ok((r.get::<_, Option<i64>>(0).unwrap_or(None), r.get::<_, Option<String>>(1).unwrap_or(None))),
        )
        .optional()
        .ok()
        .flatten()?;
    let used = last.0.unwrap_or(0);
    if used <= 0 {
        return None;
    }
    let model_id = last.1;
    let limit = crate::context_window::context_window_for(model_id.as_deref());
    Some(ContextWindowInfo {
        used,
        limit,
        pct: ((used as f64 / limit as f64) * 100.0).round() as i64,
        model_id,
    })
}
