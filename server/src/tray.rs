//! Tray icon + menu cho zuv-server (Linux: KSNI/StatusNotifierItem qua D-Bus).
//! Menu: Mở dashboard (mở browser) / Thoát (tắt server).
//! Không có StatusNotifierWatcher trên D-Bus → ẩn tray, server vẫn chạy.

use std::process::Command;
use std::time::Duration;

use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder, TrayIconEvent};

const OPEN_ID: &str = "zuv-open";
const QUIT_ID: &str = "zuv-quit";
const TRAY_ID: &str = "zuv-server";

/// Icon 64×64 RGBA (decode sẵn từ tray/icon.png, nhúng trong binary).
const ICON_RGBA: &[u8] = include_bytes!("../assets/icon.rgba");
const ICON_SIZE: u32 = 64;

fn icon() -> Option<Icon> {
    Icon::from_rgba(ICON_RGBA.to_vec(), ICON_SIZE, ICON_SIZE).ok()
}

fn open_dashboard(port: u16) {
    let url = format!("http://127.0.0.1:{port}/");
    for opener in ["xdg-open", "gio", "gnome-open", "kde-open", "wslview"] {
        let spawned = Command::new(opener)
            .arg(&url)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .is_ok();
        if spawned {
            return;
        }
    }
    eprintln!("[zuv] không mở được browser: {url}");
}

/// Chạy tray ở thread riêng (KSNI tự lo main-loop của nó).
pub fn spawn(port: u16) {
    std::thread::spawn(move || {
        if let Err(e) = run(port) {
            eprintln!("[zuv] tray không khởi động được: {e}");
        }
    });
}

fn run(port: u16) -> Result<(), String> {
    let open = MenuItem::with_id(MenuId::new(OPEN_ID), "Mở dashboard", true, None);
    let quit = MenuItem::with_id(MenuId::new(QUIT_ID), "Thoát", true, None);
    let sep = PredefinedMenuItem::separator();

    let menu = Menu::with_items(&[&open, &sep, &quit]).map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::new()
        .with_id(TRAY_ID)
        .with_menu(Box::new(menu))
        .with_tooltip("zcode-usage-viewer");
    if let Some(ic) = icon() {
        builder = builder.with_icon(ic);
    }
    let _tray: TrayIcon = builder.build().map_err(|e| e.to_string())?;

    loop {
        if let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == open.id() {
                open_dashboard(port);
            } else if ev.id == quit.id() {
                std::process::exit(0);
            }
        }
        if let Ok(ev) = TrayIconEvent::receiver().try_recv() {
            if ev.id() == TRAY_ID {
                if let TrayIconEvent::Click { .. } = ev {
                    open_dashboard(port);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}
