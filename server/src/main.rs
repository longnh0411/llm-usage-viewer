//! zuv-server — ứng dụng desktop GPUI của zcode-usage-viewer.
//! Đọc DB cục bộ trực tiếp, không còn HTTP server / web build.

// Trên Windows: app là GUI-subsystem → không tạo cửa sổ console nào khi mở.
#![cfg_attr(windows, windows_subsystem = "windows")]

mod app;
mod canonical;
mod claude;
mod context_window;
mod db;
mod declarative;
mod opencode;
mod provider_keys;
mod queries;
mod quota;
mod sources;
mod sync;
mod tray;
mod types;

/// Gắn vào console của tiến trình cha (nếu chạy từ terminal) để `println!`
/// và `--selftest` vẫn in ra bình thường. Mở từ shortcut/Explorer thì không có
/// console cha nên hàm này không làm gì — cũng không tạo cửa sổ mới.
#[cfg(windows)]
fn attach_parent_console() {
    use std::ffi::c_void;

    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
        fn GetStdHandle(which: u32) -> *mut c_void;
        fn SetStdHandle(which: u32, handle: *mut c_void) -> i32;
        fn CreateFileW(
            name: *const u16,
            access: u32,
            share: u32,
            security: *mut c_void,
            disposition: u32,
            flags: u32,
            template: *mut c_void,
        ) -> *mut c_void;
    }

    const ATTACH_PARENT_PROCESS: u32 = 0xFFFF_FFFF;
    const STD_OUTPUT_HANDLE: u32 = 0xFFFF_FFF5;
    const STD_ERROR_HANDLE: u32 = 0xFFFF_FFF4;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_SHARE_READ: u32 = 1;
    const FILE_SHARE_WRITE: u32 = 2;
    const OPEN_EXISTING: u32 = 3;
    const INVALID_HANDLE_VALUE: isize = -1;

    unsafe {
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        // Giữ nguyên stdout/stderr nếu đã được redirect (vd. `> file` hoặc
        // Start-Process -RedirectStandardOutput); chỉ mở CONOUT$ khi chưa có.
        let current = GetStdHandle(STD_OUTPUT_HANDLE);
        if !current.is_null() && current as isize != INVALID_HANDLE_VALUE {
            return;
        }
        let name: Vec<u16> = "CONOUT$\0".encode_utf16().collect();
        let handle = CreateFileW(
            name.as_ptr(),
            GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        );
        if handle as isize != INVALID_HANDLE_VALUE {
            SetStdHandle(STD_OUTPUT_HANDLE, handle);
            SetStdHandle(STD_ERROR_HANDLE, handle);
        }
    }
}

fn main() {
    #[cfg(windows)]
    attach_parent_console();

    if std::env::args().any(|a| a == "--selftest") {
        app::selftest();
        return;
    }

    // `--export-usage [DIR]` — xuất snapshot usage để đồng bộ giữa các máy,
    // không mở cửa sổ. Không truyền DIR thì dùng `ZUV_SYNC_DIR` / ~/Sync/zuv-usage.
    let args: Vec<String> = std::env::args().collect();
    if let Some(pos) = args.iter().position(|a| a == "--export-usage") {
        let dir = args
            .get(pos + 1)
            .filter(|a| !a.starts_with("--"))
            .map(std::path::PathBuf::from)
            .unwrap_or_else(sync::default_export_dir);
        // Mặc định bỏ qua khi fingerprint chưa đổi để không đẩy file lên
        // Syncthing mỗi 15 phút; `--force` để xuất lại bằng mọi giá.
        let force = args.iter().any(|a| a == "--force");
        match sync::export_usage(&dir, force) {
            Ok(files) if files.is_empty() => {
                println!("Không có dữ liệu mới để xuất (dùng --force để xuất lại).");
            }
            Ok(files) => {
                for f in files {
                    println!("đã xuất: {}", f.display());
                }
            }
            Err(e) => {
                eprintln!("[zuv] export usage lỗi: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    app::run();
}
