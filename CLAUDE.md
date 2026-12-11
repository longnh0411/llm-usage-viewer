## 🧭 Repo độc lập — tài liệu nằm ngay trong repo

Repo này **không còn** thuộc knowledge base multi-repo (`/kb-*`, `.knowledge-base/`)
— tách ra 2026-12-10 để source code hoạt động độc lập.

- Tổng quan kiến trúc + toàn bộ chức năng + env/data/build: [`docs/OVERVIEW.md`](docs/OVERVIEW.md)
- Hướng dẫn sử dụng/đồng bộ/quota: [`README.md`](README.md)

Trước khi làm feature lớn: đọc `docs/OVERVIEW.md` (mục chức năng + module map),
rồi mới sửa code. Không cần đọc/ghi KB bên ngoài.

## Build & chạy

**Sau MỖI lần sửa code xong, luôn build lại và chạy thử** — không dừng ở mức "đã sửa xong".

App là **một binary Rust desktop dùng GPUI + GPUI Kit**. Không còn Bun/Next.js,
không còn HTTP server, không còn web build: UI đọc thẳng DB cục bộ.

### Build

```bash
cargo build --release --manifest-path server/Cargo.toml
```

Build ghi vào `.output/` (khai báo trong `.cargo/config.toml`, giới hạn 8 job ~50% CPU).
Trên Windows cần toolchain GNU (`stable-x86_64-pc-windows-gnu` + MinGW) và đặt
`CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` để GPUI biên dịch shader lúc chạy
(không cần Windows SDK/fxc).

### Chạy / restart

```bash
# dừng bản đang chạy (nếu có) rồi mở lại
pkill -x zuv-server 2>/dev/null || true
./.output/release/zuv-server
```

Khi cài qua .deb, mở app từ menu ứng dụng (desktop entry `llm-usage-view`).
Trên Windows: `.\scripts\install-windows.ps1` (cài nhanh) hoặc build installer
`.\scripts\build-windows-installer.ps1` → `dist\llm-usage-view_<ver>_x64_setup.exe`
(cần Inno Setup 6: `winget install JRSoftware.InnoSetup`).

### Build lại gói cài đặt

```bash
sudo ./scripts/build-deb.sh              # Linux → dist/*.deb
.\scripts\build-windows-installer.ps1    # Windows → dist/*_x64_setup.exe
```

Không tự bật server HTTP hay `bun run dev` — app giờ là cửa sổ desktop native.

### Kiểm tra nhanh

```bash
timeout 5 ./.output/release/zuv-server; echo "exit=$?"
# exit=124 nghĩa là app mở cửa sổ và chạy ổn (bị timeout dừng), không crash.

# kiểm tra data/quota không cần cửa sổ
./.output/release/zuv-server --selftest
```
