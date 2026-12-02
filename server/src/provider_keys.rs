//! Provider API key lưu trong `data/provider-keys.json` (không bao giờ trả giá trị qua API).
//! Port từ lib/provider-keys.ts; file nằm trong `db::data_dir()`.

use std::collections::HashMap;
use std::path::PathBuf;

pub const KEY_NAMES: [&str; 4] = ["ollama", "zcode", "commandcode", "glm"];

fn keys_file() -> PathBuf {
    crate::db::data_dir().join("provider-keys.json")
}

/// Đọc file, chấp nhận cả 2 cách đặt tên: provider id ('ollama') hoặc tên env ('OLLAMA_API_KEY').
fn read_all() -> HashMap<String, String> {
    let raw = match std::fs::read_to_string(keys_file()) {
        Ok(r) => r,
        Err(_) => return HashMap::new(),
    };
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return HashMap::new();
    };
    let Some(obj) = parsed.as_object() else {
        return HashMap::new();
    };
    let mut out = HashMap::new();
    for name in KEY_NAMES {
        let v = obj.get(name).or_else(|| obj.get(&format!("{}_API_KEY", name.to_uppercase())));
        if let Some(v) = v.and_then(|v| v.as_str()) {
            let t = v.trim();
            if !t.is_empty() {
                out.insert(name.to_string(), t.to_string());
            }
        }
    }
    out
}

fn write_all(data: &HashMap<String, String>) {
    use std::io::Write;
    let file = keys_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // giữ thứ tự key ổn định theo KEY_NAMES
    let mut ordered = serde_json::Map::new();
    for name in KEY_NAMES {
        if let Some(v) = data.get(name) {
            ordered.insert(name.to_string(), serde_json::Value::String(v.clone()));
        }
    }
    let body = serde_json::to_string_pretty(&serde_json::Value::Object(ordered)).unwrap_or_default();
    if let Ok(mut f) = std::fs::File::create(&file) {
        let _ = f.write_all(body.as_bytes());
        let _ = f.write_all(b"\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600));
        }
    }
}

/// Key đang dùng cho provider: chỉ lấy từ provider-keys.json.
pub fn get_provider_key(name: &str) -> Option<String> {
    read_all().get(name).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Lưu key (chuỗi rỗng = xoá key trong file).
pub fn save_provider_key(name: &str, key: &str) {
    let mut data = read_all();
    let value = key.trim();
    if value.is_empty() {
        data.remove(name);
    } else {
        data.insert(name.to_string(), value.to_string());
    }
    write_all(&data);
}

/// Trạng thái hiển thị — KHÔNG bao giờ trả về giá trị key.
pub fn provider_key_status(name: &str) -> serde_json::Value {
    serde_json::json!({
        "configured": get_provider_key(name).is_some(),
        "source": if get_provider_key(name).is_some() { serde_json::json!("file") } else { serde_json::Value::Null },
    })
}
