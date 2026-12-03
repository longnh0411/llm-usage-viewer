//! Non-streaming converters (claudeMessageToOpenAICompletion, openAICompletionToClaudeMessage, ollamaBodyToOpenAI).
//! Port của lib/router/translator/non-streaming.ts.

use crate::router::translator::concerns::from_openai_finish;
use serde_json::{json, Map, Value};

fn parse_tool_arguments(value: Option<&Value>) -> Value {
    match value {
        None => json!({}),
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => {
            if let Ok(v) = serde_json::from_str::<Value>(s) {
                if v.is_object() {
                    return v;
                }
            }
            json!({})
        }
        Some(_) => json!({}),
    }
}

/// OpenAI `chat.completion` → Anthropic `message`.
pub fn openai_completion_to_claude_message(response_body: &Value) -> Value {
    let body = response_body;
    let Some(choices) = body.get("choices").and_then(Value::as_array) else {
        return body.clone();
    };
    let Some(choice) = choices.first() else {
        return body.clone();
    };
    let Some(message) = choice.get("message") else {
        return body.clone();
    };
    let mut content: Vec<Value> = Vec::new();
    if let Some(reasoning) = message.get("reasoning_content").and_then(Value::as_str) {
        if !reasoning.is_empty() {
            content.push(json!({ "type": "thinking", "thinking": reasoning }));
        }
    } else if let Some(reasoning) = message.get("reasoning").and_then(Value::as_str) {
        if !reasoning.is_empty() {
            content.push(json!({ "type": "thinking", "thinking": reasoning }));
        }
    }
    if let Some(text) = message.get("content").and_then(Value::as_str) {
        if !text.is_empty() {
            content.push(json!({ "type": "text", "text": text }));
        }
    }
    if let Some(tcs) = message.get("tool_calls").and_then(Value::as_array) {
        for tc in tcs {
            let fnv = tc.get("function").unwrap_or(&Value::Null);
            let id = tc.get("id").and_then(Value::as_str).unwrap_or_default();
            let name = fnv.get("name").and_then(Value::as_str).unwrap_or_default();
            let input = parse_tool_arguments(fnv.get("arguments").filter(|a| a.is_string()));
            content.push(json!({
                "type": "tool_use",
                "id": id,
                "name": name,
                "input": input,
            }));
        }
    }
    if content.is_empty() {
        content.push(json!({ "type": "text", "text": "" }));
    }
    let usage = body.get("usage").unwrap_or(&Value::Null);
    let input_tokens = usage.get("prompt_tokens").and_then(Value::as_i64).unwrap_or(0);
    let output_tokens = usage.get("completion_tokens").and_then(Value::as_i64).unwrap_or(0);
    let finish_reason = choice.get("finish_reason").and_then(Value::as_str);
    json!({
        "id": body.get("id").and_then(Value::as_str).unwrap_or("msg_0").to_string().trim_start_matches("chatcmpl-").to_string(),
        "type": "message",
        "role": "assistant",
        "model": body.get("model").and_then(Value::as_str).unwrap_or("unknown"),
        "content": content,
        "stop_reason": from_openai_finish(finish_reason),
        "stop_sequence": Value::Null,
        "usage": {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
        },
    })
}

/// Anthropic `message` → OpenAI `chat.completion`.
pub fn claude_message_to_openai_completion(response_body: &Value) -> Value {
    let body = response_body;
    let Some(content_arr) = body.get("content").and_then(Value::as_array) else {
        return body.clone();
    };
    let mut text_content = String::new();
    let mut thinking_content = String::new();
    let mut tool_calls: Vec<Value> = Vec::new();
    for block in content_arr {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(t) = block.get("text").and_then(Value::as_str) {
                    text_content.push_str(t);
                }
            }
            Some("thinking") => {
                if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                    thinking_content.push_str(t);
                }
            }
            Some("tool_use") => {
                tool_calls.push(json!({
                    "id": block.get("id"),
                    "type": "function",
                    "function": {
                        "name": block.get("name"),
                        "arguments": block.get("input").map(|i| serde_json::to_string(i).unwrap_or_default()).unwrap_or_default(),
                    },
                }));
            }
            _ => {}
        }
    }
    let mut message = Map::new();
    message.insert("role".into(), json!("assistant"));
    if !text_content.is_empty() {
        message.insert("content".into(), json!(text_content));
    }
    if !thinking_content.is_empty() {
        message.insert("reasoning_content".into(), json!(thinking_content));
    }
    if !tool_calls.is_empty() {
        message.insert("tool_calls".into(), json!(tool_calls));
    }
    if message.get("content").is_none() && message.get("tool_calls").is_none() {
        message.insert("content".into(), json!(""));
    }
    let stop_reason = body.get("stop_reason").and_then(Value::as_str).unwrap_or("stop");
    let finish_reason = match stop_reason {
        "end_turn" => "stop",
        "tool_use" => "tool_calls",
        other => other,
    };
    let input_tokens = body.get("usage").and_then(|u| u.get("input_tokens")).and_then(Value::as_i64).unwrap_or(0);
    let output_tokens = body.get("usage").and_then(|u| u.get("output_tokens")).and_then(Value::as_i64).unwrap_or(0);
    json!({
        "id": format!("chatcmpl-{}", body.get("id").and_then(Value::as_str).unwrap_or("0")),
        "object": "chat.completion",
        "created": crate::router::translator::now_ms() / 1000,
        "model": body.get("model").and_then(Value::as_str).unwrap_or("unknown"),
        "choices": [{
            "index": 0,
            "message": Value::Object(message),
            "finish_reason": finish_reason,
        }],
        "usage": {
            "prompt_tokens": input_tokens,
            "completion_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
        },
    })
}

/// Ollama non-streaming body → OpenAI chat.completion.
pub fn ollama_body_to_openai(body: &Value) -> Value {
    let msg = body.get("message").unwrap_or(&Value::Null);
    let content = msg.get("content").and_then(Value::as_str).unwrap_or_default().to_string();
    let thinking = msg.get("thinking").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut message = Map::new();
    message.insert("role".into(), json!("assistant"));
    if !content.is_empty() {
        message.insert("content".into(), json!(content));
    }
    if !thinking.is_empty() {
        message.insert("reasoning_content".into(), json!(thinking));
    }
    let tool_calls = msg.get("tool_calls").and_then(Value::as_array).cloned().unwrap_or_default();
    if !tool_calls.is_empty() {
        message.insert("tool_calls".into(), json!(tool_calls));
    }
    if message.get("content").is_none() && message.get("tool_calls").is_none() {
        message.insert("content".into(), json!(""));
    }
    let finish_reason = to_openai_finish_of(body);
    let mut out = Map::new();
    out.insert("id".into(), json!(format!("chatcmpl-{}", crate::router::translator::now_ms())));
    out.insert("object".into(), json!("chat.completion"));
    out.insert("created".into(), json!(crate::router::translator::now_ms() / 1000));
    out.insert("model".into(), msg.get("model").cloned().unwrap_or(Value::Null));
    out.insert("choices".into(), json!([{
        "index": 0,
        "message": Value::Object(message),
        "finish_reason": finish_reason,
    }]));
    if let Some(u) = crate::router::translator::concerns::to_openai_usage(body, "ollama") {
        out.insert("usage".into(), u);
    }
    Value::Object(out)
}

fn to_openai_finish_of(body: &Value) -> String {
    // ollama: done_reason "tool_calls" → tool_calls; else stop.
    if let Some(dr) = body.get("done_reason").and_then(Value::as_str) {
        match dr {
            "tool_calls" | "tool_use" => return "tool_calls".into(),
            "length" | "max_tokens" => return "length".into(),
            _ => return "stop".into(),
        }
    }
    "stop".into()
}
