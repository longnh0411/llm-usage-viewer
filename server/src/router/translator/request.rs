//! Request translators — port của `lib/router/translator/request/`:
//! claude-to-openai.js, openai-to-claude.js, openai-to-ollama.js.
//!
//! shortcut: openaiToClaudeRequestForAntigravity không port — chỉ dùng bởi
//! translator antigravity của 9Router (đã cắt khỏi bản rút gọn).

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::concerns::{
    collapse_text_parts, extract_text_content, get_capabilities_for_model,
    js_string_or_empty, js_truthy, js_val_or_empty, parse_data_uri, safe_parse_json,
};
use super::formats::adjust_max_tokens;
use super::schema;
use super::now_ms;
use super::set_opt;

/// CLAUDE_SYSTEM_PROMPT (config/appConstants.js) — chèn đầu system cho request Claude.
const CLAUDE_SYSTEM_PROMPT: &str = "You are Claude Code, Anthropic's official CLI for Claude.";

/// Prefix tool cho Claude OAuth: rỗng để khớp fingerprint Claude Code thật.
const CLAUDE_OAUTH_TOOL_PREFIX: &str = "";

// ── claude-to-openai.js ────────────────────────────────────────────────

fn billing_header_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^x-anthropic-billing-header:[^\n]*(?:\r?\n)?").unwrap())
}

fn strip_anthropic_billing_header(text: &str) -> String {
    billing_header_re().replace(text, "").to_string()
}

/// claudeToOpenAIRequest — dịch body Claude sang OpenAI chat completions.
pub(crate) fn claude_to_openai_request(model: &str, body: &Value, stream: bool) -> Value {
    let mut result = json!({ "model": model, "messages": [], "stream": stream });

    // Max tokens (JS: if (body.max_tokens) — truthy).
    if body.get("max_tokens").map(js_truthy).unwrap_or(false) {
        result["max_tokens"] = json!(adjust_max_tokens(body, 64_000));
    }

    // Temperature (JS: !== undefined — kể cả null).
    if let Some(t) = body.get("temperature") {
        result["temperature"] = t.clone();
    }

    // System message.
    if let Some(system) = body.get("system").filter(|v| js_truthy(v)) {
        let system_content = match system {
            Value::Array(items) => items
                .iter()
                .map(|s| strip_anthropic_billing_header(s.get("text").and_then(Value::as_str).unwrap_or("")))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n"),
            other => strip_anthropic_billing_header(other.as_str().unwrap_or("")),
        };
        if !system_content.is_empty() {
            if let Some(messages) = result.get_mut("messages").and_then(Value::as_array_mut) {
                messages.push(json!({ "role": schema::ROLE_SYSTEM, "content": system_content }));
            }
        }
    }

    // Messages.
    if let Some(messages) = body.get("messages").and_then(Value::as_array) {
        if let Some(out_messages) = result.get_mut("messages").and_then(Value::as_array_mut) {
            for msg in messages {
                match convert_claude_message(msg) {
                    Some(Value::Array(converted)) => out_messages.extend(converted),
                    Some(converted) => out_messages.push(converted),
                    None => {}
                }
            }
        }
        if let Some(out_messages) = result.get_mut("messages").and_then(Value::as_array_mut) {
            fix_missing_tool_responses_openai(out_messages);
        }
    }

    // Tools.
    if let Some(tools) = body.get("tools").and_then(Value::as_array) {
        let converted: Vec<Value> = tools
            .iter()
            .map(|tool| {
                let mut function = Map::new();
                set_opt(&mut json!({}), "", None); // no-op giữ cấu trúc
                if let Some(name) = tool.get("name") {
                    function.insert("name".into(), name.clone());
                }
                function.insert("description".into(), Value::String(js_string_or_empty(tool.get("description"))));
                function.insert(
                    "parameters".into(),
                    tool.get("input_schema")
                        .filter(|v| js_truthy(v))
                        .cloned()
                        .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
                );
                json!({ "type": schema::OPENAI_FUNCTION, "function": Value::Object(function) })
            })
            .collect();
        result["tools"] = Value::Array(converted);
    }

    // Tool choice.
    if let Some(choice) = body.get("tool_choice").filter(|v| js_truthy(v)) {
        result["tool_choice"] = convert_tool_choice(choice);
    }

    // reasoning_effort / reasoning (JS: !== undefined — kể cả null).
    if let Some(re_) = body.get("reasoning_effort") {
        result["reasoning_effort"] = re_.clone();
    } else if let Some(effort) = body
        .get("reasoning")
        .filter(|v| js_truthy(v) || v.is_null())
        .and_then(|r| r.get("effort"))
    {
        // JS: body.reasoning?.effort !== undefined — reasoning null → undefined (skip).
        if !body.get("reasoning").map_or(true, |r| r.is_null()) {
            result["reasoning_effort"] = effort.clone();
        }
    }
    if let Some(reasoning) = body.get("reasoning") {
        result["reasoning"] = reasoning.clone();
    }

    result
}

/// fixMissingToolResponsesOpenAI — quét tool replies LIỀN KỀ sau assistant,
/// chèn "[No response received]" cho tool_call thiếu (khác biến thể global ở
/// concerns/toolCall.js chạy trên chân claude).
fn fix_missing_tool_responses_openai(messages: &mut Vec<Value>) {
    let mut i = 0;
    while i < messages.len() {
        let (role_is_assistant, ids) = {
            let msg = &messages[i];
            let role_is_assistant = msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_ASSISTANT);
            let ids: Vec<Value> = msg
                .get("tool_calls")
                .and_then(Value::as_array)
                .map(|tcs| {
                    tcs.iter()
                        .filter_map(|tc| tc.get("id").filter(|v| js_truthy(v)).cloned())
                        .collect()
                })
                .unwrap_or_default();
            (role_is_assistant, ids)
        };
        if role_is_assistant && !ids.is_empty() {
            let mut responded: Vec<Value> = Vec::new();
            let mut insert_position = i + 1;
            let mut j = i + 1;
            while j < messages.len() {
                let next = &messages[j];
                let is_tool_reply = next.get("role").and_then(Value::as_str) == Some(schema::ROLE_TOOL)
                    && next.get("tool_call_id").map(js_truthy).unwrap_or(false);
                if is_tool_reply {
                    if let Some(id) = next.get("tool_call_id") {
                        responded.push(id.clone());
                    }
                    insert_position = j + 1;
                    j += 1;
                } else {
                    break;
                }
            }
            let missing: Vec<&Value> = ids.iter().filter(|id| !responded.iter().any(|r| *r == **id)).collect();
            if !missing.is_empty() {
                let mut k = 0;
                for id in missing.iter() {
                    messages.insert(
                        insert_position + k,
                        json!({ "role": schema::ROLE_TOOL, "tool_call_id": id, "content": "[No response received]" }),
                    );
                    k += 1;
                }
                i = insert_position + missing.len() - 1;
            }
        }
        i += 1;
    }
}

/// systemReminderText — text system giữa hội thoại → khối user <instructions>
/// (tránh 400 prefill của Anthropic).
fn system_reminder_text(content: Option<&Value>) -> String {
    let parts: Vec<String> = match content {
        Some(Value::Array(items)) => items
            .iter()
            .filter(|c| c.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TEXT))
            .map(|c| c.get("text").and_then(Value::as_str).unwrap_or("").to_string())
            .collect(),
        _ => vec![content.and_then(Value::as_str).unwrap_or("").to_string()],
    };
    let text = parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\n");
    if text.trim().is_empty() {
        return String::new();
    }
    format!("<instructions>\n{text}\n</instructions>")
}

/// convertClaudeMessage — 1 message Claude → message OpenAI (hoặc mảng message
/// khi có nhiều tool result). None = bỏ message.
fn convert_claude_message(msg: &Value) -> Option<Value> {
    // System giữa hội thoại → user.
    if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_SYSTEM) {
        let text = system_reminder_text(msg.get("content"));
        return if text.is_empty() {
            None
        } else {
            Some(json!({ "role": schema::ROLE_USER, "content": text }))
        };
    }

    let role = match msg.get("role").and_then(Value::as_str) {
        Some(schema::ROLE_USER) | Some(schema::ROLE_TOOL) => schema::ROLE_USER,
        _ => schema::ROLE_ASSISTANT,
    };

    // Content chuỗi thuần.
    if let Some(Value::String(content)) = msg.get("content") {
        return Some(json!({ "role": role, "content": content }));
    }

    // Content mảng block.
    if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
        let mut parts: Vec<Value> = Vec::new();
        let mut tool_calls: Vec<Value> = Vec::new();
        let mut tool_results: Vec<Value> = Vec::new();

        for block in blocks {
            let btype = block.get("type").and_then(Value::as_str);
            match btype {
                Some(schema::CLAUDE_TEXT) => {
                    let mut part = Map::new();
                    part.insert("type".into(), json!(schema::OPENAI_TEXT));
                    if let Some(text) = block.get("text") {
                        part.insert("text".into(), text.clone());
                    }
                    parts.push(Value::Object(part));
                }
                Some(schema::CLAUDE_IMAGE) => {
                    let source = block.get("source").filter(|v| js_truthy(v));
                    if source.and_then(|s| s.get("type")).and_then(Value::as_str) == Some("base64") {
                        let media = source.and_then(|s| s.get("media_type")).and_then(Value::as_str).unwrap_or("");
                        let data = source.and_then(|s| s.get("data")).and_then(Value::as_str).unwrap_or("");
                        parts.push(json!({
                            "type": schema::OPENAI_IMAGE_URL,
                            "image_url": { "url": super::concerns::encode_data_uri(media, data) }
                        }));
                    }
                }
                Some(schema::CLAUDE_TOOL_USE) => {
                    let mut tc = Map::new();
                    set_opt(&mut Value::Object(tc.clone()), "", None); // no-op
                    if let Some(id) = block.get("id") {
                        tc.insert("id".into(), id.clone());
                    }
                    tc.insert("type".into(), json!(schema::OPENAI_FUNCTION));
                    let mut function = Map::new();
                    if let Some(name) = block.get("name") {
                        function.insert("name".into(), name.clone());
                    }
                    let input = block.get("input").filter(|v| js_truthy(v)).cloned().unwrap_or_else(|| json!({}));
                    function.insert("arguments".into(), Value::String(input.to_string()));
                    tc.insert("function".into(), Value::Object(function));
                    tool_calls.push(Value::Object(tc));
                }
                Some(schema::CLAUDE_TOOL_RESULT) => {
                    let result_content = match block.get("content") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Array(items)) => {
                            let joined = items
                                .iter()
                                .filter(|c| c.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TEXT))
                                .map(|c| c.get("text").and_then(Value::as_str).unwrap_or_default())
                                .collect::<Vec<_>>()
                                .join("\n");
                            joined
                        }
                        Some(other) if js_truthy(other) => other.to_string(),
                        _ => String::new(),
                    };
                    let mut tr = Map::new();
                    tr.insert("role".into(), json!(schema::ROLE_TOOL));
                    if let Some(id) = block.get("tool_use_id") {
                        tr.insert("tool_call_id".into(), id.clone());
                    }
                    tr.insert("content".into(), Value::String(result_content));
                    tool_results.push(Value::Object(tr));
                }
                _ => {}
            }
        }

        // Có tool result → mảng message tool (+ user message nếu còn text parts).
        if !tool_results.is_empty() {
            if !parts.is_empty() {
                let mut combined = tool_results;
                if let Some(content) = collapse_text_parts(parts) {
                    combined.push(json!({ "role": schema::ROLE_USER, "content": content }));
                } else {
                    // JS: content undefined → JSON bỏ khoá nhưng message vẫn push.
                    combined.push(json!({ "role": schema::ROLE_USER }));
                }
                return Some(Value::Array(combined));
            }
            return Some(Value::Array(tool_results));
        }

        // Có tool call → assistant message kèm tool_calls.
        if !tool_calls.is_empty() {
            let mut result = Map::new();
            result.insert("role".into(), json!(schema::ROLE_ASSISTANT));
            if !parts.is_empty() {
                if let Some(content) = collapse_text_parts(parts) {
                    result.insert("content".into(), content);
                }
            }
            result.insert("tool_calls".into(), Value::Array(tool_calls));
            return Some(Value::Object(result));
        }

        // Chỉ text.
        if !parts.is_empty() {
            let mut result = Map::new();
            result.insert("role".into(), json!(role));
            if let Some(content) = collapse_text_parts(parts) {
                result.insert("content".into(), content);
            }
            return Some(Value::Object(result));
        }

        // Mảng content rỗng → chuỗi rỗng.
        if blocks.is_empty() {
            return Some(json!({ "role": role, "content": "" }));
        }
    }

    None
}

/// convertToolChoice — tool_choice Claude → OpenAI.
fn convert_tool_choice(choice: &Value) -> Value {
    if let Some(s) = choice.as_str() {
        return json!(s);
    }
    match choice.get("type").and_then(Value::as_str) {
        Some("auto") => json!("auto"),
        Some("any") => json!("required"),
        Some("tool") => {
            let mut function = Map::new();
            if let Some(name) = choice.get("name") {
                function.insert("name".into(), name.clone());
            }
            json!({ "type": schema::OPENAI_FUNCTION, "function": Value::Object(function) })
        }
        _ => json!("auto"),
    }
}

// ── openai-to-claude.js ────────────────────────────────────────────────

/// openaiToClaudeRequest — dịch body OpenAI sang Claude; chèn prompt Claude
/// Code vào system, gộp message liền role, neo cache_control.
pub(crate) fn openai_to_claude_request(model: &str, body: &Value, stream: bool) -> Value {
    // Trần output thật của model (vd Opus 4.8 = 128000) thay vì clamp sớm về 64000.
    let model_ceiling = get_capabilities_for_model(None, model).max_output;
    let mut result = json!({
        "model": model,
        "max_tokens": adjust_max_tokens(body, model_ceiling),
        "stream": stream,
    });

    if let Some(t) = body.get("temperature") {
        result["temperature"] = t.clone();
    }

    result["messages"] = json!([]);
    let mut system_parts: Vec<String> = Vec::new();
    // Map tên tool cho OAuth Claude; bản rút gọn prefix rỗng → map identity,
    // chỉ dùng để quyết định có gắn _toolNameMap (JSON.stringify(Map) = {}).
    let mut tool_name_count: usize = 0;

    if let Some(messages) = body.get("messages").and_then(Value::as_array) {
        // Tách system message ra trước.
        for msg in messages {
            if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_SYSTEM) {
                let content = match msg.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => extract_text_content(Some(other), "\n"),
                    None => String::new(),
                };
                system_parts.push(content.to_string());
            }
        }

        let non_system: Vec<&Value> = messages
            .iter()
            .filter(|m| m.get("role").and_then(Value::as_str) != Some(schema::ROLE_SYSTEM))
            .collect();

        // Gộp message theo role; tool_result phải nằm trong message riеng ngay
        // sau tool_use.
        let mut out_messages: Vec<Value> = Vec::new();
        let mut current_role: Option<String> = None;
        let mut current_parts: Vec<Value> = Vec::new();

        macro_rules! flush_current {
            () => {
                if current_role.is_some() && !current_parts.is_empty() {
                    out_messages.push(json!({ "role": current_role.clone().unwrap(), "content": current_parts.clone() }));
                    current_parts.clear();
                }
            };
        }

        for msg in non_system {
            let new_role = match msg.get("role").and_then(Value::as_str) {
                Some(schema::ROLE_USER) | Some(schema::ROLE_TOOL) => schema::ROLE_USER,
                _ => schema::ROLE_ASSISTANT,
            };
            let blocks = get_content_blocks_from_message(msg, &mut tool_name_count);
            let has_tool_use = blocks
                .iter()
                .any(|b| b.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_USE));
            let has_tool_result = blocks
                .iter()
                .any(|b| b.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_RESULT));

            if has_tool_result {
                let tool_result_blocks: Vec<Value> = blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_RESULT))
                    .cloned()
                    .collect();
                let other_blocks: Vec<Value> = blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) != Some(schema::CLAUDE_TOOL_RESULT))
                    .cloned()
                    .collect();

                flush_current!();

                if !tool_result_blocks.is_empty() {
                    out_messages.push(json!({ "role": schema::ROLE_USER, "content": tool_result_blocks }));
                }
                if !other_blocks.is_empty() {
                    current_role = Some(new_role.to_string());
                    current_parts.extend(other_blocks);
                }
                continue;
            }

            if current_role.as_deref() != Some(new_role) {
                flush_current!();
                current_role = Some(new_role.to_string());
            }
            current_parts.extend(blocks);

            if has_tool_use {
                flush_current!();
            }
        }
        flush_current!();
        result["messages"] = Value::Array(out_messages);

        // Neo cache_control vào block hợp lệ cuối của assistant cuối.
        if let Some(out_messages) = result.get_mut("messages").and_then(Value::as_array_mut) {
            for message in out_messages.iter_mut().rev() {
                if message.get("role").and_then(Value::as_str) != Some(schema::ROLE_ASSISTANT) {
                    continue;
                }
                let Some(blocks) = message.get_mut("content").and_then(Value::as_array_mut) else { continue };
                if blocks.is_empty() {
                    continue;
                }
                let valid = [schema::CLAUDE_TEXT, schema::CLAUDE_TOOL_USE, schema::CLAUDE_TOOL_RESULT, schema::CLAUDE_IMAGE];
                for block in blocks.iter_mut().rev() {
                    let btype = block.get("type").and_then(Value::as_str).unwrap_or_default();
                    if valid.contains(&btype) {
                        if let Some(bmap) = block.as_object_mut() {
                            bmap.insert("cache_control".into(), json!({ "type": "ephemeral" }));
                        }
                        break;
                    }
                }
                break;
            }
        }
    }

    // response_format (JSON mode) → prompt hệ thống.
    if let Some(rf) = body.get("response_format").filter(|v| js_truthy(v)) {
        let rf_type = rf.get("type").and_then(Value::as_str);
        if rf_type == Some("json_schema") {
            if let Some(schema_obj) = rf
                .get("json_schema")
                .filter(|v| js_truthy(v))
                .and_then(|js| js.get("schema"))
                .filter(|v| js_truthy(v))
            {
                let schema_json = serde_json::to_string_pretty(schema_obj).unwrap_or_default();
                system_parts.push(format!(
                    "You must respond with valid JSON that strictly follows this JSON schema:\n```json\n{schema_json}\n```\nRespond ONLY with the JSON object, no other text."
                ));
            }
        } else if rf_type == Some("json_object") {
            system_parts
                .push("You must respond with valid JSON. Respond ONLY with a JSON object, no other text.".to_string());
        }
    }

    // System: prompt Claude Code + cache_control 1h ở block nội dung.
    let claude_code_prompt = json!({ "type": schema::CLAUDE_TEXT, "text": CLAUDE_SYSTEM_PROMPT });
    if !system_parts.is_empty() {
        let system_text = system_parts.join("\n");
        result["system"] = json!([
            claude_code_prompt,
            { "type": schema::CLAUDE_TEXT, "text": system_text, "cache_control": { "type": "ephemeral", "ttl": "1h" } },
        ]);
    } else {
        result["system"] = json!([claude_code_prompt]);
    }

    // Tools → Claude shape (prefix rỗng).
    if let Some(tools) = body.get("tools").and_then(Value::as_array) {
        let mut out_tools: Vec<Value> = Vec::new();
        for tool in tools {
            let tool_type = tool.get("type").filter(|v| js_truthy(v)).and_then(Value::as_str);
            // Built-in (web_search_20250305…) pass-through nguyên dạng.
            if let Some(ttype) = tool_type {
                if ttype != schema::OPENAI_FUNCTION {
                    out_tools.push(tool.clone());
                    continue;
                }
            }
            // Hai dạng function-shaped: openai-spec {type, function} hoặc
            // legacy {function} — toolData = tool.function ?? tool.
            let tool_data = tool.get("function").filter(|v| !v.is_null()).unwrap_or(tool);
            let original_name = tool_data.get("name");
            let tool_name = format!("{}{}", CLAUDE_OAUTH_TOOL_PREFIX, original_name.and_then(Value::as_str).unwrap_or_default());
            tool_name_count += 1;

            let mut out = Map::new();
            // JS: name: toolName — originalName undefined → key name bị JSON bỏ.
            if original_name.is_some() {
                out.insert("name".into(), json!(tool_name));
            }
            out.insert(
                "description".into(),
                js_val_or_empty(tool_data.get("description")),
            );
            out.insert(
                "input_schema".into(),
                tool_data
                    .get("parameters")
                    .filter(|v| js_truthy(v))
                    .or_else(|| tool_data.get("input_schema").filter(|v| js_truthy(v)))
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object", "properties": {}, "required": [] })),
            );
            out_tools.push(Value::Object(out));
        }

        if !out_tools.is_empty() {
            if let Some(last) = out_tools.last_mut() {
                if let Some(map) = last.as_object_mut() {
                    map.insert("cache_control".into(), json!({ "type": "ephemeral", "ttl": "1h" }));
                }
            }
        }
        result["tools"] = Value::Array(out_tools);
    }

    // Tool choice.
    if let Some(choice) = body.get("tool_choice").filter(|v| js_truthy(v)) {
        result["tool_choice"] = convert_openai_tool_choice(choice);
    }

    // Thinking do applyThinking (thinkingUnified) xử lý tập trung sau khi dịch.

    // JS gắn Map vào result._toolNameMap; JSON.stringify(Map) luôn ra "{}"
    // và executor gửi nguyên lên upstream — giữ đúng byte trên wire.
    if tool_name_count > 0 {
        result["_toolNameMap"] = json!({});
    }

    result
}

/// getContentBlocksFromMessage — 1 message OpenAI → các block Claude.
fn get_content_blocks_from_message(msg: &Value, tool_name_count: &mut usize) -> Vec<Value> {
    let mut blocks: Vec<Value> = Vec::new();
    let role = msg.get("role").and_then(Value::as_str);

    if role == Some(schema::ROLE_TOOL) {
        let mut block = Map::new();
        block.insert("type".into(), json!(schema::CLAUDE_TOOL_RESULT));
        if let Some(id) = msg.get("tool_call_id") {
            block.insert("tool_use_id".into(), id.clone());
        }
        if let Some(content) = msg.get("content") {
            block.insert("content".into(), content.clone());
        }
        blocks.push(Value::Object(block));
    } else if role == Some(schema::ROLE_USER) {
        match msg.get("content") {
            Some(Value::String(s)) if js_truthy(msg.get("content").unwrap()) => {
                blocks.push(json!({ "type": schema::CLAUDE_TEXT, "text": s }));
            }
            Some(Value::Array(parts)) => {
                for part in parts {
                    let ptype = part.get("type").and_then(Value::as_str);
                    if ptype == Some(schema::OPENAI_TEXT) && part.get("text").map(js_truthy).unwrap_or(false) {
                        blocks.push(json!({ "type": schema::CLAUDE_TEXT, "text": part.get("text").unwrap() }));
                    } else if ptype == Some(schema::CLAUDE_TOOL_RESULT) {
                        let mut block = Map::new();
                        block.insert("type".into(), json!(schema::CLAUDE_TOOL_RESULT));
                        if let Some(id) = part.get("tool_use_id") {
                            block.insert("tool_use_id".into(), id.clone());
                        }
                        if let Some(content) = part.get("content") {
                            block.insert("content".into(), content.clone());
                        }
                        // ...(part.is_error && { is_error: part.is_error })
                        if part.get("is_error").map(js_truthy).unwrap_or(false) {
                            block.insert("is_error".into(), part.get("is_error").unwrap().clone());
                        }
                        blocks.push(Value::Object(block));
                    } else if ptype == Some(schema::OPENAI_IMAGE_URL) {
                        let url = part
                            .get("image_url")
                            .filter(|v| v.is_object())
                            .and_then(|iu| iu.get("url"))
                            .and_then(Value::as_str);
                        if let Some(parsed) = parse_data_uri(url.map(|u| Value::String(u.to_string())).as_ref()) {
                            blocks.push(json!({
                                "type": schema::CLAUDE_IMAGE,
                                "source": { "type": "base64", "media_type": parsed.0, "data": parsed.1 },
                            }));
                        } else if let Some(u) = url.filter(|u| u.starts_with("http://") || u.starts_with("https://")) {
                            blocks.push(json!({
                                "type": schema::CLAUDE_IMAGE,
                                "source": { "type": "url", "url": u },
                            }));
                        }
                    } else if ptype == Some(schema::OPENAI_IMAGE) && part.get("source").map(js_truthy).unwrap_or(false) {
                        blocks.push(json!({ "type": schema::CLAUDE_IMAGE, "source": part.get("source").unwrap() }));
                    } else if ptype == Some(schema::OPENAI_FILE) && part.get("file").map(js_truthy).unwrap_or(false) {
                        // OpenAI file block → Claude document (chỉ PDF; Claude chê mime khác).
                        let file_data = part.get("file").and_then(|f| f.get("file_data")).and_then(Value::as_str);
                        if let Some(parsed) = parse_data_uri(file_data.map(|d| Value::String(d.to_string())).as_ref()) {
                            if parsed.0 == "application/pdf" {
                                blocks.push(json!({
                                    "type": schema::CLAUDE_DOCUMENT,
                                    "source": { "type": "base64", "media_type": parsed.0, "data": parsed.1 },
                                }));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    } else if role == Some(schema::ROLE_ASSISTANT) {
        match msg.get("content") {
            Some(Value::Array(parts)) => {
                for part in parts {
                    let ptype = part.get("type").and_then(Value::as_str);
                    if ptype == Some(schema::OPENAI_TEXT) && part.get("text").map(js_truthy).unwrap_or(false) {
                        blocks.push(json!({ "type": schema::CLAUDE_TEXT, "text": part.get("text").unwrap() }));
                    } else if ptype == Some(schema::CLAUDE_TOOL_USE) {
                        // Tên tool đã có prefix từ khai báo, giữ nguyên.
                        let mut block = Map::new();
                        block.insert("type".into(), json!(schema::CLAUDE_TOOL_USE));
                        if let Some(id) = part.get("id") {
                            block.insert("id".into(), id.clone());
                        }
                        if let Some(name) = part.get("name") {
                            block.insert("name".into(), name.clone());
                        }
                        if let Some(input) = part.get("input") {
                            block.insert("input".into(), input.clone());
                        }
                        blocks.push(Value::Object(block));
                    } else if ptype == Some(schema::CLAUDE_THINKING) {
                        // Giữ thinking block nhưng strip cache_control (block thinking cấm).
                        let mut block = match part {
                            Value::Object(map) => map.clone(),
                            other => {
                                let mut m = Map::new();
                                m.insert("value".into(), other.clone());
                                m
                            }
                        };
                        block.remove("cache_control");
                        blocks.push(Value::Object(block));
                    }
                }
            }
            Some(other) if js_truthy(other) => {
                let text = match other {
                    Value::String(s) => s.clone(),
                    o => extract_text_content(Some(o), "\n"),
                };
                if js_truthy(&Value::String(text.clone())) {
                    blocks.push(json!({ "type": schema::CLAUDE_TEXT, "text": text }));
                }
            }
            _ => {}
        }

        if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
            for tc in tcs {
                if tc.get("type").and_then(Value::as_str) == Some(schema::OPENAI_FUNCTION) {
                    let original_name = tc.get("function").and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default();
                    let tool_name = format!("{}{}", CLAUDE_OAUTH_TOOL_PREFIX, original_name);
                    let raw_args = tc.get("function").and_then(|f| f.get("arguments")).cloned().unwrap_or(Value::Null);
                    let input = safe_parse_json(&raw_args, raw_args.clone());
                    blocks.push(json!({
                        "type": schema::CLAUDE_TOOL_USE,
                        "id": tc.get("id").cloned().unwrap_or(Value::Null),
                        "name": tool_name,
                        "input": input,
                    }));
                }
            }
        }
    }

    let _ = tool_name_count;
    blocks
}

/// convertOpenAIToolChoice — chỉ cho qua type Claude thật sự chấp nhận.
fn convert_openai_tool_choice(choice: &Value) -> Value {
    if let Some(s) = choice.as_str() {
        if s == "required" {
            return json!({ "type": "any" });
        }
        // "auto", "none" hoặc giá trị lạ → auto.
        return json!({ "type": "auto" });
    }
    if choice.is_object() {
        // { type: "function", function: { name } } — check TRƯỚC pass-through
        // native vì OpenAI shape cũng mang .type mà Claude chê.
        let fname = choice.get("function").and_then(|f| f.get("name")).filter(|v| js_truthy(v));
        if let Some(name) = fname {
            return json!({ "type": "tool", "name": name });
        }
        let native_types = ["auto", "any", "tool", "none"];
        if let Some(t) = choice.get("type").and_then(Value::as_str) {
            if native_types.contains(&t) {
                return choice.clone();
            }
        }
    }
    json!({ "type": "auto" })
}

// ── openai-to-ollama.js ────────────────────────────────────────────────

/// openaiToOllamaRequest — body Ollama /api/chat: content string, ảnh về
/// message.images[], tool role giữ nguyên kèm tool_name.
pub(crate) fn openai_to_ollama_request(model: &str, body: &Value, stream: bool) -> Value {
    let mut result = json!({
        "model": model,
        "stream": stream,
    });

    let normalized = normalize_messages(body.get("messages"));
    match normalized {
        Some(v) => result["messages"] = v,
        None => {} // JS: messages undefined → khoá bị JSON bỏ.
    }

    let mut options = Map::new();
    if let Some(t) = body.get("temperature") {
        options.insert("temperature".into(), t.clone());
    }
    if let Some(mt) = body.get("max_tokens") {
        options.insert("num_predict".into(), mt.clone());
    }
    if let Some(tp) = body.get("top_p") {
        options.insert("top_p".into(), tp.clone());
    }
    if !options.is_empty() {
        result["options"] = Value::Object(options);
    }

    if let Some(tools) = body.get("tools").and_then(Value::as_array) {
        result["tools"] = json!(tools);
    }
    if let Some(choice) = body.get("tool_choice").filter(|v| js_truthy(v)) {
        result["tool_choice"] = choice.clone();
    }

    result
}

/// normalizeMessages — 2 lượt: build map tool_call_id → tool_name rồi convert.
fn normalize_messages(messages: Option<&Value>) -> Option<Value> {
    let messages = messages?.as_array()?;

    // Pass 1: assistant tool_calls → map id → name.
    let mut tool_call_map: BTreeMap<String, String> = BTreeMap::new();
    for msg in messages {
        if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_ASSISTANT)
            && msg.get("tool_calls").map(js_truthy).unwrap_or(false)
        {
            if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
                for tc in tcs {
                    let id = tc.get("id").filter(|v| js_truthy(v));
                    let name = tc.get("function").and_then(|f| f.get("name")).filter(|v| js_truthy(v));
                    if let (Some(id), Some(name)) = (id, name) {
                        let id_str = id.as_str().unwrap_or_default().to_string();
                        tool_call_map.insert(id_str, name.as_str().unwrap_or_default().to_string());
                    }
                }
            }
        }
    }

    // Pass 2: convert từng message.
    let mut result: Vec<Value> = Vec::with_capacity(messages.len());
    for msg in messages {
        let role = msg.get("role").and_then(Value::as_str);

        // Tool result (OpenAI → Ollama: tool_call_id → tool_name).
        if role == Some(schema::ROLE_TOOL) {
            let tool_result = normalize_content(msg.get("content"));
            if !js_truthy(&tool_result) {
                continue;
            }
            let fallback_name = msg.get("name").filter(|v| js_truthy(v)).and_then(Value::as_str);
            let tool_name = tool_call_map
                .get(msg.get("tool_call_id").and_then(Value::as_str).unwrap_or_default())
                .cloned()
                .or_else(|| fallback_name.map(str::to_string))
                .unwrap_or_else(|| "unknown_tool".to_string());
            result.push(json!({
                "role": schema::ROLE_TOOL,
                "tool_name": tool_name,
                "content": tool_result,
            }));
            continue;
        }

        // Assistant có tool_calls → shape Ollama.
        if role == Some(schema::ROLE_ASSISTANT) && msg.get("tool_calls").map(js_truthy).unwrap_or(false) {
            let content = normalize_content(msg.get("content"));
            let content = if js_truthy(&content) { content } else { Value::String(String::new()) };
            let ollama_tool_calls: Vec<Value> = msg
                .get("tool_calls")
                .and_then(Value::as_array)
                .map(|tcs| {
                    tcs.iter()
                        .map(|tc| {
                            let index = tc.get("index").and_then(Value::as_i64).filter(|v| *v != 0).unwrap_or(0);
                            let name = tc.get("function").and_then(|f| f.get("name")).unwrap_or(&Value::Null);
                            let args_raw = tc.get("function").and_then(|f| f.get("arguments"));
                            let arguments = match args_raw {
                                Some(Value::String(s)) => {
                                    let fallback = match args_raw {
                                        Some(Value::String(s)) => json!(s),
                                        Some(other) => other.clone(),
                                        None => json!({}),
                                    };
                                    safe_parse_json(&fallback, json!({}))
                                }
                                Some(other) => {
                                    if js_truthy(other) {
                                        other.clone()
                                    } else {
                                        json!({})
                                    }
                                }
                                None => json!({}),
                            };
                            json!({
                                "type": schema::OPENAI_FUNCTION,
                                "function": {
                                    "index": index,
                                    "name": js_val_or_empty(Some(name)),
                                    "arguments": arguments,
                                }
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            result.push(json!({
                "role": schema::ROLE_ASSISTANT,
                "content": content,
                "tool_calls": ollama_tool_calls,
            }));
            continue;
        }

        // Message thường.
        let content = normalize_content(msg.get("content"));
        let images = extract_images_from_content(msg.get("content"));
        // Bỏ message rỗng (trừ assistant).
        if !js_truthy(&content) && role != Some(schema::ROLE_ASSISTANT) {
            continue;
        }
        let mut out = Map::new();
        if let Some(r) = msg.get("role") {
            out.insert("role".into(), r.clone());
        }
        out.insert("content".into(), content);
        if !images.is_empty() {
            out.insert("images".into(), json!(images));
        }
        result.push(Value::Object(out));
    }

    Some(Value::Array(result))
}

/// normalizeContent — Ollama chỉ nhận content string.
fn normalize_content(content: Option<&Value>) -> Value {
    match content {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Array(blocks)) => {
            let text = blocks
                .iter()
                .filter(|b| {
                    js_truthy(b)
                        && b.get("type").and_then(Value::as_str) == Some(schema::OPENAI_TEXT)
                        && b.get("text").map(js_truthy).unwrap_or(false)
                })
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            Value::String(text)
        }
        _ => Value::String(String::new()),
    }
}

/// extractImagesFromContent — image_url data-URI → base64 thuần cho images[].
fn extract_images_from_content(content: Option<&Value>) -> Vec<String> {
    let Some(Value::Array(blocks)) = content else { return Vec::new() };
    let mut images = Vec::new();
    for block in blocks {
        if !js_truthy(block) || block.get("type").and_then(Value::as_str) != Some(schema::OPENAI_IMAGE_URL) {
            continue;
        }
        let url = match block.get("image_url") {
            Some(Value::String(s)) => Some(s.as_str()),
            Some(Value::Object(obj)) => obj.get("url").and_then(Value::as_str),
            _ => None,
        };
        let Some(url) = url.filter(|u| !u.is_empty()) else { continue };
        if let Some((_, base64)) = parse_data_uri(Some(&Value::String(url.to_string()))) {
            images.push(base64);
        }
    }
    images
}

