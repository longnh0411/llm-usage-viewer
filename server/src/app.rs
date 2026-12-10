//! Ứng dụng desktop GPUI — UI native, thay cho web build/HTTP server cũ.
//! Đọc DB trực tiếp qua `sources`/`queries`, không HTTP, không web build.

use std::collections::BTreeMap;
use std::time::Duration;

use gpui_kit::component::button::{Button, ButtonVariants as _};
use gpui_kit::component::input::{Input, InputEvent, InputState};
#[allow(unused_imports)]
use gpui_kit::component::TitleBar;
use gpui_kit::component::{Disableable as _, Sizable as _};
use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use serde_json::Value;

use crate::provider_keys::{self, KEY_NAMES};
use crate::queries::{self, ListSessionsOpts, TimelineMode, TimelineOpts};
use crate::sources::{self, SourceInfo};
use crate::types::*;

/* ---------- palette (obsidian / violet) ---------- */

const C_BG: u32 = 0x07090e;
const C_SURFACE: u32 = 0x11141c;
const C_SURFACE2: u32 = 0x181d28;
const C_BORDER: u32 = 0x2a3140;
const C_TEXT: u32 = 0xdfe4ee;
const C_MUTED: u32 = 0x8b93a7;
const C_DIM: u32 = 0x5b6478;
const C_VIOLET: u32 = 0x8b5cf6;
const C_VIOLET_DIM: u32 = 0x4c2f96;
const C_EMERALD: u32 = 0x10b981;
const C_AMBER: u32 = 0xf59e0b;
const C_CYAN: u32 = 0x22d3ee;
const C_RED: u32 = 0xef4444;

macro_rules! card {
    () => {
        div()
            .bg(rgb(C_SURFACE))
            .border_1()
            .border_color(rgb(C_BORDER))
            .rounded_xl()
    };
}

/* ---------- format helpers ---------- */

fn fmt_int(n: i64) -> String {
    let neg = n < 0;
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    if neg {
        out.insert(0, '-');
    }
    out
}

fn fmt_tokens(n: i64) -> String {
    let a = n.unsigned_abs() as f64;
    let sign = if n < 0 { "-" } else { "" };
    if a >= 1_000_000_000.0 {
        format!("{sign}{:.2}B", a / 1_000_000_000.0)
    } else if a >= 1_000_000.0 {
        format!("{sign}{:.2}M", a / 1_000_000.0)
    } else if a >= 1_000.0 {
        format!("{sign}{:.1}K", a / 1_000.0)
    } else {
        fmt_int(n)
    }
}

fn fmt_short_date(s: &str) -> String {
    if let Some(pos) = s.find(' ') {
        let t = s[pos + 1..].trim();
        if let Some(colon) = t.find(':') {
            format!("{}h", &t[..colon])
        } else {
            format!("{t}h")
        }
    } else if s.len() >= 10 {
        format!("{}/{}", &s[8..10], &s[5..7])
    } else {
        s.to_string()
    }
}

fn rel_time(ms: i64) -> String {
    if ms <= 0 {
        return "—".to_string();
    }
    let now = chrono::Utc::now().timestamp_millis();
    let sec = ((now - ms).max(0)) / 1000;
    if sec < 60 {
        format!("{sec} giây trước")
    } else if sec < 3600 {
        format!("{} phút trước", sec / 60)
    } else if sec < 86_400 {
        format!("{} giờ trước", sec / 3600)
    } else if sec < 2_592_000 {
        format!("{} ngày trước", sec / 86_400)
    } else {
        format!("{} tháng trước", sec / 2_592_000)
    }
}

fn fmt_ms(ms: i64) -> String {
    if ms <= 0 {
        "—".to_string()
    } else if ms < 1000 {
        format!("{ms}ms")
    } else if ms < 60_000 {
        format!("{:.1}s", ms as f64 / 1000.0)
    } else {
        format!("{}m{}s", ms / 60_000, (ms % 60_000) / 1000)
    }
}

fn trunc(s: &str, n: usize) -> String {
    let count = s.chars().count();
    if count <= n {
        s.to_string()
    } else {
        let t: String = s.chars().take(n).collect();
        format!("{t}…")
    }
}

/* ---------- json helpers ---------- */

fn jf(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_i64().map(|x| x as f64))
}

fn dig<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut cur = v;
    for k in path {
        cur = cur.get(*k)?;
    }
    Some(cur)
}

fn digf(v: &Value, path: &[&str]) -> Option<f64> {
    dig(v, path).and_then(jf)
}

fn digs(v: &Value, path: &[&str]) -> Option<String> {
    dig(v, path).and_then(|x| x.as_str()).map(str::to_string)
}

/// Một thanh hạn mức: nhãn, % đã dùng (độ dài thanh), chữ "Làm mới sau …".
struct LimitMeter {
    label: String,
    pct: f32,
    reset: String,
    /// Window này đã vượt cap (chỉ CommandCode trả về).
    exceeded: bool,
}

/// Thời gian còn lại tới mốc reset: "Làm mới sau 2 giờ" / "Làm mới sau 3 ngày".
/// Làm tròn lên để 2 ngày 23h vẫn đọc là "3 ngày".
fn refresh_in_text(at: chrono::DateTime<chrono::Utc>) -> String {
    let left = at - chrono::Utc::now();
    let secs = left.num_seconds();
    if secs <= 0 {
        "Làm mới ngay".to_string()
    } else {
        if secs >= 86_400 {
            format!("Làm mới sau {} ngày", (secs + 86_399) / 86_400)
        } else {
            let hours = (secs + 3_599) / 3_600;
            if hours >= 1 {
                format!("Làm mới sau {hours} giờ")
            } else {
                format!("Làm mới sau {} phút", (secs + 59) / 60)
            }
        }
    }
}

/// Mốc reset dạng epoch ms (CommandCode) → "Làm mới sau …".
fn refresh_in_ms(ms: i64) -> Option<String> {
    chrono::DateTime::from_timestamp_millis(ms).map(|t| refresh_in_text(t))
}

/// Mốc reset dạng ISO8601 (Ollama) → "Làm mới sau …".
fn refresh_in_iso(iso: &str) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|t| refresh_in_text(t.to_utc()))
}

/// Cộng dồn token theo ngày của nhiều nguồn (khoá = chuỗi ngày/giờ).
fn sum_daily(by_source: &BTreeMap<String, Vec<DailyRow>>) -> Vec<DailyRow> {
    let mut merged: BTreeMap<String, DailyRow> = BTreeMap::new();
    for rows in by_source.values() {
        for r in rows {
            let e = merged.entry(r.date.clone()).or_insert_with(|| DailyRow {
                date: r.date.clone(),
                fresh_in: 0,
                cache_read: 0,
                output: 0,
                reasoning: 0,
                req_count: 0,
                agent_fresh_in: 0,
                tool_calls: 0,
            });
            e.fresh_in += r.fresh_in;
            e.cache_read += r.cache_read;
            e.output += r.output;
            e.reasoning += r.reasoning;
            e.req_count += r.req_count;
            e.agent_fresh_in += r.agent_fresh_in;
            e.tool_calls += r.tool_calls;
        }
    }
    merged.into_values().collect()
}

/// Mốc trục Y "đẹp": bội của 1 / 1.2 / 1.5 / 2 / 2.5 / 3 / 4 / 5 / 6 / 8 × 10^n
/// vừa đủ lớn hơn giá trị cao nhất.
fn nice_axis_max(max: f64) -> f64 {
    let max = max.max(1.0);
    let mant = 10f64.powf(max.log10().floor());
    [1.0, 1.2, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0]
        .iter()
        .map(|m| m * mant)
        .find(|v| *v >= max)
        .unwrap_or(max)
}

/// Nhãn trục Y: 58M / 1.2K / 900 — gọn, không đuôi .0.
fn axis_label(v: f64) -> String {
    if v < 1.0 {
        return "0".to_string();
    }
    let (val, unit) = if v >= 1_000_000_000.0 {
        (v / 1_000_000_000.0, "B")
    } else if v >= 1_000_000.0 {
        (v / 1_000_000.0, "M")
    } else if v >= 1_000.0 {
        (v / 1_000.0, "K")
    } else {
        (v, "")
    };
    let s = if val >= 100.0 {
        format!("{val:.0}")
    } else if val >= 10.0 {
        format!("{val:.1}")
    } else {
        format!("{val:.2}")
    };
    // Bỏ đuôi 0 / dấu chấm thừa — chỉ khi có phần thập phân ("900" phải giữ nguyên).
    let s = if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.')
    } else {
        &s
    };
    format!("{s}{unit}")
}

/// Cột biểu đồ một màu (tổng input = input mới + cache đọc). Bo 2 góc trên;
/// bán kính không vượt nửa chiều cao để cột rất thấp không bị méo.
/// `h == 0` (bucket rỗng) → không vẽ gì, tránh vạch xanh 2px ở đáy.
fn bar_column(h: f32, color: u32) -> impl IntoElement {
    let r = (h / 2.0).min(6.0);
    div()
        .when(h > 0.0, |d| {
            d
                // Mỗi bucket chia 2 cột nên mỗi cột giới hạn 12px.
                .w_full()
                .max_w(px(12.))
                .h(px(h.max(2.0)))
                .rounded_t(px(r))
                .bg(rgb(color))
        })
}

/// Màu thanh theo mức đã dùng: ≥80% đỏ, ≥60% cam, còn lại xanh.
fn bar_color(pct: f32) -> u32 {
    if pct >= 80.0 {
        C_RED
    } else if pct >= 60.0 {
        C_AMBER
    } else {
        C_EMERALD
    }
}

/// Ollama legacy có 2 hạn mức song song: phiên 5h (`session`) + tuần (`weekly`).
/// Gói credit mới không có 2 hạn mức này.
fn ollama_meters(snap: &Value) -> Vec<LimitMeter> {
    let mut out = Vec::new();
    for (label, key) in [("5h", "session"), ("Tuần", "weekly")] {
        let Some(used) = digf(snap, &[key, "usedPct"]) else {
            continue;
        };
        let reset = digs(snap, &[key, "resetsAt"])
            .and_then(|s| refresh_in_iso(&s))
            .unwrap_or_default();
        out.push(LimitMeter {
            label: label.to_string(),
            pct: used as f32,
            reset,
            exceeded: false,
        });
    }
    out
}

/// CommandCode cũng có window 5h + tuần; tháng chỉ dùng khi không có hai cái kia.
fn commandcode_meters(snap: &Value) -> Vec<LimitMeter> {
    let mut out = Vec::new();
    for (label, key) in [("5h", "fiveHour"), ("Tuần", "weekly")] {
        let Some(used) = digf(snap, &[key, "pctUsed"]) else {
            continue;
        };
        let reset = digf(snap, &[key, "resetsAtMs"])
            .map(|ms| ms as i64)
            .and_then(refresh_in_ms)
            .unwrap_or_default();
        let exceeded = snap
            .get(key)
            .and_then(|w| w.get("exceeded"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        out.push(LimitMeter {
            label: label.to_string(),
            pct: used as f32,
            reset,
            exceeded,
        });
    }
    if out.is_empty() {
        if let Some(used) = digf(snap, &["monthly", "pctUsed"]) {
            let reset = digf(snap, &["monthly", "resetsAtMs"])
                .map(|ms| ms as i64)
                .and_then(refresh_in_ms)
                .unwrap_or_default();
            out.push(LimitMeter {
                label: "Tháng".to_string(),
                pct: used as f32,
                reset,
                exceeded: false,
            });
        }
    }
    out
}

/* ---------- state ---------- */

#[derive(Clone, Copy, PartialEq)]
enum Page {
    Dashboard,
    Sessions,
}

#[derive(Clone, Copy, PartialEq)]
enum Range {
    Today,
    Week,
    Month,
    Ninety,
    All,
}

impl Range {
    fn label(self) -> &'static str {
        match self {
            Range::Today => "Hôm nay",
            Range::Week => "7 ngày",
            Range::Month => "30 ngày",
            Range::Ninety => "90 ngày",
            Range::All => "Tất cả",
        }
    }
    fn opts(self) -> TimelineOpts {
        match self {
            Range::Today => TimelineOpts {
                mode: TimelineMode::Hour,
                count: 24,
                today_only: true,
            },
            Range::Week => TimelineOpts {
                mode: TimelineMode::Day,
                count: 7,
                today_only: false,
            },
            Range::Month => TimelineOpts {
                mode: TimelineMode::Day,
                count: 30,
                today_only: false,
            },
            Range::Ninety => TimelineOpts {
                mode: TimelineMode::Day,
                count: 90,
                today_only: false,
            },
            Range::All => TimelineOpts {
                mode: TimelineMode::Day,
                count: -1,
                today_only: false,
            },
        }
    }
}

#[derive(Clone, Default)]
struct QuotaData {
    ollama: Value,
    commandcode: Value,
    zcode: Value,
    opencode: Value,
}

struct DetailState {
    id: String,
    /// nguồn sở hữu phiên (khi xem tổng hợp, id một mình không đủ để mở DB)
    source: String,
    detail: Option<SessionDetail>,
    context: Option<SessionContext>,
    window_info: Option<ContextWindowInfo>,
    live: Option<LiveFeed>,
    error: Option<String>,
    loading: bool,
    show_context: bool,
}

pub struct AppRoot {
    sources: Vec<SourceInfo>,
    /// None = tổng hợp mọi nguồn (mặc định); Some(id) = chỉ xem một nguồn.
    active_source: Option<String>,
    page: Page,
    range: Range,

    daily: Vec<DailyRow>,
    /// Token theo ngày tách riêng từng nguồn — chart vẽ 2 cột khác màu.
    daily_by_source: BTreeMap<String, Vec<DailyRow>>,
    daily_loading: bool,
    daily_error: Option<String>,

    quota: QuotaData,
    quota_loading: bool,
    quota_error: Option<String>,

    /// Piên của mọi nguồn khi đang xem tổng hợp; kèm source id để mở chi tiết.
    sessions: Vec<(String, SessionRow)>,
    hidden_empty: i64,
    sessions_loading: bool,
    sessions_error: Option<String>,
    session_page: usize,

    search: Entity<InputState>,
    _search_sub: Subscription,

    detail: Option<DetailState>,
    _live_task: Option<Task<()>>,

    keys_open: bool,
    key_inputs: Vec<Entity<InputState>>,
    keys_configured: [bool; 3],
    key_msg: Option<String>,

    _quota_tick: Option<Task<()>>,
    /// Xuất snapshot usage định kỳ khi có `ZUV_SYNC_DIR`.
    _sync_tick: Option<Task<()>>,
}

impl AppRoot {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let sources = sources::list_sources();
        // Mặc định tổng hợp mọi nguồn (Claude + OpenCode) — xem chung token usage.
        let active_source = None;

        let search = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Tìm theo tiêu đề hoặc thư mục…")
        });
        let search_sub = cx.subscribe(&search, |this, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                this.session_page = 0;
                this.load_sessions(cx);
            }
        });

        let mut key_inputs = Vec::new();
        for name in KEY_NAMES {
            let placeholder = format!("API key cho {name} (để trống = xoá)");
            key_inputs.push(cx.new(|cx| InputState::new(window, cx).placeholder(placeholder.clone())));
        }

        let mut root = Self {
            sources,
            active_source,
            page: Page::Dashboard,
            range: Range::Today,
            daily: Vec::new(),
            daily_by_source: BTreeMap::new(),
            daily_loading: false,
            daily_error: None,
            quota: QuotaData::default(),
            quota_loading: false,
            quota_error: None,
            sessions: Vec::new(),
            hidden_empty: 0,
            sessions_loading: false,
            sessions_error: None,
            session_page: 0,
            search,
            _search_sub: search_sub,
            detail: None,
            _live_task: None,
            keys_open: false,
            key_inputs,
            keys_configured: [false; 3],
            key_msg: None,
            _quota_tick: None,
            _sync_tick: None,
        };
        root.refresh_key_status();
        root.load_daily(cx);
        root.load_quota(cx);
        root.load_sessions(cx);
        root.start_quota_tick(cx);
        root.start_sync_tick(cx);
        root
    }

    fn refresh_key_status(&mut self) {
        for (i, name) in KEY_NAMES.iter().enumerate() {
            let st = provider_keys::provider_key_status(name);
            self.keys_configured[i] = st
                .get("configured")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        }
    }

    fn start_quota_tick(&mut self, cx: &mut Context<Self>) {
        self._quota_tick = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_secs(60))
                    .await;
                if this
                    .update(cx, |this, cx| this.load_quota(cx))
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    /// Xuất snapshot usage định kỳ để Syncthing/OneDrive đẩy sang máy khác.
    /// Chỉ chạy khi đã cấu hình `ZUV_SYNC_DIR`; fingerprint đổi mới ghi file.
    fn start_sync_tick(&mut self, cx: &mut Context<Self>) {
        let Some(dir) = crate::sync::sync_dir() else {
            return;
        };
        self._sync_tick = Some(cx.spawn(async move |_this, cx| loop {
            let dir = dir.clone();
            cx.background_spawn(async move {
                if let Err(e) = crate::sync::export_usage(&dir, false) {
                    eprintln!("[zuv] export usage lỗi: {e}");
                }
            })
            .await;
            cx.background_executor()
                .timer(Duration::from_secs(15 * 60))
                .await;
        }));
    }

    /* ---------- loaders ---------- */

    fn load_daily(&mut self, cx: &mut Context<Self>) {
        // Nguồn cần đọc: nguồn đang chọn, hoặc mọi nguồn khi xem tổng hợp.
        let ids: Vec<String> = match &self.active_source {
            Some(id) => vec![id.clone()],
            None => self.sources.iter().map(|s| s.id.clone()).collect(),
        };
        let opts = self.range.opts();
        self.daily_loading = true;
        self.daily_error = None;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    let mut by_source: BTreeMap<String, Vec<DailyRow>> = BTreeMap::new();
                    let mut errors: Vec<String> = Vec::new();
                    for id in ids {
                        let rows = (|| -> Result<Vec<DailyRow>, String> {
                            let conn = sources::open_source(&id)?;
                            let db = conn.lock().map_err(|_| "Không khoá được DB".to_string())?;
                            Ok(queries::usage_timeline(&db, &opts, None))
                        })();
                        match rows {
                            Ok(r) => {
                                by_source.insert(id, r);
                            }
                            Err(e) => errors.push(format!("{id}: {e}")),
                        }
                    }
                    Ok::<_, String>((by_source, errors))
                })
                .await;
            this.update(cx, |this, cx| {
                this.daily_loading = false;
                match result {
                    Ok((by_source, errors)) => {
                        this.daily = sum_daily(&by_source);
                        this.daily_by_source = by_source;
                        this.daily_error = (!errors.is_empty() && this.daily.is_empty())
                            .then(|| errors.join(" · "));
                    }
                    Err(e) => this.daily_error = Some(e),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn load_quota(&mut self, cx: &mut Context<Self>) {
        if self.quota_loading {
            return;
        }
        self.quota_loading = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let data = cx
                .background_spawn(async move {
                    let rt = tokio::runtime::Builder::new_multi_thread()
                        .worker_threads(2)
                        .enable_all()
                        .build();
                    let Ok(rt) = rt else {
                        return QuotaData::default();
                    };
                    rt.block_on(async {
                        let (o, c, z, oc) = tokio::join!(
                            crate::quota::ollama::get_ollama_quota_snapshot(),
                            crate::quota::commandcode::get_command_code_quota_snapshot(),
                            crate::quota::zcode::get_zcode_quota_snapshot(),
                            crate::quota::opencode_free::get_opencode_free_quota_snapshot(),
                        );
                        QuotaData {
                            ollama: o.unwrap_or(Value::Null),
                            commandcode: c,
                            zcode: z,
                            opencode: oc,
                        }
                    })
                })
                .await;
            this.update(cx, |this, cx| {
                this.quota = data;
                this.quota_loading = false;
                this.quota_error = None;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn load_sessions(&mut self, cx: &mut Context<Self>) {
        let ids: Vec<String> = match &self.active_source {
            Some(id) => vec![id.clone()],
            None => self.sources.iter().map(|s| s.id.clone()).collect(),
        };
        if ids.is_empty() {
            self.sessions.clear();
            return;
        }
        let q = self.search.read(cx).value().to_string();
        let q = if q.trim().is_empty() {
            None
        } else {
            Some(q.trim().to_string())
        };
        self.sessions_loading = true;
        self.sessions_error = None;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    let mut all: Vec<(String, SessionRow)> = Vec::new();
                    let mut hidden = 0i64;
                    let mut errors: Vec<String> = Vec::new();
                    for id in ids {
                        let list = (|| -> Result<_, String> {
                            let conn = sources::open_source(&id)?;
                            let db = conn.lock().map_err(|_| "Không khoá được DB".to_string())?;
                            let opts = ListSessionsOpts {
                                q: q.clone(),
                                from: None,
                                include_sub: false,
                            };
                            Ok(queries::list_sessions(&db, &opts))
                        })();
                        match list {
                            Ok(r) => {
                                hidden += r.hidden_empty;
                                all.extend(r.sessions.into_iter().map(|s| (id.clone(), s)));
                            }
                            Err(e) => errors.push(format!("{id}: {e}")),
                        }
                    }
                    // Gộp nhiều nguồn → sắp lại theo lần cập nhật mới nhất.
                    all.sort_by(|a, b| b.1.updated.cmp(&a.1.updated));
                    Ok::<_, String>((all, hidden, errors))
                })
                .await;
            this.update(cx, |this, cx| {
                this.sessions_loading = false;
                match result {
                    Ok((all, hidden, errors)) => {
                        this.sessions = all;
                        this.hidden_empty = hidden;
                        this.sessions_error = (!errors.is_empty() && this.sessions.is_empty())
                            .then(|| errors.join(" · "));
                    }
                    Err(e) => {
                        this.sessions.clear();
                        this.sessions_error = Some(e);
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn select_source(&mut self, source: Option<String>, cx: &mut Context<Self>) {
        if self.active_source == source {
            return;
        }
        self.active_source = source;
        self.session_page = 0;
        self.detail = None;
        self._live_task = None;
        self.load_daily(cx);
        self.load_sessions(cx);
    }

    /* ---------- detail ---------- */

    fn open_detail(&mut self, id: String, source: String, cx: &mut Context<Self>) {
        if let Some(d) = &self.detail {
            if d.id == id {
                return;
            }
        }
        self.detail = Some(DetailState {
            id: id.clone(),
            source,
            detail: None,
            context: None,
            window_info: None,
            live: None,
            error: None,
            loading: true,
            show_context: false,
        });
        self.load_detail(cx);
        self.start_live_poll(cx);
    }

    fn close_detail(&mut self, cx: &mut Context<Self>) {
        self.detail = None;
        self._live_task = None;
        cx.notify();
    }

    fn load_detail(&mut self, cx: &mut Context<Self>) {
        let Some((id, source)) = self
            .detail
            .as_ref()
            .map(|d| (d.id.clone(), d.source.clone()))
        else {
            return;
        };
        let bg_id = id.clone();
        let bg_source = source.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    let conn = sources::open_source(&bg_source)?;
                    let db = conn.lock().map_err(|_| "Không khoá được DB".to_string())?;
                    let detail = queries::get_session_detail(&db, &bg_id)?;
                    let context = queries::get_session_context(&db, &bg_id, 60, None).ok();
                    let window_info = queries::get_session_context_window(&db, &bg_id);
                    Ok::<_, String>((detail, context, window_info))
                })
                .await;
            this.update(cx, |this, cx| {
                let Some(d) = &mut this.detail else { return };
                if d.id != id {
                    return;
                }
                d.loading = false;
                match result {
                    Ok((detail, context, window_info)) => {
                        d.detail = Some(detail);
                        d.context = context;
                        d.window_info = window_info;
                    }
                    Err(e) => d.error = Some(e),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn start_live_poll(&mut self, cx: &mut Context<Self>) {
        let Some((id, source)) = self
            .detail
            .as_ref()
            .map(|d| (d.id.clone(), d.source.clone()))
        else {
            return;
        };
        self._live_task = Some(cx.spawn(async move |this, cx| loop {
            let poll_id = id.clone();
            let poll_source = source.clone();
            let feed = cx
                .background_spawn(async move {
                    let conn = sources::open_source(&poll_source)?;
                    let db = conn.lock().map_err(|_| "Không khoá được DB".to_string())?;
                    Ok::<_, String>(queries::get_live_feed(&db, &poll_id, 60))
                })
                .await;
            let keep_going = this
                .update(cx, |this, cx| {
                    let Some(d) = &mut this.detail else {
                        return false;
                    };
                    if d.id != id {
                        return false;
                    }
                    if let Ok(feed) = feed {
                        d.live = Some(feed);
                        cx.notify();
                    }
                    true
                })
                .unwrap_or(false);
            if !keep_going {
                break;
            }
            cx.background_executor()
                .timer(Duration::from_secs(1))
                .await;
        }));
    }

    /* ---------- provider keys ---------- */

    fn open_keys(&mut self, cx: &mut Context<Self>) {
        self.refresh_key_status();
        self.key_msg = None;
        self.keys_open = true;
        cx.notify();
    }

    fn save_keys(&mut self, cx: &mut Context<Self>) {
        let mut saved = 0usize;
        for (i, name) in KEY_NAMES.iter().enumerate() {
            let value = self.key_inputs[i].read(cx).value().to_string();
            if !value.trim().is_empty() {
                provider_keys::save_provider_key(name, &value);
                saved += 1;
            }
        }
        self.refresh_key_status();
        self.key_msg = Some(if saved == 0 {
            "Chưa nhập key nào".to_string()
        } else {
            format!("Đã lưu {saved} key")
        });
        cx.notify();
    }

    /* ---------- render ---------- */
}

impl Render for AppRoot {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = div()
            .size_full()
            .relative()
            .bg(rgb(C_BG))
            .text_color(rgb(C_TEXT))
            .flex()
            .flex_col();

        /* header */
        // Nút "Tổng hợp" (mặc định) + từng nguồn riêng.
        let mut source_buttons: Vec<AnyElement> = Vec::new();
        let all_active = self.active_source.is_none();
        source_buttons.push(
            div()
                .id("src-all")
                .px_3()
                .py_1()
                .rounded_md()
                .cursor_pointer()
                .text_xs()
                .when(all_active, |s| s.bg(rgb(C_VIOLET_DIM)).text_color(rgb(C_TEXT)))
                .when(!all_active, |s| s.text_color(rgb(C_MUTED)))
                .hover(|s| s.text_color(rgb(C_TEXT)))
                .child("Tổng hợp")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.select_source(None, cx);
                }))
                .into_any_element(),
        );
        for src in &self.sources {
            let active = self.active_source.as_deref() == Some(src.id.as_str());
            let id = src.id.clone();
            source_buttons.push(
                div()
                    .id(SharedString::from(format!("src-{}", src.id)))
                    .px_3()
                    .py_1()
                    .rounded_md()
                    .cursor_pointer()
                    .text_xs()
                    .when(active, |s| {
                        s.bg(rgb(C_VIOLET_DIM)).text_color(rgb(C_TEXT))
                    })
                    .when(!active, |s| s.text_color(rgb(C_MUTED)))
                    .hover(|s| s.text_color(rgb(C_TEXT)))
                    .child(src.label.clone())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.select_source(Some(id.clone()), cx);
                    }))
                    .into_any_element(),
            );
        }

        let refresh = Button::new("refresh")
            .label("Làm mới")
            .small()
            .on_click(cx.listener(|this, _, _, cx| {
                // Nạp lại danh sách nguồn: snapshot máy khác vừa sync xong sẽ
                // xuất hiện mà không cần khởi động lại app.
                this.sources = sources::list_sources();
                if let Some(active) = &this.active_source {
                    if !this.sources.iter().any(|s| &s.id == active) {
                        this.active_source = None;
                    }
                }
                this.load_daily(cx);
                this.load_sessions(cx);
                this.load_quota(cx);
            }));
        let keys_btn = Button::new("keys")
            .label("API keys")
            .small()
            .on_click(cx.listener(|this, _, _, cx| this.open_keys(cx)));

        let mut nav: Vec<AnyElement> = Vec::new();
        for (label, page) in [("Thống kê", Page::Dashboard), ("Phiên", Page::Sessions)] {
            let active = self.page == page;
            nav.push(
                div()
                    .id(SharedString::from(format!("nav-{label}")))
                    .px_3()
                    .py_1()
                    .rounded_md()
                    .cursor_pointer()
                    .text_sm()
                    .when(active, |s| {
                        s.bg(rgb(C_VIOLET_DIM)).text_color(rgb(C_TEXT))
                    })
                    .when(!active, |s| s.text_color(rgb(C_MUTED)))
                    .hover(|s| s.text_color(rgb(C_TEXT)))
                    .child(label)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.page = page;
                        if page == Page::Sessions {
                            this.load_sessions(cx);
                        } else {
                            this.load_daily(cx);
                        }
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }

        // Khối header (logo, tab, nguồn, nút) — phần nội dung, không phải caption
        // của cửa sổ.
        let header = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .justify_between()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_4()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .size(px(28.))
                                    .rounded_md()
                                    .bg(rgb(C_VIOLET))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_color(rgb(0xffffff))
                                    .font_weight(FontWeight::BOLD)
                                    .child("Z"),
                            )
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("ZCode Usage"),
                            ),
                    )
                    .child(div().flex().items_center().gap_1().children(nav)),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .children(source_buttons)
                    .child(refresh)
                    .child(keys_btn)
                    .child(
                        div()
                            .size(px(8.))
                            .rounded_full()
                            .bg(rgb(if self.quota_loading { C_AMBER } else { C_EMERALD })),
                    ),
            );

        // Windows: cửa sổ đã có title bar hệ thống kèm nút minimize/maximize/close,
        // nên chỉ vẽ header thường — tránh 2 bộ nút chồng nhau.
        // Linux (GNOME/Wayland) dùng client-side decoration, không có title bar hệ
        // thống, nên giữ TitleBar của GPUI Kit để tự vẽ nút + kéo/double-click cửa sổ.
        #[cfg(target_os = "windows")]
        let title_bar = div()
            .h(px(60.))
            .px_5()
            .bg(rgb(C_SURFACE))
            .border_b_1()
            .border_color(rgb(C_BORDER))
            .flex()
            .items_center()
            .child(header);
        #[cfg(not(target_os = "windows"))]
        let title_bar = TitleBar::new()
            .h(px(60.))
            .px_5()
            .bg(rgb(C_SURFACE))
            .border_color(rgb(C_BORDER))
            .child(header);

        root = root.child(title_bar);

        /* body */
        let body = match self.page {
            Page::Dashboard => self.render_dashboard(cx).into_any_element(),
            Page::Sessions => self.render_sessions(cx).into_any_element(),
        };
        root = root.child(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .overflow_y_scrollbar()
                .child(body),
        );

        if self.keys_open {
            root = root.child(self.render_keys_modal(cx));
        }

        root
    }
}

impl AppRoot {
    fn render_dashboard(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let mut content = div().p_5().flex().flex_col().gap_4();

        /* quota row */
        content = content.child(
            div()
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .child("Theo dõi hạn mức"),
        );
        content = content.child(
            div()
                .flex()
                .gap_3()
                .children([
                    self.quota_card("Ollama", "ollama", self.quota.ollama.clone())
                        .into_any_element(),
                    self.quota_card("CommandCode", "commandcode", self.quota.commandcode.clone())
                        .into_any_element(),
                    self.quota_card("ZCode", "zcode", self.quota.zcode.clone())
                        .into_any_element(),
                    self.quota_card("OpenCode free", "opencode", self.quota.opencode.clone())
                        .into_any_element(),
                ]),
        );

        /* KPI row */
        let mut fresh = 0i64;
        let mut cache = 0i64;
        let mut output = 0i64;
        let mut reasoning = 0i64;
        for r in &self.daily {
            fresh += r.fresh_in;
            cache += r.cache_read;
            output += r.output;
            reasoning += r.reasoning;
        }
        /* range filter — nằm cùng hàng tiêu đề "Thống kê sử dụng" */
        let mut range_buttons: Vec<AnyElement> = Vec::new();
        for range in [Range::Today, Range::Week, Range::Month, Range::Ninety, Range::All] {
            let active = self.range == range;
            range_buttons.push(
                div()
                    .id(SharedString::from(format!("range-{}", range.label())))
                    .px_2()
                    .py_1()
                    .rounded_md()
                    .cursor_pointer()
                    .text_xs()
                    .when(active, |s| s.bg(rgb(C_VIOLET_DIM)).text_color(rgb(C_TEXT)))
                    .when(!active, |s| s.text_color(rgb(C_MUTED)))
                    .hover(|s| s.text_color(rgb(C_TEXT)))
                    .child(range.label())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.range = range;
                        this.load_daily(cx);
                    }))
                    .into_any_element(),
            );
        }

        content = content.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Thống kê sử dụng"),
                )
                .child(div().flex().items_center().gap_1().children(range_buttons)),
        );

        content = content.child(
            div()
                .flex()
                .gap_3()
                .children([
                    self.kpi_card("Input", &fmt_tokens(fresh), C_EMERALD)
                        .into_any_element(),
                    self.kpi_card("Input Cache", &fmt_tokens(cache), C_AMBER)
                        .into_any_element(),
                    self.kpi_card("Output", &fmt_tokens(output), C_CYAN)
                        .into_any_element(),
                    self.kpi_card("Thinking", &fmt_tokens(reasoning), C_VIOLET)
                        .into_any_element(),
                ]),
        );

        /* chart */

        // Mỗi bucket vẽ 2 cột cạnh nhau (Claude / OpenCode) khác màu; chiều cao
        // theo tổng input (mới + cache đọc). Bucket rỗng bị lọc hẳn.
        let input_of = |r: &DailyRow| r.fresh_in + r.cache_read;
        // Nguồn cố định theo thứ tự hiển thị (Claude trước, OpenCode sau).
        let series: Vec<(String, String, u32)> = self
            .sources
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let color = match s.id.as_str() {
                    crate::claude::CLAUDE_SOURCE_ID => C_CYAN,
                    crate::opencode::OPENCODE_SOURCE_ID => C_VIOLET,
                    // Snapshot máy khác: palette riêng để 4 series không trùng màu.
                    _ => [C_EMERALD, C_AMBER, C_RED, C_CYAN, C_VIOLET]
                        [i.saturating_sub(2) % 5],
                };
                (s.id.clone(), s.label.clone(), color)
            })
            .collect();
        // Các bucket có data: hợp mọi ngày/giờ của mọi nguồn.
        let bars: Vec<&DailyRow> = self.daily.iter().filter(|r| input_of(r) > 0).collect();
        // Trần của trục Y là tổng của một bucket (2 cột cộng lại) để so sánh được.
        let max_total = bars
            .iter()
            .map(|r| {
                series
                    .iter()
                    .map(|(id, _, _)| {
                        self.daily_by_source
                            .get(id)
                            .and_then(|rows| rows.iter().find(|x| x.date == r.date))
                            .map(input_of)
                            .unwrap_or(0)
                    })
                    .sum::<i64>()
            })
            .max()
            .unwrap_or(0);
        const CHART_H: f32 = 170.0;
        let scale = if max_total > 0 {
            CHART_H / max_total as f32
        } else {
            0.0
        };
        let step = if bars.len() > 16 {
            (bars.len() / 8).max(1)
        } else {
            1
        };
        let len = bars.len();

        let mut plot = div()
            .flex_1()
            .min_w_0()
            .h_full()
            .relative()
            .flex()
            .items_end()
            .gap_1();
        // Trục ngang đậm ở đáy (đường cơ sở) để tách biểu đồ khỏi nhãn ngày.
        plot = plot.child(
            div()
                .absolute()
                .bottom_0()
                .left_0()
                .right_0()
                .h(px(1.))
                .bg(rgba(0x8b93a780)),
        );
        // Gridline mờ nét đứt ở các mốc 25/50/75/100% (mốc 0 trùng trục đáy).
        for frac in [0.25f32, 0.5, 0.75, 1.0] {
            plot = plot.child(
                div()
                    .absolute()
                    .bottom(px(CHART_H * frac))
                    .left_0()
                    .right_0()
                    .border_t_1()
                    .border_dashed()
                    // rgba() nhận 0xRRGGBBAA; alpha 0x4d ≈ 30% như strokeDasharray cũ.
                    .border_color(rgba(0x62728f4d)),
            );
        }
        for (i, r) in bars.into_iter().enumerate() {
            let show_label = i % step == 0 || i + 1 == len;
            // 2 cột mảnh cạnh nhau trong một ô bucket.
            let mut columns: Vec<AnyElement> = Vec::new();
            // Dữ liệu cho tooltip: đúng số token từng nguồn trong bucket này.
            let mut tip_rows: Vec<(u32, String, i64)> = Vec::with_capacity(series.len());
            for (id, label, color) in &series {
                let v = self
                    .daily_by_source
                    .get(id)
                    .and_then(|rows| rows.iter().find(|x| x.date == r.date))
                    .map(input_of)
                    .unwrap_or(0);
                tip_rows.push((*color, label.clone(), v));
                columns.push(bar_column(v as f32 * scale, *color).into_any_element());
            }
            let tip_total: i64 = tip_rows.iter().map(|(_, _, v)| *v).sum();
            let tip_date = r.date.clone();
            // Cột dùng flex_1 + min_w_0; nhãn ngày tuyệt đối nằm dưới đáy nên
            // chữ không kéo rộng cột.
            plot = plot.child(
                div()
                    .id(("bar", i))
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .relative()
                    .flex()
                    .flex_col()
                    .justify_end()
                    .items_center()
                    // Hover vào cột (hoặc khoảng trống cùng bucket) → tooltip
                    // hiện chính xác token từng nguồn, ví dụ:
                    //   Claude Code   25.20M
                    //   OpenCode     700.0K
                    .tooltip(move |window, cx| {
                        let date = tip_date.clone();
                        let rows = tip_rows.clone();
                        gpui_kit::component::tooltip::Tooltip::element(move |_, _| {
                            div()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .min_w(px(178.))
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(rgb(C_MUTED))
                                        .child(date.clone()),
                                )
                                .children(rows.iter().map(|(color, label, value)| {
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap_3()
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap_2()
                                                .child(
                                                    div()
                                                        .size(px(7.))
                                                        .rounded_full()
                                                        .bg(rgb(*color)),
                                                )
                                                .child(
                                                    div()
                                                        .text_xs()
                                                        .text_color(rgb(C_TEXT))
                                                        .child(label.clone()),
                                                ),
                                        )
                                        .child(
                                            div()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .child(fmt_tokens(*value)),
                                        )
                                }))
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap_3()
                                        .pt_1()
                                        .mt_1()
                                        .border_t_1()
                                        .border_color(rgb(C_BORDER))
                                        .child(
                                            div()
                                                .text_xs()
                                                .text_color(rgb(C_MUTED))
                                                .child("Tổng"),
                                        )
                                        .child(
                                            div()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .child(fmt_tokens(tip_total)),
                                        ),
                                )
                        })
                        .build(window, cx)
                    })
                    .child(
                        div()
                            .w_full()
                            .flex()
                            .items_end()
                            .justify_center()
                            .gap(px(2.))
                            .children(columns),
                    )
                    .child(
                        div()
                            .absolute()
                            .bottom(px(-18.))
                            .left_0()
                            .right_0()
                            .text_xs()
                            .text_color(rgb(C_MUTED))
                            .text_center()
                            // Cột hẹp (khung nhiều bucket) khiến "12/08" xuống dòng
                            // từng ký tự thành chữ dựng đứng — cấm wrap.
                            .whitespace_nowrap()
                            .child(if show_label {
                                fmt_short_date(&r.date)
                            } else {
                                String::new()
                            }),
                    ),
            );
        }

        // Trục Y: 4 vạch chia từ 0 → mốc làm tròn đẹp (1/1.2/1.5/…/8 × 10^n),
        // nhãn dạng "58M" cho khỏi dài.
        let axis_max = nice_axis_max(max_total as f64);
        let mut y_axis = div().w(px(44.)).h_full().relative().flex_shrink_0();
        for frac in [0.0f32, 0.25, 0.5, 0.75, 1.0] {
            let v = axis_max * frac as f64;
            y_axis = y_axis.child(
                div()
                    .absolute()
                    .bottom(px(CHART_H * frac - 7.0))
                    .left_0()
                    .right_0()
                    .text_xs()
                    .text_color(rgb(C_DIM))
                    .child(axis_label(v)),
            );
        }

        let chart = div()
            .h(px(230.))
            .pb(px(18.)) // chừa chỗ cho nhãn ngày (định vị tuyệt đối)
            .w_full()
            .flex()
            .items_end()
            .gap_2()
            .child(y_axis)
            // Trục dọc mảnh ngăn nhãn Y với vùng cột.
            .child(div().h(px(CHART_H)).w(px(1.)).bg(rgba(0x8b93a780)))
            .child(plot);

        content = content.child(
            card!()
                .p_4()
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child("Token theo thời gian"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(rgb(C_MUTED))
                                .child("tổng input (mới + cache đọc)"),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_4()
                        .children(series.iter().map(|(_, label, color)| {
                            legend_dot(*color, label.clone()).into_any_element()
                        })),
                )
                .child(if self.daily_loading && self.daily.is_empty() {
                    div()
                        .h(px(230.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_sm()
                        .text_color(rgb(C_MUTED))
                        .child("Đang tải…")
                        .into_any_element()
                } else if let Some(err) = &self.daily_error {
                    error_box(err).into_any_element()
                } else if self.daily.is_empty() {
                    empty_box("Chưa có dữ liệu token trong khoảng này").into_any_element()
                } else {
                    chart.into_any_element()
                }),
        );

        if self.hidden_empty > 0 {
            content = content.child(
                div()
                    .text_xs()
                    .text_color(rgb(C_DIM))
                    .child(format!(
                        "{} phiên rỗng đang bị ẩn khỏi danh sách.",
                        self.hidden_empty
                    )),
            );
        }

        content
    }

    fn quota_card(&self, title: &'static str, provider: &'static str, snap: Value) -> impl IntoElement {
        let configured = snap
            .get("configured")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let error = snap.get("error").and_then(Value::as_str).map(str::to_string);

        let mut pct = 0.0f32;
        let mut main = "—".to_string();
        let mut line = "chưa cấu hình".to_string();
        let mut color = C_MUTED;
        // Thanh hạn mức chi tiết (5h / tuần / tháng) — chỉ hiện khi provider có.
        let mut meters: Vec<LimitMeter> = Vec::new();

        if configured && error.is_none() {
            match provider {
                "ollama" => {
                    if let Some(rem) = digf(&snap, &["credits", "remainingUsd"]) {
                        main = format!("${rem:.2}");
                        line = digs(&snap, &["credits", "periodUntil"])
                            .map(|d| format!("hết hạn {d}"))
                            .unwrap_or_else(|| "credit còn lại".to_string());
                        pct = digf(&snap, &["credits", "pctRemaining"])
                            .unwrap_or(0.0)
                            .clamp(0.0, 100.0) as f32;
                        color = C_EMERALD;
                    } else {
                        meters = ollama_meters(&snap);
                        // Không lặp lại % phiên 5h ở đầu card nữa — chỉ hiện các thanh.
                        main = String::new();
                        line = String::new();
                        color = C_VIOLET;
                        if meters.is_empty() {
                            if let Some(r) = digf(&snap, &["requests7d"]) {
                                main = fmt_int(r as i64);
                                line = "request / 7 ngày".to_string();
                                color = C_CYAN;
                            }
                        }
                    }
                }
                "commandcode" => {
                    // CommandCode dùng window 5h + tuần như Ollama, không phải credit.
                    meters = commandcode_meters(&snap);
                    main = String::new();
                    line = String::new();
                    color = C_VIOLET;
                    // `limited` = gói có áp window limit (false = unlimited), KHÔNG phải
                    // đã chạm giới hạn; chạm giới hạn thật là `exceeded` của từng window.
                    let exceeded: Vec<&str> = meters
                        .iter()
                        .filter(|m| m.exceeded)
                        .map(|m| m.label.as_str())
                        .collect();
                    if !exceeded.is_empty() {
                        line = format!("đã chạm giới hạn {}", exceeded.join(" + "));
                        color = C_RED;
                    } else if meters.is_empty() {
                        // Không có window limit → hiện credit còn lại như trước.
                        if let Some(t) = digf(&snap, &["credits", "totalRemaining"]) {
                            main = format!("${t:.2}");
                            line = "credit còn lại".to_string();
                            color = C_EMERALD;
                        }
                    }
                }
                "zcode" => {
                    if let Some(u) = digf(&snap, &["pctUsed"]) {
                        main = format!("{u:.0}%");
                        pct = u as f32;
                        color = C_VIOLET;
                        line = digs(&snap, &["level"]).unwrap_or_else(|| "mức sử dụng".to_string());
                    }
                }
                "opencode" => {
                    let used = digf(&snap, &["totalRequests"]).unwrap_or(0.0);
                    let limit = digf(&snap, &["dailyLimit"]).unwrap_or(0.0);
                    main = format!("{} / {}", fmt_int(used as i64), fmt_int(limit as i64));
                    pct = if limit > 0.0 {
                        (used / limit * 100.0) as f32
                    } else {
                        0.0
                    };
                    color = C_CYAN;
                    line = "request hôm nay".to_string();
                }
                _ => {}
            }
        } else if let Some(e) = &error {
            line = trunc(e, 60);
            color = C_RED;
        }

        let status_color = if !configured {
            C_DIM
        } else if error.is_some() {
            C_RED
        } else {
            C_EMERALD
        };

        card!()
            .flex_1()
            .min_w_0()
            .p_4()
            .flex()
            .flex_col()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(C_MUTED))
                            .child(title.to_string()),
                    )
                    .child(div().size(px(7.)).rounded_full().bg(rgb(status_color))),
            )
            // Khi có thanh hạn mức riêng thì không lặp lại số % lớn ở đầu card.
            .when(!main.is_empty(), |this| {
                this.child(
                    div()
                        .text_2xl()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(color))
                        .child(main),
                )
            })
            .when(meters.is_empty(), |this| {
                this.child(bar(pct, color))
                    .child(div().text_xs().text_color(rgb(C_DIM)).child(line.clone()))
            })
            .when(!meters.is_empty(), |this| {
                this.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .children(meters.into_iter().map(|m| {
                            div()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            div()
                                                .text_xs()
                                                .text_color(rgb(C_MUTED))
                                                .child(m.label),
                                        )
                                        .child(
                                            div()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(rgb(bar_color(m.pct)))
                                                .child(format!("{:.0}%", m.pct)),
                                        ),
                                )
                                .child(bar(m.pct, bar_color(m.pct)))
                                .when(!m.reset.is_empty(), |this| {
                                    this.child(
                                        div()
                                            .text_xs()
                                            .text_color(rgb(C_DIM))
                                            .child(m.reset),
                                    )
                                })
                        })),
                )
            })
            // Chữ phụ (lỗi / giới hạn / credit) — chỉ khi có nội dung.
            .when(!line.is_empty(), |this| {
                this.child(div().text_xs().text_color(rgb(C_DIM)).child(line))
            })
    }

    fn kpi_card(&self, label: &'static str, value: &str, color: u32) -> impl IntoElement {
        card!()
            .flex_1()
            .min_w_0()
            .p_4()
            .flex()
            .flex_col()
            .gap_1()
            .child(div().text_xs().text_color(rgb(C_MUTED)).child(label))
            .child(
                div()
                    .text_2xl()
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(color))
                    .child(value.to_string()),
            )
    }

    fn render_sessions(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let page_size = 6usize;
        let total = self.sessions.len();
        let max_page = if total == 0 {
            0
        } else {
            (total - 1) / page_size
        };
        if self.session_page > max_page {
            self.session_page = max_page;
        }
        let start = self.session_page * page_size;
        let end = (start + page_size).min(total);

        let mut list: Vec<AnyElement> = Vec::new();
        for (source, row) in &self.sessions[start..end] {
            list.push(self.session_card(row, source, cx).into_any_element());
        }

        let list_panel = div()
            .flex()
            .flex_col()
            .gap_3()
            .when(self.detail.is_some(), |s| s.w(px(430.)).flex_shrink_0())
            .when(self.detail.is_none(), |s| s.w_full())
            .child(
                card!()
                    .p_3()
                    .flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(Input::new(&self.search).w_full()),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(C_MUTED))
                            .child(format!("{} phiên", total)),
                    )
                    .child(
                        Button::new("prev")
                            .label("‹")
                            .small()
                            .disabled(self.session_page == 0)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.session_page = this.session_page.saturating_sub(1);
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(C_MUTED))
                            .child(format!("{}/{}", self.session_page + 1, max_page + 1)),
                    )
                    .child(
                        Button::new("next")
                            .label("›")
                            .small()
                            .disabled(self.session_page >= max_page)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.session_page = (this.session_page + 1).min(
                                    this.sessions.len().saturating_sub(1) / 6,
                                );
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .when(self.sessions_loading && self.sessions.is_empty(), |s| {
                        s.child(
                            div()
                                .p_8()
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_sm()
                                .text_color(rgb(C_MUTED))
                                .child("Đang tải phiên…"),
                        )
                    })
                    .when_some(self.sessions_error.clone(), |s, err| {
                        s.child(error_box(&err))
                    })
                    .when(
                        !self.sessions_loading
                            && self.sessions.is_empty()
                            && self.sessions_error.is_none(),
                        |s| s.child(empty_box("Không có phiên nào khớp bộ lọc")),
                    )
                    .children(list),
            );

        let body = div()
            .p_5()
            .flex()
            .gap_4()
            .items_start()
            .child(list_panel);

        if self.detail.is_some() {
            body.child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(self.render_detail(cx)),
            )
        } else {
            body
        }
    }

    fn session_card(
        &self,
        row: &SessionRow,
        source: &str,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let id = row.id.clone();
        let source = source.to_string();
        let is_open = self
            .detail
            .as_ref()
            .map(|d| d.id == row.id)
            .unwrap_or(false);
        let title = row
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "(không tiêu đề)".to_string());
        let dir = row
            .directory
            .clone()
            .unwrap_or_else(|| "(không rõ thư mục)".to_string());

        let mut model_chips: Vec<AnyElement> = Vec::new();
        for m in row.models.iter().take(3) {
            model_chips.push(chip(m.clone(), C_VIOLET).into_any_element());
        }

        card!()
            .id(SharedString::from(format!("sess-{}", row.id)))
            .p_3()
            .flex()
            .flex_col()
            .gap_2()
            .cursor_pointer()
            .when(is_open, |s| s.border_color(rgb(C_VIOLET)).bg(rgb(C_SURFACE2)))
            .hover(|s| s.border_color(rgb(C_VIOLET_DIM)))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.open_detail(id.clone(), source.clone(), cx);
            }))
            .child(
                div()
                    .flex()
                    .items_start()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_sm()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(trunc(&title, 90)),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(C_DIM))
                            .child(rel_time(row.updated)),
                    ),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(rgb(C_MUTED))
                    .child(trunc(&dir, 120)),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .children(model_chips)
                    .child(chip(
                        format!("{} request", fmt_int(row.req_count)),
                        C_MUTED,
                    ))
                    .when(row.agent_count > 0, |s| {
                        s.child(chip(
                            format!("{} agent", row.agent_count),
                            C_CYAN,
                        ))
                    }),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_4()
                    .child(metric_inline("vào", &fmt_tokens(row.input_tokens), C_CYAN))
                    .child(metric_inline("ra", &fmt_tokens(row.output_tokens), C_EMERALD))
                    .child(metric_inline("cache", &fmt_tokens(row.cache_read), C_VIOLET))
                    .child(metric_inline("tool", &fmt_int(row.tool_calls), C_AMBER)),
            )
    }

    fn render_detail(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(d) = &self.detail else {
            return div().into_any_element();
        };

        let mut children: Vec<AnyElement> = Vec::new();

        children.push(
            div()
                .flex()
                .items_start()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(trunc(
                                    d.detail
                                        .as_ref()
                                        .and_then(|x| x.title.clone())
                                        .filter(|t| !t.trim().is_empty())
                                        .as_deref()
                                        .unwrap_or("(không tiêu đề)"),
                                    80,
                                )),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(rgb(C_MUTED))
                                .child(trunc(
                                    d.detail
                                        .as_ref()
                                        .and_then(|x| x.directory.clone())
                                        .as_deref()
                                        .unwrap_or("(không rõ thư mục)"),
                                    100,
                                )),
                        ),
                )
                .child(
                    Button::new("close-detail")
                        .label("Đóng")
                        .small()
                        .on_click(cx.listener(|this, _, _, cx| this.close_detail(cx))),
                )
                .into_any_element(),
        );

        if d.loading {
            children.push(
                div()
                    .p_6()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_sm()
                    .text_color(rgb(C_MUTED))
                    .child("Đang tải chi tiết…")
                    .into_any_element(),
            );
        }
        if let Some(err) = &d.error {
            children.push(error_box(err).into_any_element());
        }

        if let Some(detail) = &d.detail {
            children.push(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(chip(detail.task_type.clone(), C_VIOLET))
                    .child(chip(format!("tạo {}", rel_time(detail.created)), C_MUTED))
                    .child(chip(format!("cập nhật {}", rel_time(detail.updated)), C_MUTED))
                    .into_any_element(),
            );

            /* live totals */
            if let Some(live) = &d.live {
                children.push(
                    card!()
                        .p_3()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(div().text_xs().text_color(rgb(C_MUTED)).child("Live"))
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap_1()
                                        .child(
                                            div()
                                                .size(px(7.))
                                                .rounded_full()
                                                .bg(rgb(if live.running { C_EMERALD } else { C_DIM })),
                                        )
                                        .child(
                                            div().text_xs().text_color(rgb(C_MUTED)).child(
                                                if live.live {
                                                    if live.running { "đang chạy" } else { "đang chờ" }
                                                } else {
                                                    "không realtime"
                                                },
                                            ),
                                        ),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .gap_4()
                                .child(metric_inline(
                                    "request",
                                    &fmt_int(live.totals.req_count),
                                    C_VIOLET,
                                ))
                                .child(metric_inline(
                                    "vào",
                                    &fmt_tokens(live.totals.input_tokens),
                                    C_CYAN,
                                ))
                                .child(metric_inline(
                                    "ra",
                                    &fmt_tokens(live.totals.output_tokens + live.totals.reasoning_tokens),
                                    C_EMERALD,
                                ))
                                .when_some(live.latest.as_ref().and_then(|l| l.gen_tok_s), |s, tps| {
                                    s.child(metric_inline("tok/s", &fmt_int(tps), C_AMBER))
                                }),
                        )
                        .when_some(live.reason.clone(), |s, reason| {
                            s.child(div().text_xs().text_color(rgb(C_DIM)).child(trunc(&reason, 120)))
                        })
                        .into_any_element(),
                );
            }

            /* context window */
            if let Some(w) = &d.window_info {
                children.push(
                    card!()
                        .p_3()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(rgb(C_MUTED))
                                        .child("Context window"),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(rgb(C_MUTED))
                                        .child(format!(
                                            "{} / {} ({}%)",
                                            fmt_tokens(w.used),
                                            fmt_tokens(w.limit),
                                            w.pct
                                        )),
                                ),
                        )
                        .child(bar(
                            w.pct as f32,
                            if w.pct >= 90 {
                                C_RED
                            } else if w.pct >= 70 {
                                C_AMBER
                            } else {
                                C_VIOLET
                            },
                        ))
                        .when_some(w.model_id.clone(), |s, m| {
                            s.child(div().text_xs().text_color(rgb(C_DIM)).child(m))
                        })
                        .into_any_element(),
                );
            }

            /* totals grid */
            children.push(
                div()
                    .flex()
                    .gap_2()
                    .children([
                        stat_box("Request", &fmt_int(detail.totals.req_count), C_VIOLET)
                            .into_any_element(),
                        stat_box("Input", &fmt_tokens(detail.totals.input_tokens), C_CYAN)
                            .into_any_element(),
                        stat_box(
                            "Output",
                            &fmt_tokens(detail.totals.output_tokens),
                            C_EMERALD,
                        )
                        .into_any_element(),
                        stat_box("Cache", &fmt_tokens(detail.totals.cache_read), C_VIOLET)
                            .into_any_element(),
                        stat_box("Tool", &fmt_int(detail.totals.tool_calls), C_AMBER)
                            .into_any_element(),
                    ])
                    .into_any_element(),
            );

            /* models */
            if !detail.models.is_empty() {
                let mut rows: Vec<AnyElement> = Vec::new();
                for m in detail.models.iter().take(8) {
                    rows.push(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_xs()
                                    .child(trunc(&m.model_id, 46)),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(C_MUTED))
                                    .child(format!(
                                        "{} req · {} in · {} out",
                                        fmt_int(m.req_count),
                                        fmt_tokens(m.fresh_in + m.cache_read),
                                        fmt_tokens(m.output + m.reasoning)
                                    )),
                            )
                            .into_any_element(),
                    );
                }
                children.push(section("Model", rows).into_any_element());
            }

            /* tools */
            if !detail.tools.is_empty() {
                let mut rows: Vec<AnyElement> = Vec::new();
                for t in detail.tools.iter().take(10) {
                    rows.push(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_xs()
                                    .child(trunc(&t.name, 40)),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(C_MUTED))
                                    .child(format!(
                                        "{} call · {} err · {}",
                                        fmt_int(t.calls),
                                        fmt_int(t.errors),
                                        fmt_ms(t.dur_ms)
                                    )),
                            )
                            .into_any_element(),
                    );
                }
                children.push(section("Tool", rows).into_any_element());
            }

            /* agents */
            if !detail.agents.is_empty() {
                let mut rows: Vec<AnyElement> = Vec::new();
                for a in detail.agents.iter().take(10) {
                    rows.push(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_xs()
                                    .child(trunc(
                                        a.title
                                            .clone()
                                            .or(a.agent_name.clone())
                                            .as_deref()
                                            .unwrap_or("(agent)"),
                                        50,
                                    )),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(C_MUTED))
                                    .child(format!(
                                        "{} req · {} tok",
                                        fmt_int(a.req_count),
                                        fmt_tokens(a.input_tokens + a.output_tokens)
                                    )),
                            )
                            .into_any_element(),
                    );
                }
                children.push(section("Agent", rows).into_any_element());
            }

            /* turns */
            if !detail.turns.is_empty() {
                let mut rows: Vec<AnyElement> = Vec::new();
                for t in detail.turns.iter().take(12) {
                    rows.push(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_xs()
                                    .child(trunc(&t.turn_id, 30)),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(C_MUTED))
                                    .child(format!(
                                        "{} req · {} in · {} out",
                                        fmt_int(t.req_count),
                                        fmt_tokens(t.input_tokens + t.cache_read),
                                        fmt_tokens(t.output_tokens + t.reasoning_tokens)
                                    )),
                            )
                            .into_any_element(),
                    );
                }
                children.push(section("Turn", rows).into_any_element());
            }
        }

        /* context transcript */
        let show_context = d.show_context;
        let context = d.context.as_ref();
        children.push(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Transcript"),
                )
                .child(
                    Button::new("toggle-context")
                        .label(if show_context { "Ẩn" } else { "Hiện" })
                        .small()
                        .on_click(cx.listener(|this, _, _, cx| {
                            if let Some(d) = &mut this.detail {
                                d.show_context = !d.show_context;
                            }
                            cx.notify();
                        })),
                )
                .into_any_element(),
        );

        if show_context {
            match context {
                Some(ctx) if ctx.available => {
                    let mut msgs: Vec<AnyElement> = Vec::new();
                    for m in ctx.messages.iter().rev().take(24).rev() {
                        let mut text = String::new();
                        for p in &m.parts {
                            match p {
                                ContextPart::Text { text: t }
                                | ContextPart::Reasoning { text: t }
                                | ContextPart::System { text: t } => {
                                    text.push_str(t);
                                    text.push('\n');
                                }
                                ContextPart::Tool { tool_name, output, .. } => {
                                    text.push_str(&format!("[tool] {tool_name}"));
                                    if let Some(o) = output {
                                        text.push_str(&format!(" → {}", trunc(o, 120)));
                                    }
                                    text.push('\n');
                                }
                            }
                        }
                        let color = match m.role.as_str() {
                            "user" => C_CYAN,
                            "assistant" => C_VIOLET,
                            _ => C_MUTED,
                        };
                        msgs.push(
                            card!()
                                .p_2()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            div()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(rgb(color))
                                                .child(m.role.clone()),
                                        )
                                        .child(
                                            div().text_xs().text_color(rgb(C_DIM)).child(
                                                m.time.map(rel_time).unwrap_or_default(),
                                            ),
                                        ),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(rgb(C_TEXT))
                                        .child(trunc(&text, 600)),
                                )
                                .into_any_element(),
                        );
                    }
                    children.push(
                        div()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .children(msgs)
                            .into_any_element(),
                    );
                }
                Some(ctx) => {
                    children.push(
                        empty_box(
                            ctx.reason
                                .as_deref()
                                .unwrap_or("Transcript không khả dụng cho nguồn này"),
                        )
                        .into_any_element(),
                    );
                }
                None => {
                    children.push(empty_box("Chưa tải được transcript").into_any_element());
                }
            }
        }

        card!()
            .p_4()
            .flex()
            .flex_col()
            .gap_3()
            .children(children)
            .into_any_element()
    }

    fn render_keys_modal(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let mut fields: Vec<AnyElement> = Vec::new();
        for (i, name) in KEY_NAMES.iter().enumerate() {
            let configured = self.keys_configured[i];
            fields.push(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(C_MUTED))
                                    .child(name.to_uppercase()),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(if configured { C_EMERALD } else { C_DIM }))
                                    .child(if configured {
                                        "đã cấu hình"
                                    } else {
                                        "chưa có"
                                    }),
                            ),
                    )
                    .child(Input::new(&self.key_inputs[i]).w_full())
                    .into_any_element(),
            );
        }

        div()
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(rgba(0x000000aa))
            .child(
                card!()
                    .w(px(520.))
                    .p_5()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_base()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("Provider API keys"),
                            )
                            .child(
                                Button::new("keys-close")
                                    .label("Đóng")
                                    .small()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.keys_open = false;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(C_MUTED))
                            .child("Key lưu cục bộ trong provider-keys.json, không bao giờ hiển thị lại."),
                    )
                    .children(fields)
                    .when_some(self.key_msg.clone(), |s, msg| {
                        s.child(div().text_xs().text_color(rgb(C_EMERALD)).child(msg))
                    })
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap_2()
                            .child(
                                Button::new("keys-cancel")
                                    .label("Huỷ")
                                    .small()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.keys_open = false;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                Button::new("keys-save")
                                    .label("Lưu")
                                    .small()
                                    .primary()
                                    .on_click(cx.listener(|this, _, _, cx| this.save_keys(cx))),
                            ),
                    ),
            )
    }
}

/* ---------- small ui helpers ---------- */


fn bar(pct: f32, color: u32) -> impl IntoElement {
    let p = pct.clamp(0.0, 100.0);
    div()
        .h(px(6.))
        .w_full()
        .flex()
        .bg(rgb(C_SURFACE2))
        .rounded_full()
        .overflow_hidden()
        .child(
            div()
                .h_full()
                .flex_grow(p)
                .bg(rgb(color))
                .rounded_full(),
        )
        .child(div().h_full().flex_grow(100.0 - p).bg(rgb(C_SURFACE2)))
}

fn legend_dot(color: u32, label: impl Into<SharedString>) -> impl IntoElement {
    div()
        .flex()
        .items_center()
        .gap_1()
        .child(div().size(px(7.)).rounded_full().bg(rgb(color)))
        .child(div().text_xs().text_color(rgb(C_MUTED)).child(label.into()))
}

fn chip(text: String, color: u32) -> impl IntoElement {
    div()
        .px_2()
        .py(px(2.))
        .rounded_md()
        .bg(rgb(C_SURFACE2))
        .text_xs()
        .text_color(rgb(color))
        .child(text)
}

fn metric_inline(label: &'static str, value: &str, color: u32) -> impl IntoElement {
    div()
        .flex()
        .flex_col()
        .child(div().text_xs().text_color(rgb(C_DIM)).child(label))
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(color))
                .child(value.to_string()),
        )
}

fn stat_box(label: &'static str, value: &str, color: u32) -> impl IntoElement {
    card!()
        .flex_1()
        .min_w_0()
        .p_2()
        .flex()
        .flex_col()
        .gap_1()
        .child(div().text_xs().text_color(rgb(C_MUTED)).child(label))
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(color))
                .child(value.to_string()),
        )
}

fn section(title: &'static str, rows: Vec<AnyElement>) -> impl IntoElement {
    card!()
        .p_3()
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .text_xs()
                .text_color(rgb(C_MUTED))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title),
        )
        .children(rows)
}

fn error_box(msg: &str) -> impl IntoElement {
    div()
        .p_3()
        .rounded_md()
        .border_1()
        .border_color(rgb(C_RED))
        .bg(rgb(0x2a1114))
        .text_xs()
        .text_color(rgb(C_RED))
        .child(msg.to_string())
}

fn empty_box(msg: &str) -> impl IntoElement {
    div()
        .p_8()
        .rounded_md()
        .border_1()
        .border_color(rgb(C_BORDER))
        .flex()
        .items_center()
        .justify_center()
        .text_sm()
        .text_color(rgb(C_MUTED))
        .child(msg.to_string())
}

/* ---------- entry ---------- */

/// Kiểm tra headless: mở từng nguồn, chạy các query chính và in kết quả.
/// Dùng khi debug/CI: `zuv-server --selftest`.
pub fn selftest() {
    let sources = sources::list_sources();
    println!("sources: {}", sources.len());
    for src in &sources {
        println!("- {} ({:?}) {} bytes", src.label, src.kind, src.size_bytes);
    }
    for src in &sources {
        println!("\n== {} ==", src.id);
        let conn = match sources::open_source(&src.id) {
            Ok(c) => c,
            Err(e) => {
                println!("  open: LỖI {e}");
                continue;
            }
        };
        let db = match conn.lock() {
            Ok(d) => d,
            Err(_) => {
                println!("  lock: LỖI");
                continue;
            }
        };
        let opts = ListSessionsOpts {
            q: None,
            from: None,
            include_sub: false,
        };
        let list = queries::list_sessions(&db, &opts);
        println!(
            "  sessions: {} (ẩn {})",
            list.sessions.len(),
            list.hidden_empty
        );
        let rows = queries::usage_timeline(
            &db,
            &TimelineOpts {
                mode: TimelineMode::Day,
                count: 7,
                today_only: false,
            },
            None,
        );
        let total: i64 = rows.iter().map(|r| r.fresh_in + r.cache_read + r.output).sum();
        println!("  daily(7d): {} buckets, {} token", rows.len(), total);
        if let Some(s) = list.sessions.first() {
            match queries::get_session_detail(&db, &s.id) {
                Ok(d) => println!(
                    "  detail {}: {} model, {} turn, {} tool, {} agent",
                    d.id,
                    d.models.len(),
                    d.turns.len(),
                    d.tools.len(),
                    d.agents.len()
                ),
                Err(e) => println!("  detail: LỖI {e}"),
            }
            let ctx = queries::get_session_context(&db, &s.id, 10, None);
            println!(
                "  context: {}",
                ctx.map(|c| format!("{} msg", c.messages.len()))
                    .unwrap_or_else(|e| format!("LỖI {e}"))
            );
            println!(
                "  live: running={} buckets={}",
                queries::get_live_feed(&db, &s.id, 60).running,
                queries::get_live_feed(&db, &s.id, 60).buckets.len()
            );
        }
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build();
    if let Ok(rt) = rt {
        let (o, c, z, oc) = rt.block_on(async {
            tokio::join!(
                crate::quota::ollama::get_ollama_quota_snapshot(),
                crate::quota::commandcode::get_command_code_quota_snapshot(),
                crate::quota::zcode::get_zcode_quota_snapshot(),
                crate::quota::opencode_free::get_opencode_free_quota_snapshot(),
            )
        });
        println!("\nquota:");
        for (name, v) in [
            ("ollama", o.unwrap_or(Value::Null)),
            ("commandcode", c),
            ("zcode", z),
            ("opencode", oc),
        ] {
            println!(
                "  {name}: configured={} error={}",
                v.get("configured").and_then(Value::as_bool).unwrap_or(false),
                v.get("error").and_then(Value::as_str).unwrap_or("-")
            );
            let meters = match name {
                "ollama" => ollama_meters(&v),
                "commandcode" => commandcode_meters(&v),
                _ => Vec::new(),
            };
            for m in meters {
                println!("    {}: {:.0}% {}", m.label, m.pct, m.reset);
            }
        }
    }
}

fn window_options(cx: &App) -> WindowOptions {
    let bounds = Bounds::centered(None, size(px(1280.), px(880.)), cx);
    // None: để hệ điều hành tự vẽ title bar native.
    #[cfg(target_os = "windows")]
    let (decorations, extra) = (None, WindowOptions::default());
    // GNOME/Wayland luôn ép client-side decoration; khai báo Client để X11
    // cũng không vẽ thêm titlebar hệ thống (tránh 2 thanh tiêu đề), và để
    // TitleBar của GPUI Kit tự vẽ nút minimize/maximize/close.
    #[cfg(not(target_os = "windows"))]
    let (decorations, extra) = (Some(WindowDecorations::Client), TitleBar::window_options());
    WindowOptions {
        titlebar: Some(TitlebarOptions {
            title: Some("ZCode Usage Viewer".into()),
            ..Default::default()
        }),
        // Trùng tên file .desktop để GNOME/Wayland lấy được tên + icon app
        // (không có app_id → cửa sổ hiện "Unknown" và icon mặc định).
        app_id: Some("zcode-usage-viewer".into()),
        window_decorations: decorations,
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        window_min_size: Some(size(px(1024.), px(640.))),
        ..extra
    }
}

pub fn run() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        // Đóng hết cửa sổ KHÔNG thoát app: icon tray vẫn chạy nền, menu tray
        // mở lại cửa sổ hoặc thoát hẳn (giống bản web + tray ngày trước).
        .with_quit_mode(QuitMode::Explicit)
        .run(|cx| {
            gpui_kit::init(cx);
            use gpui_kit::component::theme::{Theme, ThemeMode};
            Theme::change(ThemeMode::Dark, None, cx);
            let options = window_options(cx);
            let (handle, _view) = gpui_kit::open_window(options, cx, |window, cx| {
                cx.new(|cx| AppRoot::new(window, cx))
            })
            .expect("không mở được cửa sổ");
            start_tray(cx, handle);
        });
}

/// Chạy nền: poll lệnh tray trên foreground executor (tray chạy thread riêng).
fn start_tray(cx: &mut App, handle: AnyWindowHandle) {
    let rx = crate::tray::spawn();
    let last = std::rc::Rc::new(std::cell::RefCell::new(Some(handle)));
    cx.spawn(async move |cx| loop {
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                crate::tray::Command::Show => {
                    let existing = *last.borrow();
                    let activated = existing
                        .map(|h| {
                            h.update(cx, |_, window, _| window.activate_window())
                                .is_ok()
                        })
                        .unwrap_or(false);
                    if !activated {
                        let opened = cx.update(|app| {
                            let options = window_options(app);
                            gpui_kit::open_window(options, app, |window, cx| {
                                cx.new(|cx| AppRoot::new(window, cx))
                            })
                        });
                        match opened {
                            Ok((h, _)) => *last.borrow_mut() = Some(h),
                            Err(e) => eprintln!("[zuv] không mở lại được cửa sổ: {e}"),
                        }
                    }
                }
                crate::tray::Command::Quit => {
                    cx.update(|cx| cx.quit());
                    return;
                }
            }
        }
        cx.background_executor()
            .timer(Duration::from_millis(200))
            .await;
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn ollama_meters_hien_ca_5h_va_tuan_kem_reset() {
        let snap = serde_json::json!({
            "configured": true,
            "kind": "legacy",
            "session": { "usedPct": 100, "resetsAt": "2030-01-02T03:04:05Z" },
            "weekly": { "usedPct": 23.4, "resetsAt": "2030-01-09T00:00:00Z" }
        });
        let m = ollama_meters(&snap);
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].label, "5h");
        assert_eq!(m[1].label, "Tuần");
        assert!(
            m[0].reset.starts_with("Làm mới sau "),
            "phải kèm mốc reset: {:?}",
            m[0].reset
        );
        assert!(m[1].reset.starts_with("Làm mới sau "));
    }

    #[::core::prelude::v1::test]
    fn ollama_meters_rong_voi_goi_credit() {
        let snap = serde_json::json!({ "credits": { "remainingUsd": 4.2, "pctRemaining": 42 } });
        assert!(ollama_meters(&snap).is_empty());
    }

    #[::core::prelude::v1::test]
    fn commandcode_meters_dung_5h_va_tuan_khong_phai_credit() {
        let snap = serde_json::json!({
            "configured": true,
            "credits": { "totalRemaining": 12.5 },
            "fiveHour": { "pctUsed": 40, "resetsAtMs": 1_900_000_000_000i64 },
            "weekly": { "pctUsed": 10, "resetsAtMs": 1_900_500_000_000i64 },
            "monthly": { "pctUsed": 5, "resetsAtMs": 1_901_000_000_000i64 }
        });
        let m = commandcode_meters(&snap);
        assert_eq!(m.len(), 2, "chỉ 5h + tuần, không thêm tháng khi đã có 2 window");
        assert_eq!(m[0].label, "5h");
        assert_eq!(m[1].label, "Tuần");
        assert!(m[0].reset.starts_with("Làm mới sau "));
    }

    #[::core::prelude::v1::test]
    fn commandcode_exceeded_chi_khi_window_vuot_cap() {
        // `limited: true` chỉ nghĩa là gói có áp window limit — không phải đã chạm.
        let binh_thuong = serde_json::json!({
            "limited": true,
            "fiveHour": { "pctUsed": 10, "exceeded": false, "resetsAtMs": 1_900_000_000_000i64 },
            "weekly": { "pctUsed": 61, "exceeded": false, "resetsAtMs": 1_900_500_000_000i64 }
        });
        assert!(commandcode_meters(&binh_thuong).iter().all(|m| !m.exceeded));

        let vuot = serde_json::json!({
            "limited": true,
            "fiveHour": { "pctUsed": 100, "exceeded": true, "resetsAtMs": 1_900_000_000_000i64 },
            "weekly": { "pctUsed": 61, "exceeded": false, "resetsAtMs": 1_900_500_000_000i64 }
        });
        let m = commandcode_meters(&vuot);
        let ten: Vec<&str> = m.iter().filter(|m| m.exceeded).map(|m| m.label.as_str()).collect();
        assert_eq!(ten, ["5h"], "chỉ window vượt cap mới bị đánh dấu");
    }

    #[::core::prelude::v1::test]
    fn commandcode_meters_fallback_thang() {
        let snap = serde_json::json!({
            "monthly": { "pctUsed": 5, "resetsAtMs": 1_901_000_000_000i64 }
        });
        let m = commandcode_meters(&snap);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].label, "Tháng");
    }

    #[::core::prelude::v1::test]
    fn sum_daily_cong_don_theo_ngay() {
        let mk = |date: &str, fresh: i64, cache: i64| DailyRow {
            date: date.to_string(),
            fresh_in: fresh,
            cache_read: cache,
            output: 5,
            reasoning: 1,
            req_count: 2,
            agent_fresh_in: 0,
            tool_calls: 3,
        };
        let mut by = BTreeMap::new();
        by.insert(
            "claude-live".to_string(),
            vec![mk("2026-12-08", 100, 10), mk("2026-12-07", 1, 0)],
        );
        by.insert(
            "opencode-live".to_string(),
            vec![mk("2026-12-08", 50, 5), mk("2026-12-06", 7, 0)],
        );
        let merged = sum_daily(&by);
        assert_eq!(merged.len(), 3, "hợp các ngày của mọi nguồn");
        let d8 = merged.iter().find(|r| r.date == "2026-12-08").unwrap();
        assert_eq!(d8.fresh_in, 150);
        assert_eq!(d8.cache_read, 15);
        assert_eq!(d8.output, 10, "các trường khác cũng cộng");
        assert_eq!(d8.req_count, 4);
        // sắp theo ngày tăng dần nhờ BTreeMap
        assert_eq!(merged.first().unwrap().date, "2026-12-06");
    }

    #[::core::prelude::v1::test]
    fn nice_axis_max_chon_moc_dep() {
        assert_eq!(nice_axis_max(58_000_000.0), 60_000_000.0);
        assert_eq!(nice_axis_max(1.0), 1.0);
        assert_eq!(nice_axis_max(0.0), 1.0, "không chia cho 0");
        assert!(nice_axis_max(123.0) >= 123.0);
    }

    #[::core::prelude::v1::test]
    fn axis_label_gon_dung_don_vi() {
        assert_eq!(axis_label(58_000_000.0), "58M");
        assert_eq!(axis_label(1_200_000.0), "1.2M");
        assert_eq!(axis_label(15_000.0), "15K");
        assert_eq!(axis_label(0.0), "0");
        assert_eq!(axis_label(900.0), "900");
    }

    #[::core::prelude::v1::test]
    fn refresh_in_text_doc_dung_don_vi() {
        let day = chrono::Utc::now() + chrono::Duration::days(3);
        assert_eq!(refresh_in_text(day), "Làm mới sau 3 ngày");
        let hour = chrono::Utc::now() + chrono::Duration::hours(2);
        assert_eq!(refresh_in_text(hour), "Làm mới sau 2 giờ");
    }

    #[::core::prelude::v1::test]
    fn refresh_in_iso_doc_duoc_iso() {
        assert!(refresh_in_iso("2030-01-02T03:04:05Z").is_some());
        assert!(refresh_in_iso("không phải ngày").is_none());
    }
}
