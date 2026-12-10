//! Tray icon + menu (Linux: KSNI/StatusNotifierItem qua D-Bus; Windows: khay hệ thống).
//! App chạy nền khi đóng cửa sổ; menu cho phép mở lại cửa sổ hoặc thoát hẳn.
//! Không có StatusNotifierWatcher trên D-Bus → in log, ẩn tray, app vẫn chạy.

use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder, TrayIconEvent};

const OPEN_ID: &str = "zuv-open";
const QUIT_ID: &str = "zuv-quit";
const TRAY_ID: &str = "zuv-server";

/// Icon 64×64 RGBA (decode sẵn từ tray/icon.png, nhúng trong binary).
const ICON_RGBA: &[u8] = include_bytes!("../assets/icon.rgba");
const ICON_SIZE: u32 = 64;

/// Lệnh tray gửi về vòng lặp UI.
#[derive(Debug, Clone, Copy)]
pub enum Command {
    Show,
    Quit,
}

fn icon() -> Option<Icon> {
    Icon::from_rgba(ICON_RGBA.to_vec(), ICON_SIZE, ICON_SIZE).ok()
}

/// Dựng tray ở thread riêng; trả về receiver để UI poll.
/// `ZUV_NO_TRAY=1` để tắt tray (khi đó đóng cửa sổ = thoát app).
pub fn spawn() -> Receiver<Command> {
    let (tx, rx) = mpsc::channel();
    if std::env::var_os("ZUV_NO_TRAY").is_some_and(|v| v == "1") {
        return rx;
    }
    std::thread::spawn(move || {
        if let Err(e) = run(tx) {
            eprintln!("[zuv] tray không khởi động được: {e}");
        }
    });
    rx
}

fn run(tx: Sender<Command>) -> Result<(), String> {
    let open = MenuItem::with_id(MenuId::new(OPEN_ID), "Mở cửa sổ", true, None);
    let quit = MenuItem::with_id(MenuId::new(QUIT_ID), "Thoát", true, None);
    let sep = PredefinedMenuItem::separator();

    let menu = Menu::with_items(&[&open, &sep, &quit]).map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::new()
        .with_id(TRAY_ID)
        .with_menu(Box::new(menu))
        .with_tooltip("ZCode Usage Viewer");
    if let Some(ic) = icon() {
        builder = builder.with_icon(ic);
    }
    let _tray: TrayIcon = builder.build().map_err(|e| e.to_string())?;

    loop {
        while let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == open.id() {
                let _ = tx.send(Command::Show);
            } else if ev.id == quit.id() {
                let _ = tx.send(Command::Quit);
                return Ok(());
            }
        }
        while let Ok(ev) = TrayIconEvent::receiver().try_recv() {
            if ev.id() == TRAY_ID && matches!(ev, TrayIconEvent::Click { .. }) {
                let _ = tx.send(Command::Show);
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}
