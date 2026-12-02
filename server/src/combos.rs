//! Combo lưu trong `data/router.sqlite` — port từ lib/router/combos-db.ts.

use serde::Serialize;
use std::sync::Mutex;
use std::sync::OnceLock;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Combo {
    pub id: String,
    /// tên combo — dùng làm model string khi client gọi (`model: "haiku"`)
    pub name: String,
    /// danh sách model, thứ tự = thứ tự thử
    pub models: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn db_file() -> std::path::PathBuf {
    crate::db::data_dir().join("router.sqlite")
}

fn conn() -> &'static Mutex<rusqlite::Connection> {
    static CONN: OnceLock<Mutex<rusqlite::Connection>> = OnceLock::new();
    CONN.get_or_init(|| {
        let path = db_file();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = rusqlite::Connection::open(&path).expect("mở router.sqlite");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS combos (
                id         TEXT PRIMARY KEY,
                name       TEXT NOT NULL UNIQUE,
                models     TEXT NOT NULL DEFAULT '[]',
                createdAt  TEXT NOT NULL,
                updatedAt  TEXT NOT NULL
            )",
        )
        .expect("khởi tạo schema combos");
        Mutex::new(conn)
    })
}

fn row_to_combo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Combo> {
    let models_raw: String = row.get("models")?;
    let models: Vec<String> = serde_json::from_str::<Vec<serde_json::Value>>(&models_raw)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| m.as_str().map(|s| s.to_string()))
        .collect();
    Ok(Combo {
        id: row.get::<_, String>("id")?,
        name: row.get::<_, String>("name")?,
        models,
        created_at: row.get::<_, String>("createdAt")?,
        updated_at: row.get::<_, String>("updatedAt")?,
    })
}

pub fn list_combos() -> Result<Vec<Combo>, String> {
    let conn = conn().lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT * FROM combos ORDER BY createdAt ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_combo)
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

pub fn get_combo_by_name(name: &str) -> Option<Combo> {
    let conn = conn().lock().unwrap();
    conn.query_row("SELECT * FROM combos WHERE name = ?1", [name], row_to_combo)
        .ok()
}

fn new_uuid_v4() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub fn create_combo(name: &str, models: &[String]) -> Result<Combo, String> {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let id = new_uuid_v4();
    let conn = conn().lock().unwrap();
    conn.execute(
        "INSERT INTO combos (id, name, models, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![id, name, serde_json::to_string(models).unwrap_or_default(), now, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(Combo {
        id,
        name: name.to_string(),
        models: models.to_vec(),
        created_at: now.clone(),
        updated_at: now,
    })
}

pub fn update_combo(id: &str, patch: &serde_json::Value) -> Result<Option<Combo>, String> {
    let existing = {
        let conn = conn().lock().unwrap();
        conn.query_row("SELECT * FROM combos WHERE id = ?1", [id], row_to_combo)
            .ok()
    };
    let Some(current) = existing else {
        return Ok(None);
    };
    let next = Combo {
        name: patch
            .get("name")
            .and_then(|n| n.as_str())
            .map(|s| s.to_string())
            .unwrap_or(current.name),
        models: patch
            .get("models")
            .and_then(|m| m.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|m| m.as_str())
                    .filter(|m| !m.trim().is_empty())
                    .map(|m| m.to_string())
                    .collect()
            })
            .unwrap_or(current.models),
        ..current
    };
    let updated_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let conn = conn().lock().unwrap();
    conn.execute(
        "UPDATE combos SET name = ?1, models = ?2, updatedAt = ?3 WHERE id = ?4",
        rusqlite::params![
            next.name,
            serde_json::to_string(&next.models).unwrap_or_default(),
            updated_at,
            id
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(Combo { updated_at, ..next }))
}

pub fn delete_combo(id: &str) -> Result<bool, String> {
    let conn = conn().lock().unwrap();
    let changes = conn.execute("DELETE FROM combos WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
    Ok(changes > 0)
}
