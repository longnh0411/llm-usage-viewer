//! Trạng thái luồng định tuyến — port từ lib/router/flow.ts.
//! Ghi request router đang chạy (laser trên panel) + request vừa xong (biết
//! model nào trong combo thực sự phục vụ).

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_EVENTS: usize = 50;
const MAX_ACTIVE: usize = 100;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowEvent {
    pub requested: String,
    pub combo: Option<String>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub status: u16,
    pub ts: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowActive {
    pub id: i64,
    pub requested: String,
    pub combo: Option<String>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub started_at: i64,
}

struct FlowState {
    events: Vec<FlowEvent>,
    active: HashMap<i64, FlowActive>,
    next_id: i64,
}

fn state() -> &'static Mutex<FlowState> {
    static S: OnceLock<Mutex<FlowState>> = OnceLock::new();
    S.get_or_init(|| {
        Mutex::new(FlowState { events: Vec::new(), active: HashMap::new(), next_id: 1 })
    })
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

/// Bắt đầu 1 request — trả về id để đóng sau.
pub fn begin_flow(requested: &str, combo: Option<&str>, model: Option<&str>, provider: Option<&str>) -> i64 {
    let mut s = state().lock().unwrap();
    let id = s.next_id;
    s.next_id += 1;
    s.active.insert(
        id,
        FlowActive {
            id,
            requested: requested.to_string(),
            combo: combo.map(String::from),
            model: model.map(String::from),
            provider: provider.map(String::from),
            started_at: now_ms(),
        },
    );
    // Chặn rò rỉ nếu request treo — treo sẽ tự biến mất sau 2 phút (lấy oldest).
    if s.active.len() > MAX_ACTIVE {
        if let Some(oldest) = s.active.values().min_by_key(|a| a.started_at).cloned() {
            s.active.remove(&oldest.id);
        }
    }
    id
}

/// Cập nhật provider/model khi combo đã tìm ra model phục vụ được.
pub fn update_flow(id: i64, provider: Option<&str>, model: Option<&str>) {
    let mut s = state().lock().unwrap();
    if let Some(entry) = s.active.get_mut(&id) {
        if let Some(p) = provider {
            entry.provider = Some(p.to_string());
        }
        if let Some(m) = model {
            entry.model = Some(m.to_string());
        }
    }
}

/// Đóng 1 request và ghi lịch sử. Gọi nhiều lần chỉ ghi 1 lần.
pub fn end_flow(id: i64, requested: &str, combo: Option<String>, provider: Option<String>, model: Option<String>, status: u16) {
    let mut s = state().lock().unwrap();
    if s.active.remove(&id).is_none() {
        return;
    }
    s.events.insert(
        0,
        FlowEvent {
            requested: requested.to_string(),
            combo,
            model,
            provider,
            status,
            ts: now_ms(),
        },
    );
    s.events.truncate(MAX_EVENTS);
}

pub fn list_active() -> Vec<FlowActive> {
    state().lock().unwrap().active.values().cloned().collect()
}

pub fn list_flow() -> Vec<FlowEvent> {
    state().lock().unwrap().events.clone()
}

/// Dùng cho /api/router-flow.
pub fn flow_json() -> Value {
    serde_json::json!({
        "active": list_active(),
        "events": list_flow(),
    })
}
