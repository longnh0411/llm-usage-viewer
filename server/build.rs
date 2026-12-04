//! Vá thiếu symlink dev (`libfoo.so`) cho các thư viện X11 chỉ có runtime
//! (`libfoo.so.N`) trên một số bản Ubuntu tối giản.
//!
//! `gpui` link tới `xkbcommon-x11` và `xcb-xkb`; gói runtime cài `.so.0` nhưng
//! không cài symlink `.so` (thuộc gói `-dev`). Build script tạo symlink tạm
//! trong OUT_DIR và thêm vào đường tìm kiếm của linker, để `cargo build` chạy
//! được mà không cần sudo/apt.

#[cfg(target_os = "linux")]
fn main() {
    use std::os::unix::fs::symlink;
    use std::path::{Path, PathBuf};

    let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let dirs = [
        "/usr/lib/x86_64-linux-gnu",
        "/usr/lib/aarch64-linux-gnu",
        "/usr/lib64",
        "/usr/lib",
    ];
    let names = ["xkbcommon-x11", "xcb-xkb"];

    for name in names {
        let dev = format!("lib{name}.so");
        let mut have_dev = false;
        for dir in dirs {
            if Path::new(dir).join(&dev).exists() {
                have_dev = true;
                break;
            }
        }
        if have_dev {
            continue;
        }
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            let mut candidates: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.starts_with(&format!("lib{name}.so.")))
                        .unwrap_or(false)
                })
                .collect();
            candidates.sort();
            if let Some(real) = candidates.last() {
                let link = out.join(&dev);
                let _ = std::fs::remove_file(&link);
                if symlink(real, &link).is_ok() {
                    println!("cargo:rustc-link-search=native={}", out.display());
                }
                break;
            }
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn main() {}
