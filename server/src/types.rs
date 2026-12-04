//! DTO của tầng query — port từ lib/types.ts + lib/types-daily.ts.
//! Quy ước: field có thể là `null` trong JSON → Option luôn serialize;
//! field có thể vắng hẳn (undefined) → Option + skip_serializing_if.

use serde::Serialize;

/* ---------- danh sách session ---------- */

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub id: String,
    /// title có thể NULL trong DB (bản TS passthrough null)
    pub title: Option<String>,
    /// <sub> khi là phiên subagent (task)
    pub parent_id: Option<String>,
    pub directory: Option<String>,
    pub created: i64,
    pub updated: i64,
    pub task_type: String,
    pub req_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub tool_calls: i64,
    pub models: Vec<String>,
    pub agent_count: i64,
    pub agent_req_count: i64,
    pub agent_fresh_in: i64,
    pub agent_out: i64,
    pub agent_cache_read: i64,
    /// Chỉ card cha mới có key `children` (bản TS là optional)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<SessionRow>>,
}

/* ---------- token theo ngày ---------- */

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DailyRow {
    pub date: String,
    pub fresh_in: i64,
    pub cache_read: i64,
    pub output: i64,
    pub reasoning: i64,
    pub req_count: i64,
    /// riêng phần token của agent (task con)
    pub agent_fresh_in: i64,
    /// số tool call trong bucket (SUM tool_call_count)
    pub tool_calls: i64,
}

/* ---------- chi tiết 1 session ---------- */

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub req_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub tool_calls: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TurnRow {
    pub turn_id: String,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub req_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub tool_calls: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    pub model_id: String,
    pub provider_id: Option<String>,
    pub req_count: i64,
    pub fresh_in: i64,
    pub cache_read: i64,
    pub output: i64,
    pub reasoning: i64,
    pub cache_write: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolRow {
    pub name: String,
    pub calls: i64,
    pub errors: i64,
    pub dur_ms: i64,
    pub out_bytes: i64,
    /// token phân bổ xấp xỉ (chia đều các tool trong cùng turn)
    pub fresh_in: i64,
    pub cache_read: i64,
    pub output: i64,
    pub reasoning: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AgentRow {
    pub id: String,
    /// title có thể NULL trong DB (bản TS passthrough null)
    pub title: Option<String>,
    pub agent_name: Option<String>,
    pub created: i64,
    pub updated: i64,
    pub req_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub tool_calls: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NoToolTokens {
    pub fresh_in: i64,
    pub cache_read: i64,
    pub output: i64,
    pub reasoning: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    pub id: String,
    /// title có thể NULL trong DB (bản TS passthrough null)
    pub title: Option<String>,
    pub directory: Option<String>,
    pub task_type: String,
    pub created: i64,
    pub updated: i64,
    pub archived: bool,
    pub totals: Usage,
    pub models: Vec<ModelRow>,
    pub turns: Vec<TurnRow>,
    pub tools: Vec<ToolRow>,
    pub no_tool: NoToolTokens,
    pub agents: Vec<AgentRow>,
    pub agents_totals: Usage,
}

/* ---------- feed realtime (chỉ nguồn live) ---------- */

/// 1 ô 1 giây cho chart token/s 60 giây gần nhất
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LiveBucket {
    /// giây epoch (second, floor của ms)
    pub sec: i64,
    /// input mới (input − cache_read) hoàn tất trong giây đó
    pub fresh: i64,
    /// output + reasoning hoàn tất trong giây đó
    pub gen: i64,
    pub req: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LiveLatest {
    pub model_id: Option<String>,
    pub completed_at: i64,
    pub duration_ms: Option<i64>,
    pub ttft_ms: Option<i64>,
    /// (output + reasoning) * 1000 / max(duration_ms, 1)
    pub gen_tok_s: Option<i64>,
    pub out_tokens: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LiveFeed {
    pub live: bool,
    /// chỉ có khi live = false (bản TS optional)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub running: bool,
    pub totals: Usage,
    pub buckets: Vec<LiveBucket>,
    pub latest: Option<LiveLatest>,
}

/* ---------- context (transcript) của phiên — chỉ nguồn live ---------- */

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ContextPart {
    Text { text: String },
    Reasoning { text: String },
    Tool {
        #[serde(rename = "toolName")]
        tool_name: String,
        status: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        output: Option<String>,
    },
    System { text: String },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContextMessage {
    pub id: String,
    pub role: String,
    pub time: Option<i64>,
    pub model: Option<String>,
    /// context size của step (từ part 'step-finish'.tokens.total) — vắng khi không có
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<i64>,
    pub seq: i64,
    pub parts: Vec<ContextPart>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub available: bool,
    /// chỉ có khi available = false (bản TS optional)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// còn message cũ hơn phía trước
    pub more_older: bool,
    /// sequence của message cũ nhất đã trả — dùng làm cursor load-more
    pub oldest_seq: Option<i64>,
    pub messages: Vec<ContextMessage>,
    // field `window` do HTTP layer chèn thêm (giống route TS)
}

/// context dùng hiện tại của phiên so với context window (ước lượng limit theo model)
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContextWindowInfo {
    /// input_tokens của request hoàn tất MỚI NHẤT
    pub used: i64,
    pub limit: i64,
    /// 0-100+ vốn làm tròn; >100 nghĩa là input vượt limit map
    pub pct: i64,
    pub model_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // khóa shape JSON khớp golden fixture: camelCase + null/absent đúng chỗ
    #[test]
    fn shape_khop_golden() {
        let row = SessionRow {
            id: "s".into(),
            title: Some("t".into()),
            parent_id: None,
            directory: None,
            created: 0,
            updated: 0,
            task_type: "interactive".into(),
            req_count: 0,
            input_tokens: 0,
            output_tokens: 0,
            reasoning_tokens: 0,
            cache_read: 0,
            cache_write: 0,
            tool_calls: 0,
            models: vec![],
            agent_count: 0,
            agent_req_count: 0,
            agent_fresh_in: 0,
            agent_out: 0,
            agent_cache_read: 0,
            children: None,
        };
        let v = serde_json::to_value(&row).unwrap();
        assert_eq!(
            v,
            json!({
                "id": "s", "title": "t", "parentId": null, "directory": null,
                "created": 0, "updated": 0, "taskType": "interactive",
                "reqCount": 0, "inputTokens": 0, "outputTokens": 0,
                "reasoningTokens": 0, "cacheRead": 0, "cacheWrite": 0, "toolCalls": 0,
                "models": [], "agentCount": 0, "agentReqCount": 0, "agentFreshIn": 0,
                "agentOut": 0, "agentCacheRead": 0
            })
        );
        // children có ở card cha, vắng ở bản TS là undefined
        assert!(serde_json::to_value(&row).unwrap().get("children").is_none());

        let msg = ContextMessage {
            id: "m".into(),
            role: "assistant".into(),
            time: None,
            model: None,
            context_tokens: None,
            seq: 1,
            parts: vec![
                ContextPart::Text { text: "x".into() },
                ContextPart::Tool { tool_name: "bash".into(), status: "completed".into(), output: None },
            ],
        };
        let v = serde_json::to_value(&msg).unwrap();
        assert_eq!(v["parts"][0], json!({"kind": "text", "text": "x"}));
        assert_eq!(v["parts"][1], json!({"kind": "tool", "toolName": "bash", "status": "completed"}));
        assert!(v.get("contextTokens").is_none());
        assert_eq!(v["time"], serde_json::Value::Null);

        let d = serde_json::to_value(&DailyRow {
            date: "2026-12-02".into(),
            fresh_in: 1,
            cache_read: 2,
            output: 3,
            reasoning: 0,
            req_count: 1,
            agent_fresh_in: 0,
            tool_calls: 4,
        })
        .unwrap();
        assert_eq!(
            d,
            json!({"date": "2026-12-02", "freshIn": 1, "cacheRead": 2, "output": 3,
                   "reasoning": 0, "reqCount": 1, "agentFreshIn": 0, "toolCalls": 4})
        );
    }
}
