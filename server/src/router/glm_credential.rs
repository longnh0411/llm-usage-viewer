//! Credential GLM — port từ lib/router/glm-credential.ts.
//! Ưu tiên key nhập tay (provider-keys.json 'glm'), fallback connection `glm`
//! trong DB 9Router (token đã đăng nhập ở 9Router dùng ngay không phải copy).

use crate::provider_keys::get_provider_key;
use std::path::PathBuf;

fn nine_router_db_path() -> PathBuf {
    if let Ok(p) = std::env::var("NINEROUTER_DB_PATH") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join("9router").join("db").join("data.sqlite");
        }
    }
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".9router").join("db").join("data.sqlite")
}

/// Đọc access token của connection `glm` trong DB 9Router (readonly).
fn token_from_nine_router_db() -> Option<String> {
    let file = nine_router_db_path();
    if !file.exists() {
        return None;
    }
    let conn = crate::db::open_readonly(&file).ok()?;
    let data: Option<String> = conn
        .query_row(
            "SELECT data FROM providerConnections WHERE provider = 'glm' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .ok();
    let parsed: serde_json::Value = serde_json::from_str(&data?).ok()?;
    parsed
        .get("accessToken")
        .and_then(|t| t.as_str())
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

/// Token GLM dùng cho router: key nhập tay trước, fallback DB 9Router.
pub fn get_glm_token() -> Option<String> {
    if let Some(from_file) = get_provider_key("glm") {
        return Some(from_file);
    }
    token_from_nine_router_db()
}
