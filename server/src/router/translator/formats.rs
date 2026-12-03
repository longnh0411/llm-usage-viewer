//! Helper theo format đích — port của `lib/router/translator/formats/`:
//! maxTokens.js (adjustMaxTokens), claude.js (prepareClaudeRequest + helper
//! sắp xếp tool/cache), openai.js (filterToOpenAIFormat).
//!
//! shortcut: normalizeClaudePassthrough + anchorClaudeCache không port — grep
//! toàn repo không có importer nào ngoài formats/claude.js (dùng bởi executor
//! kiro/claude của 9Router, đã cắt); nhánh cloaking + thinking-block
//! per-provider trong prepareClaudeRequest cũng cắt vì provider luôn null từ
//! chat.ts (handlesThinkingBlocks(null) = false, quirk/cloak không bao giờ bật).

use serde_json::{json, Map, Value};

use super::concerns::{get_capabilities_for_model, js_truthy};
use super::schema;

// ── runtimeConfig.js (đúng 2 hằng bản rút gọn dùng) ────────────────────
const DEFAULT_MAX_TOKENS: i64 = 64000;
const DEFAULT_MIN_TOKENS: i64 = 32000;

// ── maxTokens.js ───────────────────────────────────────────────────────

/// adjustMaxTokens — chặn max_tokens theo trần model, tăng tối thiểu khi gọi
/// tool, đảm bảo > thinking.budget_tokens (yêu cầu Claude API).
pub(crate) fn adjust_max_tokens(body: &Value, ceiling: i64) -> i64 {
    let mut max_tokens = body
        .get("max_tokens")
        .and_then(Value::as_i64)
        .filter(|v| *v != 0)
        .unwrap_or(DEFAULT_MAX_TOKENS);

    // Tự tăng khi có tools để tránh cắt cụt arguments.
    let has_tools = body
        .get("tools")
        .and_then(Value::as_array)
        .map_or(false, |t| !t.is_empty());
    if has_tools && max_tokens < DEFAULT_MIN_TOKENS {
        max_tokens = DEFAULT_MIN_TOKENS;
    }

    // Claude API yêu cầu max_tokens > thinking.budget_tokens (nhiệm kỳ) → +1024.
    let budget = body
        .get("thinking")
        .and_then(|t| t.get("budget_tokens"))
        .filter(|v| js_truthy(v))
        .and_then(Value::as_f64);
    if let Some(budget) = budget {
        if (max_tokens as f64) <= budget {
            max_tokens = budget as i64 + 1024;
        }
    }

    if max_tokens > ceiling {
        max_tokens = ceiling;
    }
    max_tokens
}

// ── formats/claude.js ──────────────────────────────────────────────────

/// lastCacheableToolIndex — tool cuối KHÔNG mang defer_loading:true.
pub(crate) fn last_cacheable_tool_index(tools: &[Value]) -> i64 {
    for (i, tool) in tools.iter().enumerate().rev() {
        if tool.get("defer_loading").and_then(Value::as_bool) != Some(true) {
            return i as i64;
        }
    }
    -1
}

/// hasValidContent — message có nội dung dùng được (text.trim / tool_use /
/// tool_result / image / document)?
pub(crate) fn has_valid_content(msg: &Value) -> bool {
    match msg.get("content") {
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Array(blocks)) => blocks.iter().any(|block| {
            let btype = block.get("type").and_then(Value::as_str);
            (btype == Some(schema::CLAUDE_TEXT)
                && block.get("text").and_then(Value::as_str).map_or(false, |t| !t.trim().is_empty()))
                || btype == Some(schema::CLAUDE_TOOL_USE)
                || btype == Some(schema::CLAUDE_TOOL_RESULT)
                || btype == Some(schema::CLAUDE_IMAGE)
                || btype == Some(schema::CLAUDE_DOCUMENT)
        }),
        _ => false,
    }
}

fn is_thinking_block(block: &Value) -> bool {
    let t = block.get("type").and_then(Value::as_str);
    t == Some(schema::CLAUDE_THINKING) || t == Some(schema::CLAUDE_REDACTED_THINKING)
}

/// fixToolUseOrdering — 1) assistant có tool_use: bỏ text SAU tool_use;
/// 2) gộp message trùng role liền kề (tool_result lên đầu).
pub(crate) fn fix_tool_use_ordering(messages: Vec<Value>) -> Vec<Value> {
    if messages.len() <= 1 {
        return messages;
    }

    // Pass 1: giữ thinking/redacted_thinking + tool_use + text TRƯỚC tool_use đầu.
    let mut pass1: Vec<Value> = Vec::with_capacity(messages.len());
    for mut msg in messages {
        let is_assistant_with_tool_use = msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_ASSISTANT)
            && msg
                .get("content")
                .and_then(Value::as_array)
                .map_or(false, |blocks| {
                    blocks.iter().any(|b| b.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_USE))
                });
        if is_assistant_with_tool_use {
            let mut new_content = Vec::new();
            let mut found_tool_use = false;
            for block in msg.get("content").and_then(Value::as_array).into_iter().flatten() {
                let btype = block.get("type").and_then(Value::as_str);
                if btype == Some(schema::CLAUDE_TOOL_USE) {
                    found_tool_use = true;
                    new_content.push(block.clone());
                } else if is_thinking_block(block) {
                    new_content.push(block.clone());
                } else if !found_tool_use {
                    new_content.push(block.clone());
                }
            }
            if let Some(map) = msg.as_object_mut() {
                map.insert("content".into(), Value::Array(new_content));
            }
        }
        pass1.push(msg);
    }

    // Pass 2: gộp message trùng role.
    let mut merged: Vec<Value> = Vec::new();
    for msg in pass1 {
        let content_blocks = |v: &Value| -> Vec<Value> {
            match v.get("content") {
                Some(Value::Array(blocks)) => blocks.clone(),
                // Chuỗi (hoặc giá trị khác) → 1 block text.
                other => vec![json!({ "type": schema::CLAUDE_TEXT, "text": other.cloned() })],
            }
        };
        let merge_needed = merged
            .last()
            .map(|last| last.get("role") == msg.get("role"))
            .unwrap_or(false);
        if merge_needed {
            let last = merged.last_mut().unwrap();
            let last_content = content_blocks(last);
            let msg_content = content_blocks(&msg);
            let mut tool_results: Vec<Value> = last_content
                .iter()
                .chain(msg_content.iter())
                .filter(|b| b.get("type").and_then(Value::as_str) == Some(schema::CLAUDE_TOOL_RESULT))
                .cloned()
                .collect();
            let other_content: Vec<Value> = last_content
                .iter()
                .chain(msg_content.iter())
                .filter(|b| b.get("type").and_then(Value::as_str) != Some(schema::CLAUDE_TOOL_RESULT))
                .cloned()
                .collect();
            tool_results.extend(other_content);
            if let Some(map) = last.as_object_mut() {
                map.insert("content".into(), Value::Array(tool_results));
            }
        } else {
            let role = msg.get("role").cloned().unwrap_or(Value::Null);
            let content = msg.get("content").cloned();
            let mut out = Map::new();
            out.insert("role".into(), role);
            let mut blocks = match content {
                Some(Value::Array(blocks)) => blocks,
                other => vec![json!({ "type": schema::CLAUDE_TEXT, "text": other })],
            };
            // JS: content: [...content] — mảng mới nhưng giữ nguyên phần tử.
            blocks.shrink_to_fit();
            out.insert("content".into(), Value::Array(blocks));
            merged.push(Value::Object(out));
        }
    }
    merged
}

/// prepareClaudeRequest — chuẩn hoá body Claude passthrough/translated cho
/// endpoint Anthropic: clamp max_tokens, cache_control 1h ở system cuối,
/// lọc message rỗng, sắp xếp tool_use/result, cache 5m trên assistant cuối,
/// chuẩn hoá tools về shape Anthropic-native (provider ≠ "claude" ở bản rút gọn).
pub(crate) fn prepare_claude_request(mut body: Value) -> Value {
    // shortcut: quirk dropOutputConfig (PROVIDERS[provider]) cắt — provider null.

    // Clamp max_tokens theo trần output thật của model + hoà giải thinking budget.
    let max_tokens = body.get("max_tokens").and_then(Value::as_i64).filter(|v| *v != 0);
    if let Some(max_tokens) = max_tokens {
        let ceiling = get_capabilities_for_model(None, body.get("model").and_then(Value::as_str).unwrap_or_default())
            .max_output
            .max(DEFAULT_MAX_TOKENS);
        if max_tokens > ceiling {
            body["max_tokens"] = json!(ceiling);
        }

        let budget = body
            .get("thinking")
            .filter(|t| js_truthy(t))
            .and_then(|t| t.get("budget_tokens"))
            .filter(|v| js_truthy(v))
            .and_then(Value::as_i64);
        let cur_max = body.get("max_tokens").and_then(Value::as_i64).unwrap_or(max_tokens);
        if let Some(budget) = budget {
            let thinking_enabled = body.get("thinking").and_then(|t| t.get("type")).and_then(Value::as_str) == Some("enabled");
            if thinking_enabled && budget >= cur_max {
                body["max_tokens"] = json!((budget + 1024).min(ceiling));
                let new_max = body.get("max_tokens").and_then(Value::as_i64).unwrap_or(cur_max);
                if budget >= new_max {
                    body["thinking"]["budget_tokens"] = json!(1024.max(new_max - 1024));
                }
            }
        }
    }

    // 1. System: bỏ hết cache_control, chỉ block cuối giữ 1h.
    if let Some(system) = body.get_mut("system").and_then(Value::as_array_mut).map(|a| a.to_vec()) {
        let len = system.len();
        let mut mapped: Vec<Value> = Vec::with_capacity(len);
        for (i, block) in system.into_iter().enumerate() {
            let mut rest = match block {
                Value::Object(map) => Value::Object(map),
                other => other,
            };
            if let Some(map) = rest.as_object_mut() {
                map.remove("cache_control");
                if i + 1 == len {
                    map.insert("cache_control".into(), json!({ "type": "ephemeral", "ttl": "1h" }));
                }
            }
            mapped.push(rest);
        }
        body["system"] = Value::Array(mapped);
    }

    // 2. Messages: lọc rỗng → sort tool_use/result → cache_control 5m assistant cuối.
    if let Some(messages_arr) = body.get_mut("messages").and_then(Value::as_array_mut).map(|a| a.to_vec()) {
        let len = messages_arr.len();
        let mut filtered: Vec<Value> = Vec::with_capacity(len);

        // Pass 1: bỏ cache_control trong block + lọc message rỗng.
        for (i, mut msg) in messages_arr.into_iter().enumerate() {
            if let Some(blocks) = msg.get_mut("content").and_then(Value::as_array_mut) {
                for block in blocks.iter_mut() {
                    if let Some(bmap) = block.as_object_mut() {
                        bmap.remove("cache_control");
                    }
                }
            }
            let is_final_assistant =
                i + 1 == len && msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_ASSISTANT);
            if is_final_assistant || has_valid_content(&msg) {
                filtered.push(msg);
            }
        }

        // Pass 1.5: sắp xếp tool_use/tool_result.
        let filtered = fix_tool_use_ordering(filtered);
        body["messages"] = Value::Array(filtered.clone());

        let last_message_is_user = filtered
            .last()
            .and_then(|m| m.get("role").and_then(Value::as_str))
            .map_or(false, |r| r == schema::ROLE_USER);
        let thinking_enabled = body.get("thinking").and_then(|t| t.get("type")).and_then(Value::as_str)
            == Some("enabled")
            && last_message_is_user;
        // `thinkingEnabled` chỉ được nhánh handlesThinkingBlocks dùng — provider
        // null → nhánh đó dead, giữ biến chỉ để khớp cấu trúc JS (đánh dấu _).
        let _ = thinking_enabled;

        // Pass 2 (đảo): cache_control trên block cuối (không thinking) của assistant cuối.
        let mut last_assistant_processed = false;
        let mut filtered = filtered;
        for msg in filtered.iter_mut().rev() {
            if msg.get("role").and_then(Value::as_str) != Some(schema::ROLE_ASSISTANT) {
                continue;
            }
            let Some(blocks) = msg.get_mut("content").and_then(Value::as_array_mut) else { continue };
            // shortcut: nhánh handlesThinkingBlocks(provider) cắt — provider null
            // nên không xử lý thinking block per-provider (đặt/thay signature).
            if !last_assistant_processed && !blocks.is_empty() {
                for block in blocks.iter_mut().rev() {
                    if !is_thinking_block(block) {
                        if let Some(bmap) = block.as_object_mut() {
                            bmap.insert("cache_control".into(), json!({ "type": "ephemeral" }));
                        }
                        break;
                    }
                }
                last_assistant_processed = true;
            }
        }
        body["messages"] = Value::Array(filtered);
    }

    // 3. Tools: lọc built-in + chuẩn hoá shape Anthropic-native (provider ≠ "claude").
    if let Some(tools_arr) = body.get_mut("tools").and_then(Value::as_array_mut).map(|a| a.to_vec()) {
        let mut tools: Vec<Value> = tools_arr
            .into_iter()
            .filter(|tool| {
                let ttype = tool.get("type");
                ttype.map_or(true, |t| !js_truthy(t)) || ttype.and_then(Value::as_str) == Some("function")
            })
            .map(|tool| {
                if let Some(function) = tool.get("function").filter(|f| js_truthy(f)) {
                    // Chỉ nhận key có mặt (JS: key undefined bị JSON.stringify bỏ).
                    let mut out = Map::new();
                    for key in ["name", "description", "parameters"] {
                        if let Some(v) = function.get(key) {
                            out.insert(key.into(), v.clone());
                        }
                    }
                    return Value::Object(out);
                }
                // const { type, ...rest } = tool — bỏ khoá type.
                match tool {
                    Value::Object(mut map) => {
                        map.remove("type");
                        Value::Object(map)
                    }
                    other => other,
                }
            })
            .collect();

        let last_cacheable = if tools.is_empty() { -1 } else { last_cacheable_tool_index(&tools) };
        tools = tools
            .into_iter()
            .enumerate()
            .map(|(i, tool)| {
                let mut rest = match tool {
                    Value::Object(map) => Value::Object(map),
                    other => other,
                };
                if let Some(map) = rest.as_object_mut() {
                    map.remove("cache_control");
                    if i as i64 == last_cacheable {
                        map.insert("cache_control".into(), json!({ "type": "ephemeral", "ttl": "1h" }));
                    }
                }
                rest
            })
            .collect();

        if tools.is_empty() {
            if let Some(map) = body.as_object_mut() {
                map.remove("tools");
                map.remove("tool_choice");
            }
        } else {
            body["tools"] = Value::Array(tools);
        }
    }

    // shortcut: applyCloaking (billing header + fake user_id cho token OAuth
    // sk-ant-oat) cắt — điều kiện provider null không bao giờ đúng.

    body
}

// ── formats/openai.js ──────────────────────────────────────────────────

/// filterToOpenAIFormat — dọn message/tools/tool_choice về chuẩn OpenAI.
/// shortcut: opts.preserveCacheControl cắt (luôn false khi provider null) →
/// cache_control/signature luôn bị strip khỏi block.
pub(crate) fn filter_to_openai_format(mut body: Value) -> Value {
    let Some(messages) = body.get_mut("messages").and_then(Value::as_array_mut).map(|a| a.to_vec()) else {
        return body;
    };

    let strip_block = |block: &Value| -> Value {
        match block {
            Value::Object(map) => {
                let mut map = map.clone();
                map.remove("signature");
                map.remove("cache_control");
                Value::Object(map)
            }
            other => other.clone(),
        }
    };

    let mapped: Vec<Value> = messages
        .into_iter()
        .map(|msg| {
            let mut msg = msg;
            // developer → system (nhiều provider không nhận developer).
            if msg.get("role").and_then(Value::as_str) == Some(schema::ROLE_DEVELOPER) {
                if let Some(map) = msg.as_object_mut() {
                    map.insert("role".into(), json!(schema::ROLE_SYSTEM));
                }
            }
            let role = msg.get("role").and_then(Value::as_str);
            // tool giữ nguyên; assistant kèm tool_calls giữ nguyên; string giữ nguyên.
            if role == Some(schema::ROLE_TOOL) {
                return msg;
            }
            if role == Some(schema::ROLE_ASSISTANT) && msg.get("tool_calls").is_some() {
                return msg;
            }
            match msg.get("content") {
                Some(Value::String(_)) => return msg,
                Some(Value::Array(blocks)) => {
                    let mut filtered_content: Vec<Value> = Vec::new();
                    for block in blocks {
                        let btype = block.get("type").and_then(Value::as_str);
                        if btype == Some(schema::CLAUDE_THINKING) || btype == Some(schema::CLAUDE_REDACTED_THINKING) {
                            continue;
                        }
                        if schema::VALID_OPENAI_CONTENT_TYPES.contains(&btype.unwrap_or_default()) {
                            filtered_content.push(strip_block(&block));
                        } else if btype == Some(schema::CLAUDE_TOOL_USE) {
                            continue;
                        } else if btype == Some(schema::CLAUDE_TOOL_RESULT) {
                            filtered_content.push(strip_block(&block));
                        }
                    }
                    if filtered_content.is_empty() {
                        filtered_content.push(json!({ "type": schema::OPENAI_TEXT, "text": "" }));
                    }
                    if let Some(map) = msg.as_object_mut() {
                        map.insert("content".into(), Value::Array(filtered_content));
                    }
                    return msg;
                }
                _ => return msg,
            }
        })
        .collect();

    let mapped = mapped;
    // Lọc message chỉ chứa text rỗng (không bao giờ lọc tool / assistant có tool_calls).
    let kept: Vec<Value> = mapped
        .into_iter()
        .filter(|msg| {
            let role = msg.get("role").and_then(Value::as_str);
            if role == Some(schema::ROLE_TOOL) {
                return true;
            }
            if role == Some(schema::ROLE_ASSISTANT) && msg.get("tool_calls").is_some() {
                return true;
            }
            match msg.get("content") {
                Some(Value::String(s)) => !s.trim().is_empty(),
                Some(Value::Array(blocks)) => blocks.iter().any(|b| {
                    let btype = b.get("type").and_then(Value::as_str);
                    (btype == Some(schema::OPENAI_TEXT)
                        && b.get("text").and_then(Value::as_str).map_or(false, |t| !t.trim().is_empty()))
                        || btype != Some(schema::OPENAI_TEXT)
                }),
                _ => true,
            }
        })
        .collect();
    body["messages"] = Value::Array(kept);

    // Mảng tools rỗng → xoá (QWEN chê).
    let tools_empty = body.get("tools").and_then(Value::as_array).map(|t| t.is_empty()).unwrap_or(false);
    if tools_empty {
        if let Some(map) = body.as_object_mut() {
            map.remove("tools");
        }
    }

    // Chuẩn hoá tools về OpenAI (từ Claude/Gemini…).
    if let Some(tools) = body.get_mut("tools").and_then(Value::as_array_mut).map(|a| a.to_vec()) {
        if !tools.is_empty() {
            let mut normalized: Vec<Value> = Vec::new();
            for tool in tools {
                let is_openai = tool.get("type").and_then(Value::as_str) == Some(schema::OPENAI_FUNCTION)
                    && tool.get("function").map_or(false, js_truthy);
                if is_openai {
                    normalized.push(tool);
                    continue;
                }
                // Claude format: {name, description, input_schema}.
                let has_name = tool.get("name").map(js_truthy).unwrap_or(false);
                let has_schema = tool.get("input_schema").map(js_truthy).unwrap_or(false)
                    || tool.get("description").map(js_truthy).unwrap_or(false);
                if has_name && has_schema {
                    normalized.push(json!({
                        "type": schema::OPENAI_FUNCTION,
                        "function": {
                            "name": tool.get("name").cloned().unwrap_or(Value::Null),
                            "description": super::concerns::js_string_or_empty(tool.get("description")),
                            "parameters": match tool.get("input_schema") {
                                Some(v) if js_truthy(v) => v.clone(),
                                _ => empty_schema(),
                            },
                        }
                    }));
                    continue;
                }
                // Gemini format: {functionDeclarations: [...]}.
                if let Some(decls) = tool.get("functionDeclarations").and_then(Value::as_array) {
                    for fn_decl in decls {
                        normalized.push(json!({
                            "type": schema::OPENAI_FUNCTION,
                            "function": {
                                "name": fn_decl.get("name").cloned().unwrap_or(Value::Null),
                                "description": super::concerns::js_string_or_empty(fn_decl.get("description")),
                                "parameters": match fn_decl.get("parameters") {
                                    Some(v) if js_truthy(v) => v.clone(),
                                    _ => empty_schema(),
                                },
                            }
                        }));
                    }
                    continue;
                }
                normalized.push(tool);
            }
            body["tools"] = Value::Array(normalized);
        }
    }

    // Chuẩn hoá tool_choice object về OpenAI (Claude → OpenAI).
    if let Some(choice) = body.get_mut("tool_choice") {
        if choice.is_object() {
            let ctype = choice.get("type").and_then(Value::as_str).map(str::to_string);
            let cname = choice.get("name").and_then(Value::as_str).map(str::to_string);
            match (ctype.as_deref(), cname.as_deref()) {
                (Some("auto"), _) => body["tool_choice"] = json!("auto"),
                (Some("any"), _) => body["tool_choice"] = json!("required"),
                (Some("tool"), Some(name)) if !name.is_empty() => {
                    body["tool_choice"] = json!({ "type": schema::OPENAI_FUNCTION, "function": { "name": name } });
                }
                _ => {}
            }
        }
    }

    body
}

fn empty_schema() -> Value {
    json!({ "type": "object", "properties": {} })
}
