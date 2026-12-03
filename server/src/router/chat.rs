//! Router core — xử lý 1 request chat tới upstream provider.
//! Port từ lib/router/chat.ts.

use crate::router::catalog;
use crate::router::combo;
use crate::router::executor::{self, ExecCreds, UpstreamTarget, ProviderId};
use crate::router::glm_credential;
use crate::router::translator::concerns::{default_claude_tool_type, strip_thinking_suffix};
use crate::router::translator::{
    self, init_state, SourceFormat, UpstreamFormat, XlateState,
};
use crate::provider_keys;

use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

fn err_response(status: u16, message: &str) -> Response {
    let status_code = axum::http::StatusCode::from_u16(status)
        .unwrap_or(axum::http::StatusCode::BAD_REQUEST);
    let body = Json(json!({ "error": { "message": message } }));
    (status_code, body).into_response()
}

fn provider_credential(provider: ProviderId) -> Option<String> {
    match provider {
        ProviderId::Glm => glm_credential::get_glm_token(),
        ProviderId::Ollama => provider_keys::get_provider_key("ollama"),
    }
}

pub fn detect_source_format(body: &Value) -> SourceFormat {
    let has_openai_marker = body.get("stream_options").is_some()
        || body.get("response_format").is_some()
        || body.get("logprobs").is_some()
        || body.get("top_logprobs").is_some()
        || body.get("n").is_some()
        || body.get("presence_penalty").is_some()
        || body.get("frequency_penalty").is_some()
        || body.get("logit_bias").is_some()
        || body.get("user").is_some();
    if has_openai_marker {
        SourceFormat::Openai
    } else {
        SourceFormat::Claude
    }
}

/// UpstreamTarget cho (sourceFormat, resolved model).
fn build_target(source_format: SourceFormat, resolved: &catalog::ResolvedModel) -> UpstreamTarget {
    let (provider, upstream_model_id, upstream_format) = match resolved.provider {
        ProviderId::Glm => {
            let ep = catalog::glm_endpoint_for(source_format);
            let upstream_model_id = resolved.upstream_model_id.clone();
            (ProviderId::Glm, upstream_model_id, ep.format)
        }
        ProviderId::Ollama => {
            let p = resolved.provider_config;
            (ProviderId::Ollama, resolved.upstream_model_id.clone(), p.format)
        }
    };
    // EndpointSpec: chọn theo provider + format của target.
    let endpoint = match (provider, upstream_format) {
        (ProviderId::Glm, UpstreamFormat::Claude) => {
            let ep = catalog::glm_endpoint_for(source_format);
            executor::EndpointSpec {
                base_url: ep.base_url.to_string(),
                url_suffix: ep.url_suffix.to_string(),
                fixed_headers: ep
                    .headers
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
                auth: executor::AuthSpec {
                    header: ep.auth.header.to_string(),
                    scheme: match ep.auth.scheme {
                        catalog::AuthScheme::Bearer => executor::AuthScheme::Bearer,
                        catalog::AuthScheme::Raw => executor::AuthScheme::Raw,
                    },
                },
            }
        }
        (ProviderId::Glm, UpstreamFormat::Openai) => {
            let ep = catalog::glm_endpoint_for(source_format);
            executor::EndpointSpec {
                base_url: ep.base_url.to_string(),
                url_suffix: ep.url_suffix.to_string(),
                fixed_headers: vec![],
                auth: executor::AuthSpec {
                    header: ep.auth.header.to_string(),
                    scheme: match ep.auth.scheme {
                        catalog::AuthScheme::Bearer => executor::AuthScheme::Bearer,
                        catalog::AuthScheme::Raw => executor::AuthScheme::Raw,
                    },
                },
            }
        }
        (ProviderId::Ollama, _) => {
            let p = resolved.provider_config;
            executor::EndpointSpec {
                base_url: p.base_url.to_string(),
                url_suffix: p.url_suffix.to_string(),
                fixed_headers: vec![],
                auth: executor::AuthSpec {
                    header: p.auth.header.to_string(),
                    scheme: match p.auth.scheme {
                        catalog::AuthScheme::Bearer => executor::AuthScheme::Bearer,
                        catalog::AuthScheme::Raw => executor::AuthScheme::Raw,
                    },
                },
            }
        }
        _ => unreachable!(),
    };
    UpstreamTarget {
        provider,
        model_id: resolved.model_id.clone(),
        upstream_model_id,
        upstream_format,
        endpoint,
    }
}

/// Xử lý 1 request chat → Response cho client (SSE hoặc JSON).
pub async fn handle_router_chat(source_format: SourceFormat, body: Value) -> Response {
    if !body.is_object() {
        return err_response(400, "Body không phải JSON hợp lệ");
    }
    let model = body.get("model").and_then(Value::as_str).unwrap_or("");
    if model.is_empty() {
        return err_response(400, "Thiếu trường \"model\"");
    }
    // Model combo?
    if let Some(models) = combo::resolve_combo_models(model) {
        for m in models {
            if let Ok(res) = call_single_model(source_format, &body, &m).await {
                if res.status().is_success() {
                    return res;
                }
            }
        }
        return err_response(503, "Combo không có model nào thành công");
    }
    let Some(resolved) = catalog::resolve_model(model) else {
        return err_response(400, "Model không hợp lệ");
    };
    let _ = resolved;
    match call_single_model(source_format, &body, model).await {
        Ok(res) => res,
        Err(e) => err_response(500, &e),
    }
}

async fn call_single_model(
    source_format: SourceFormat,
    body: &Value,
    model: &str,
) -> Result<Response, String> {
    let resolved = catalog::resolve_model(model)
        .ok_or_else(|| format!("Model không hợp lệ: {model}"))?;
    let target = build_target(source_format, &resolved);
    let creds = provider_credential(target.provider)
        .ok_or_else(|| format!("Chưa cấu hình API key cho provider \"{}\"", target.provider.as_str()))?;

    let source_format = detect_source_format(body);
    let target_format = target.upstream_format;
    let stream = body.get("stream").and_then(Value::as_bool).unwrap_or(false);
    let translated = translator::translate_request(
        source_format,
        target_format,
        &target.upstream_model_id,
        body,
        stream,
        &creds,
    )
    .map_err(|e| e)?;
    let mut translated = translated;
    if let Some(m) = translated.get_mut("model") {
        *m = json!(strip_thinking_suffix(&target.upstream_model_id));
    }
    if target.upstream_format == UpstreamFormat::Claude {
        if let Some(tools) = translated.get_mut("tools").and_then(Value::as_array_mut) {
            default_claude_tool_type(tools);
        }
    }
    let exec_creds = ExecCreds { api_key: creds };
    let upstream = executor::execute_upstream(&target, translated, stream, &exec_creds)
        .await
        .map_err(|e| e)?;
    if !upstream.status().is_success() {
        let status = upstream.status().as_u16();
        let text = upstream.text().await.unwrap_or_default();
        return Err(format!("Upstream {status}: {text}"));
    }

    if !stream {
        let raw = match upstream.json().await {
            Ok(v) => v,
            Err(_) => return Err("Upstream trả body không phải JSON".into()),
        };
        let openai_body = if target.upstream_format == UpstreamFormat::Ollama {
            crate::router::translator::non_streaming::ollama_body_to_openai(&raw)
        } else {
            raw
        };
        let status = axum::http::StatusCode::OK;
        let resp: Response;
        if source_format == SourceFormat::Openai {
            if target.upstream_format == UpstreamFormat::Claude {
                let v = crate::router::translator::non_streaming::claude_message_to_openai_completion(&openai_body);
                resp = (status, Json(v)).into_response();
            } else {
                resp = (status, Json(openai_body)).into_response();
            }
        } else {
            if target.upstream_format == UpstreamFormat::Claude {
                resp = (status, Json(openai_body)).into_response();
            } else {
                let v = crate::router::translator::non_streaming::openai_completion_to_claude_message(&openai_body);
                resp = (status, Json(v)).into_response();
            }
        }
        return Ok(resp);
    }

    // Streaming: pump upstream bytes, convert chunks via translate_response.
    Ok(stream_upstream_response(upstream, target.upstream_format, source_format))
}

/// Đọc stream upstream (SSE hoặc NDJSON) → emit SSE cho client (đã dịch sang format client).
fn stream_upstream_response(
    upstream: reqwest::Response,
    upstream_format: UpstreamFormat,
    source_format: SourceFormat,
) -> Response {
    use futures_util::StreamExt;
    let (mut tx, rx) = tokio::sync::mpsc::channel::<String>(64);
    tokio::spawn(async move {
        let mut state: XlateState = init_state(source_format);
        let mut buf = String::new();
        let mut stream = upstream.bytes_stream();
        loop {
            match stream.next().await {
                Some(Ok(frame)) => {
                    buf.push_str(&String::from_utf8_lossy(&frame));
                    if upstream_format == UpstreamFormat::Ollama {
                        while let Some(idx) = buf.find('\n') {
                            let line: String = buf[..idx].to_string();
                            buf = buf[idx + 1..].to_string();
                            if line.trim().is_empty() { continue; }
                            if let Ok(chunk) = serde_json::from_str::<Value>(&line) {
                                if let Some(openai_chunk) =
                                    crate::router::translator::response::ollama_to_openai_response(&chunk, &mut state)
                                {
                                    let conv = translator::translate_response(
                                        UpstreamFormat::Ollama,
                                        source_format,
                                        &openai_chunk,
                                        &mut state,
                                    );
                                    for c in conv {
                                        let line = format!("data: {}\n\n", serde_json::to_string(&c).unwrap_or_default());
                                        let _ = tx.send(line).await;
                                    }
                                }
                            }
                        }
                    } else {
                        while let Some(idx) = buf.find("\n\n") {
                            let raw = buf[..idx].to_string();
                            buf = buf[idx + 2..].to_string();
                            let out = convert_sse_event(raw, upstream_format, source_format, &mut state);
                            for c in out {
                                let line = format!("data: {}\n\n", serde_json::to_string(&c).unwrap_or_default());
                                let _ = tx.send(line).await;
                            }
                        }
                        // tail (incomplete event) — chờ
                    }
                }
                _ => break,
            }
        }
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        match rx.recv().await {
            Some(line) => Some((Ok::<axum::body::Bytes, std::io::Error>(axum::body::Bytes::from(line.into_bytes())), rx)),
            None => None,
        }
    });
    let body = axum::body::Body::from_stream(stream);
    let mut resp = Response::new(body);
    resp.headers_mut().insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    resp
}

fn convert_sse_event(
    raw_event: String,
    upstream_format: UpstreamFormat,
    source_format: SourceFormat,
    state: &mut XlateState,
) -> Vec<Value> {
    // Lấy data: payload
    let data_lines: Vec<String> = raw_event
        .lines()
        .filter(|l| l.starts_with("data:"))
        .map(|l| l.trim_start_matches("data:").trim_start().to_string())
        .collect();
    if data_lines.is_empty() {
        return Vec::new();
    }
    let data = data_lines.join("\n");
    if data == "[DONE]" {
        return Vec::new();
    }
    let Ok(chunk) = serde_json::from_str(&data) else {
        return Vec::new();
    };
    let converted = translator::translate_response(upstream_format, source_format, &chunk, state);
    converted
}
