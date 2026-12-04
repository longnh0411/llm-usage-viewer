//! zuv-server — ứng dụng desktop GPUI của zcode-usage-viewer.
//! Đọc DB cục bộ trực tiếp, không còn HTTP server / web build.

mod app;
mod claude;
mod context_window;
mod db;
mod opencode;
mod provider_keys;
mod queries;
mod quota;
mod sources;
mod types;

fn main() {
    if std::env::args().any(|a| a == "--selftest") {
        app::selftest();
        return;
    }
    app::run();
}
