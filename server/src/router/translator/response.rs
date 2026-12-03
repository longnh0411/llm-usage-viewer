//! Response translators (claude→openai, openai→claude, ollama→openai).
//! Port của lib/router/translator/response/*.js.

use crate::router::translator::concerns::{
    extract_reasoning_text, reasoning_delta, to_openai_finish, to_openai_usage,
};
use crate::router::translator::schema;
use crate::router::translator::{ClaudeToolInfo, OllamaStreamState, XlateState};
use serde_json::{json, Map, Value};

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn now_secs() -> i64 {
    now_ms() / 1000
}

fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Null => false,
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// buildChunk — chunk.js: {id, object, created, model, choices:[{index, delta, finish_reason}]}
fn build_openai_chunk(
    id: Value,
    created: i64,
    model: Value,
    delta: Value,
    finish_reason: Option<&str>,
) -> Value {
    let mut d = match delta {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    match finish_reason {
        Some(fr) => {
            d.insert("finish_reason".into(), json!(fr));
        }
        None => {
            d.insert("finish_reason".into(), Value::Null);
        }
    }
    json!({
        "id": id,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{
            "index": 0,
            "delta": d,
            "finish_reason": if finish_reason.is_some() { json!(finish_reason.unwrap()) } else { Value::Null },
        }],
    })
}

fn reasoning_delta_out(text: &str, with_role: bool) -> Value {
    if with_role {
        json!({ "role": schema::ROLE_ASSISTANT, "reasoning_content": text })
    } else {
        json!({ "reasoning_content": text })
    }
}

// ── claude→openai ─────────────────────────────────────────────────────

pub fn claude_to_openai_response(chunk: &Value, state: &mut XlateState) -> Vec<Value> {
    let Some(obj) = chunk.as_object() else { return Vec::new() };
    let event = obj.get("type").and_then(Value::as_str).unwrap_or_default();
    match event {
        "message_start" => {
            if let Some(m) = obj.get("message") {
                if let Some(id) = m.get("id").and_then(Value::as_str) {
                    state.message_id = Some(id.to_string());
                }
                if let Some(model) = m.get("model").and_then(Value::as_str) {
                    state.model = Some(model.to_string());
                }
                if let Some(usage) = m.get("usage").filter(|u| u.is_object()) {
                    if let Some(u) = to_openai_usage(usage, "claude") {
                        state.usage = Some(u);
                    }
                }
            }
            let mut delta = Map::new();
            delta.insert("role".into(), json!(schema::ROLE_ASSISTANT));
            let id = match &state.message_id {
                Some(id) => json!(id),
                None => json!("chatcmpl-0"),
            };
            let model = match &state.model {
                Some(m) => json!(m),
                None => Value::Null,
            };
            return vec![build_openai_chunk(id, now_secs(), model, Value::Object(delta), None)];
        }
        "content_block_start" => {
            let Some(block) = obj.get("content_block") else { return Vec::new() };
            match block.get("type").and_then(Value::as_str) {
                Some(schema::CLAUDE_TEXT) => {}
                Some(schema::CLAUDE_THINKING) => {
                    if let Some(idx) = obj.get("index").and_then(Value::as_i64) {
                        state.current_block_index = Some(idx);
                    }
                    let mut delta = Map::new();
                    delta.insert("content".into(), json!(""));
                    let id = match &state.message_id {
                        Some(id) => json!(id),
                        None => json!("chatcmpl-0"),
                    };
                    let model = match &state.model {
                        Some(m) => json!(m),
                        None => Value::Null,
                    };
                    return vec![build_openai_chunk(id, now_secs(), model, Value::Object(delta), None)];
                }
                Some(schema::CLAUDE_TOOL_USE) => {
                    let idx = obj.get("index").and_then(Value::as_i64).unwrap_or(0);
                    let tool_call_index = state.tool_call_index;
                    state.tool_call_index += 1;
                    let id = block.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                    let name = block.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
                    let mut tc = Map::new();
                    tc.insert("index".into(), json!(tool_call_index));
                    tc.insert("id".into(), json!(id));
                    tc.insert("type".into(), json!(schema::OPENAI_FUNCTION));
                    let mut function = Map::new();
                    function.insert("name".into(), json!(name));
                    function.insert("arguments".into(), json!(""));
                    tc.insert("function".into(), Value::Object(function));
                    state.tool_calls.insert(Some(idx), Value::Object(tc));
                    let mut tool_calls = Map::new();
                    tool_calls.insert("tool_calls".into(), json!([state.tool_calls.get(&Some(idx)).unwrap().clone()]));
                    let mut delta = tool_calls;
                    let id = match &state.message_id {
                        Some(id) => json!(id),
                        None => json!("chatcmpl-0"),
                    };
                    let model = match &state.model {
                        Some(m) => json!(m),
                        None => Value::Null,
                    };
                    return vec![build_openai_chunk(id, now_secs(), model, Value::Object(delta), None)];
                }
                _ => {}
            }
            return Vec::new();
        }
        "content_block_delta" => {
            let delta = obj.get("delta").cloned().unwrap_or(Value::Null);
            let mut out = Vec::new();
            if let Some(t) = delta.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    let mut d = Map::new();
                    d.insert("content".into(), json!(t));
                    let id = match &state.message_id {
                        Some(id) => json!(id),
                        None => json!("chatcmpl-0"),
                    };
                    let model = match &state.model {
                        Some(m) => json!(m),
                        None => Value::Null,
                    };
                    out.push(build_openai_chunk(id, now_secs(), model, Value::Object(d), None));
                }
            }
            if let Some(t) = delta.get("thinking").and_then(Value::as_str) {
                if !t.is_empty() {
                    let d = reasoning_delta_out(t, true);
                    let id = match &state.message_id {
                        Some(id) => json!(id),
                        None => json!("chatcmpl-0"),
                    };
                    let model = match &state.model {
                        Some(m) => json!(m),
                        None => Value::Null,
                    };
                    out.push(build_openai_chunk(id, now_secs(), model, d, None));
                }
            }
            if let Some(pj) = delta.get("partial_json").and_then(Value::as_str) {
                if let Some(idx) = obj.get("index").and_then(Value::as_i64) {
                    if let Some(tc) = state.tool_calls.get_mut(&Some(idx)) {
                        if let Some(args) = tc.get_mut("function").and_then(|f| f.get_mut("arguments")) {
                            if let Value::String(a) = args {
                                a.push_str(pj);
                            }
                        }
                    }
                }
            }
            return out;
        }
        "content_block_stop" => Vec::new(),
        "message_delta" => {
            if let Some(usage) = obj.get("usage").filter(|u| u.is_object()) {
                if let Some(u) = to_openai_usage(usage, "claude") {
                    state.usage = Some(u);
                }
            }
            let mut out = Vec::new();
            if let Some(reason) = obj.get("delta").and_then(|d| d.get("stop_reason")).and_then(Value::as_str) {
                let finish = to_openai_finish(Some(reason), "claude");
                let id = match &state.message_id {
                    Some(id) => json!(id),
                    None => json!("chatcmpl-0"),
                };
                let model = match &state.model {
                    Some(m) => json!(m),
                    None => Value::Null,
                };
                out.push(build_openai_chunk(id, now_secs(), model, json!({}), Some(&finish)));
            }
            out
        }
        "message_stop" => Vec::new(),
        _ => Vec::new(),
    }
}

// ── ollama→openai ────────────────────────────────────────────────────

pub fn ollama_to_openai_response(chunk: &Value, state: &mut XlateState) -> Option<Value> {
    if !chunk.is_object() {
        return None;
    }
    if state.ollama.is_none() {
        state.ollama = Some(OllamaStreamState {
            id: format!("chatcmpl-{}", now_ms()),
            created: now_secs(),
            model: chunk.get("model").cloned().unwrap_or(Value::Null),
        });
    }
    let st = state.ollama.as_ref().unwrap();
    if chunk.get("done").map(js_truthy).unwrap_or(false) {
        let finish = chunk
            .get("done_reason")
            .and_then(Value::as_str)
            .map(|dr| to_openai_finish(Some(dr), "ollama"));
        if let Some(u) = chunk.get("usage").filter(|u| u.is_object()) {
            if let Some(u) = to_openai_usage(u, "ollama") {
                if let Some(out) = build_done_with_usage(st, finish.clone(), u) {
                    return Some(out);
                }
            }
        }
        let mut dd = Map::new();
        match finish {
            Some(fr) => {
                dd.insert("finish_reason".into(), json!(fr));
            }
            None => {
                dd.insert("finish_reason".into(), Value::Null);
            }
        }
        return Some(build_openai_chunk(json!(st.id.clone()), st.created, st.model.clone(), Value::Object(dd), None));
    }
    let message = chunk.get("message")?;
    let content = message.get("content").and_then(Value::as_str).unwrap_or_default().to_string();
    let thinking = message.get("thinking").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut delta = Map::new();
    if !content.is_empty() {
        delta.insert("content".into(), json!(content));
    }
    if !thinking.is_empty() {
        delta.insert("reasoning_content".into(), json!(thinking));
    }
    if let Some(tcs) = message.get("tool_calls").and_then(Value::as_array) {
        let mut mapped = Vec::new();
        for (i, tc) in tcs.iter().enumerate() {
            let index = tc.get("function").and_then(|f| f.get("index")).and_then(Value::as_i64).unwrap_or(i as i64);
            let id = tc.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let name = tc.get("function").and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default().to_string();
            let mut function = Map::new();
            function.insert("name".into(), json!(name));
            let args: Value = match tc.get("function").and_then(|f| f.get("arguments")) {
                Some(Value::String(s)) => json!(s),
                Some(other) => other.clone(),
                None => json!({}),
            };
            function.insert("arguments".into(), args);
            let mut oc = Map::new();
            oc.insert("index".into(), json!(index));
            oc.insert("id".into(), json!(id));
            oc.insert("type".into(), json!(schema::OPENAI_FUNCTION));
            oc.insert("function".into(), Value::Object(function));
            mapped.push(Value::Object(oc));
        }
        delta.insert("tool_calls".into(), json!(mapped));
    }
    let id = st.id.clone();
    let model = st.model.clone();
    Some(build_openai_chunk(json!(id), st.created, model, Value::Object(delta), None))
}

fn build_done_with_usage(st: &OllamaStreamState, finish: Option<String>, usage: Value) -> Option<Value> {
    let id = st.id.clone();
    let model = st.model.clone();
    let mut d = Map::new();
    if let Some(fr) = finish {
        d.insert("finish_reason".into(), json!(fr));
    }
    if let Some(usage) = usage.as_object() {
        let mut u = Map::new();
        for (k, v) in usage {
            u.insert(k.clone(), v.clone());
        }
        d.insert("usage".into(), Value::Object(u));
    }
    Some(build_openai_chunk(json!(id), st.created, model, Value::Object(d), None))
}

// ── openai→claude ─────────────────────────────────────────────────────

pub fn openai_to_claude_response(chunk: &Value, state: &mut XlateState) -> Vec<Value> {
    let Some(choice) = chunk.get("choices").and_then(Value::as_array).and_then(|c| c.first()) else {
        return Vec::new();
    };
    let delta = choice.get("delta").cloned().unwrap_or(Value::Null);

    if let Some(u) = chunk.get("usage").filter(|u| u.is_object()) {
        if let Some(input) = u.get("prompt_tokens").and_then(Value::as_i64) {
            let cached = u.get("prompt_tokens_details").and_then(|d| d.get("cached_tokens")).and_then(Value::as_i64).unwrap_or(0);
            let cc = u.get("prompt_tokens_details").and_then(|d| d.get("cache_creation_tokens")).and_then(Value::as_i64).unwrap_or(0);
            state.usage = Some(json!({
                "input_tokens": input - cached - cc,
                "output_tokens": u.get("completion_tokens").and_then(Value::as_i64).unwrap_or(0),
            }));
        }
    }

    let mut out = Vec::new();
    if !state.message_start_sent {
        state.message_start_sent = true;
        let id = chunk
            .get("id")
            .and_then(Value::as_str)
            .map(|s| s.trim_start_matches("chatcmpl-").to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("msg_{}", now_ms()));
        state.message_id = Some(id.clone());
        if let Some(m) = chunk.get("model").and_then(Value::as_str) {
            state.model = Some(m.to_string());
        }
        out.push(json!({
            "type": "message_start",
            "message": {
                "id": id,
                "type": "message",
                "role": schema::ROLE_ASSISTANT,
                "model": state.model.clone().unwrap_or_default().to_string(),
                "content": [],
                "stop_reason": Value::Null,
                "stop_sequence": Value::Null,
                "usage": { "input_tokens": 0, "output_tokens": 0 },
            }
        }));
    }
    let reasoning = extract_reasoning_text(Some(&delta));
    if !reasoning.is_empty() {
        if !state.thinking_block_started {
            state.thinking_block_index = state.next_block_index;
            state.next_block_index += 1;
            state.thinking_block_started = true;
            out.push(json!({
                "type": "content_block_start",
                "index": state.thinking_block_index,
                "content_block": { "type": schema::CLAUDE_THINKING, "thinking": "" }
            }));
        }
        out.push(json!({
            "type": "content_block_delta",
            "index": state.thinking_block_index,
            "delta": { "type": "thinking_delta", "thinking": reasoning }
        }));
    }
    if let Some(c) = delta.get("content").and_then(Value::as_str) {
        if !c.is_empty() {
            if !state.text_block_started {
                state.text_block_index = state.next_block_index;
                state.next_block_index += 1;
                state.text_block_started = true;
                state.text_block_closed = false;
                out.push(json!({
                    "type": "content_block_start",
                    "index": state.text_block_index,
                    "content_block": { "type": schema::CLAUDE_TEXT, "text": "" }
                }));
            }
            out.push(json!({
                "type": "content_block_delta",
                "index": state.text_block_index,
                "delta": { "type": "text_delta", "text": c }
            }));
        }
    }
    if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
        for tc in tcs {
            let idx = tc.get("index").and_then(Value::as_i64).unwrap_or(0);
            if tc.get("id").map(js_truthy).unwrap_or(false) && !state.claude_tool_calls.contains_key(&idx) {
                let id = tc.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                let mut name = tc.get("function").and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default().to_string();
                if name.starts_with("proxy_") {
                    name = name[7..].to_string();
                }
                let block_index = state.next_block_index;
                state.next_block_index += 1;
                let name_out = name.clone();
                state.claude_tool_calls.insert(idx, ClaudeToolInfo { id, name, block_index });
                out.push(json!({
                    "type": "content_block_start",
                    "index": block_index,
                    "content_block": { "type": schema::CLAUDE_TOOL_USE, "id": tc.get("id").and_then(Value::as_str).unwrap_or_default(), "name": name_out, "input": {} }
                }));
            }
            if let Some(args) = tc.get("function").and_then(|f| f.get("arguments")).and_then(Value::as_str) {
                if !args.is_empty() {
                    if let Some(info) = state.claude_tool_calls.get(&idx) {
                        state.tool_arg_buffers.entry(idx).or_default().push_str(args);
                    }
                }
            }
        }
    }
    if choice.get("finish_reason").map(js_truthy).unwrap_or(false) {
        for (idx, info) in &state.claude_tool_calls {
            if let Some(buf) = state.tool_arg_buffers.get(idx) {
                out.push(json!({
                    "type": "content_block_delta",
                    "index": info.block_index,
                    "delta": { "type": "input_json_delta", "partial_json": buf }
                }));
            }
            out.push(json!({
                "type": "content_block_stop",
                "index": info.block_index
            }));
        }
        let fr = choice.get("finish_reason").and_then(Value::as_str).unwrap_or_default();
        let stop_reason = crate::router::translator::concerns::from_openai_finish(Some(fr));
        out.push(json!({
            "type": "message_delta",
            "delta": { "stop_reason": stop_reason },
            "usage": state.usage.clone().unwrap_or(Value::Null)
        }));
        out.push(json!({ "type": "message_stop" }));
    }
    out
}
