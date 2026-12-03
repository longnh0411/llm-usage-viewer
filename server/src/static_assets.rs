//! Handler static cho frontend đã embed vào binary + SPA fallback.
//! shortcut: GET-only; mọi path không khớp file → index.html (SPA fallback).

use axum::extract::{Path, Request};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, Router};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "frontend/dist"]
struct EmbedFrontend;

fn mime_of(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// GET /{*path} — path không khớp file → index.html (SPA fallback).
async fn serve_file(Path(path): Path<String>) -> Response {
    let path = path.trim_start_matches('/');
    if let Some(content) = EmbedFrontend::get(path) {
        return file_response(content.data, mime_of(path));
    }
    let Some(content) = EmbedFrontend::get("index.html") else {
        return (StatusCode::NOT_FOUND, "missing index").into_response();
    };
    file_response(content.data, "text/html; charset=utf-8")
}

fn file_response(data: std::borrow::Cow<'static, [u8]>, mime: &'static str) -> Response {
    let mut resp = Response::new(axum::body::Body::from(data));
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_str(mime).unwrap());
    resp
}

async fn serve_index() -> Response {
    let Some(content) = EmbedFrontend::get("index.html") else {
        return (StatusCode::NOT_FOUND, "missing index").into_response();
    };
    file_response(content.data, "text/html; charset=utf-8")
}

pub fn static_routes() -> Router {
    Router::new().route("/", get(serve_index)).fallback_service(Router::new().route("/{*path}", get(serve_file)))
}
