//! Đường dẫn DB/data — port từ lib/db.ts, cộng thư mục data chuẩn OS (P5 đóng gói).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const DB_FILENAME: &str = "db.sqlite";

fn first_existing_dir(candidates: Vec<PathBuf>) -> PathBuf {
    for dir in &candidates {
        if dir.is_dir() {
            return dir.clone();
        }
    }
    candidates.last().expect("candidates rỗng").clone()
}

/// Thư mục data của app: env `ZUV_DATA_DIR` > chuẩn OS (`~/.local/share/zcode-usage-viewer`
/// / `%APPDATA%`) > `./data` khi không có gì khác. Lần chạy đầu tự copy file data cũ
/// từ `./data` (repo) sang chỗ mới — chỉ copy, không bao giờ xoá.
pub fn data_dir() -> PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = if let Some(custom) = std::env::var_os("ZUV_DATA_DIR") {
            PathBuf::from(custom)
        } else if let Some(base) = dirs::data_dir() {
            base.join("zcode-usage-viewer")
        } else {
            PathBuf::from("data")
        };
        migrate_legacy_data(&dir);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("[zuv] không tạo được thư mục data {}: {e}", dir.display());
        }
        dir
    })
    .clone()
}

fn migrate_legacy_data(target: &Path) {
    let legacy = Path::new("data");
    if !legacy.join("provider-keys.json").exists() {
        return;
    }
    if target == legacy || target.join("provider-keys.json").exists() {
        return;
    }
    if std::fs::create_dir_all(target).is_err() {
        return;
    }
    let entries = match std::fs::read_dir(legacy) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let dest = target.join(entry.file_name());
            if !dest.exists() {
                let _ = std::fs::copy(&p, &dest);
            }
        }
    }
    eprintln!("[zuv] đã copy data cũ từ {} sang {}", legacy.display(), target.display());
}

/// Thư mục chứa db.sqlite của ZCode CLI: env `ZCODE_DB_DIR` > `~/.zcode/cli/db`.
pub fn db_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("ZCODE_DB_DIR") {
        return PathBuf::from(custom);
    }
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    first_existing_dir(vec![home.join(".zcode").join("cli").join("db")])
}

pub fn live_db_path() -> PathBuf {
    db_dir().join(DB_FILENAME)
}

/// Nhãn máy (home/work/...) hiện trong dashboard: env `MACHINE_LABEL` > hostname.
pub fn machine_label() -> String {
    if let Ok(l) = std::env::var("MACHINE_LABEL") {
        if !l.is_empty() {
            return l;
        }
    }
    hostname::get()
        .map(|h| h.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "unknown".to_string())
}

/// Mở connection SQLite chỉ-đọc (WAL cho phép nhiều reader cùng lúc, không lock app ZCode).
pub fn open_readonly(file: &Path) -> rusqlite::Result<rusqlite::Connection> {
    rusqlite::Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
}
