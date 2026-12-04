# Kế hoạch chuyển backend sang Rust + đóng gói app

> Nhánh: `rust-migration`. Mục tiêu: thay phần backend Bun/Next.js bằng **1 file binary duy nhất
> mỗi hệ điều hành** (Linux + Windows), frontend React nhúng sẵn trong binary, tray riêng không cần —
> cùng cổng 3111, cùng file DB — không migrate data.

## Hiện trạng

| Khối | LOC | Ghi chú |
|---|---|---|
| Backend `lib/` (TS) | ~4.3k | queries (962), claude (665), opencode (359), commandcode (218)… |
| Router `lib/router/` (JS) | ~9.5k | translator openai↔claude↔ollama, executors, SSE stream, oauth/token-refresh, pricing |
| Frontend `app/_components/` | ~5k | React 19, recharts, xyflow — **giữ nguyên, không chuyển** |
| Data | — | `~/.zcode/cli/db/db.sqlite`, `data/router.sqlite`, `data/claude-cache.sqlite`, `provider-keys.json`, `jwt-secret` |

Quyết định lớn: **chỉ chuyển backend sang Rust**. Frontend build static export rồi **nhúng thẳng vào binary** (`rust-embed`) — sản phẩm cuối là 1 file chạy được, không cần cài Bun/Node. Không dùng Leptos/Dioxus — recharts/xyflow không có tương đương, chi phí gấp nhiều lần không lợi ích.

## Stack Rust

- `axum` + `tokio` — HTTP server, SSE (`Body::from_stream`)
- `rusqlite` (bundled) — đọc/ghi thẳng file SQLite hiện có, schema không đổi
- `reqwest` (stream) — thay `undici`
- `serde`/`serde_json`, `jsonwebtoken` (thay `jose`), `bcrypt` (thay `bcryptjs`)
- `rust-embed` — nhúng frontend `./out` vào binary
- `tray-icon` — icon tray tích hợp sẵn (thay tray Python + PowerShell)
- `dirs` — thư mục data chuẩn từng OS

## Các pha

### P0 — Khóa hợp đồng (trước khi viết dòng Rust đầu tiên) ✅ **XONG 2026-12-02**
1. ✅ Golden fixture: `scripts/capture-golden.sh` → `golden/` (26 endpoint + 2 SSE stream thật + shape lỗi 401/404; đã scrub key/token, mask nội dung hội thoại).
2. ✅ Schema: `golden/schema/router.sql`, `golden/schema/claude-cache.sql` (máy này chưa có `db.sqlite` live — bỏ qua).
3. ✅ Quy ước so khớp: `golden/README.md` — JSON so cấu trúc (field + kiểu), SSE so loại event + thứ tự, status code khớp chính xác.

### P1 — Scaffold + API đọc (≈2k LOC) ✅ **XONG 2026-12-02**
- ✅ Cargo workspace `server/` (axum + tokio + rusqlite bundled), chạy song song cổng 3112 qua `scripts/run-rust.sh` (data riêng `.run-data/` copy từ `data/`).
- ✅ Port: sessions/daily/live/sources/quota ×4/router-flow(stub) — commit `f90f737`.
- ✅ `scripts/compare-golden.sh` so shape tự động: 24/24 endpoint JSON khớp golden.

### P2 — Auth + CRUD ✅ **XONG 2026-12-02**
- ✅ `/api/auth/*`: JWT HS256 cookie + bcrypt + limiter 5 lần sai (30s→2m→10m→30m) — khớp shape 401/429.
- ✅ `/api/provider-keys` GET/POST, `/api/combos` GET/POST/PATCH/DELETE (schema `router.sqlite` giữ nguyên).

### P3 — Router proxy (nặng nhất, tách nhỏ theo module)
Port theo thứ tự phụ thuộc, mỗi module 1 bộ test fixture riêng:
1. `translator/` request+response formats (openai↔claude↔ollama, maxTokens, thinking) — thuần biến đổi JSON, dễ test nhất, làm trước.
2. `providers/` registry, capabilities, pricing, model catalog.
3. `utils/stream.js` + SSE handler + `transformer/streamToJsonConverter`.
4. `executors/` + combo fallback (`runComboFallback`) — thử tuần tự combo, đổi model khi lỗi.
5. `services/` oauthCredentialManager, tokenRefresh, accountFallback — **bắt buộc test với credential thật**, phần này sai là mất đăng nhập upstream.
- Endpoint cuối: `/api/v1/chat/completions`, `/api/v1/messages` (kèm CORS OPTIONS), stream không buffer.

### P4 — Frontend Vite SPA + nhúng vào binary ✅ *(điều chỉnh: Next `output:'export'` không khả thi vì mọi route /api là force-dynamic → build export sẽ lỗi; app chỉ có 3 page thuần client nên chuyển sang Vite SPA là đúng mục tiêu single-binary)*
- `frontend/` — Vite + React (giữ nguyên `app/_components`, tailwind v4, recharts/xyflow/lucide).
- Định tuyến: 3 page (`/`, `/login`, `/router`) theo path, fetch `/api` client-side như cũ.
- Build ra `frontend/dist`, `rust-embed` nhúng vào binary; axum serve asset + fallback index.html cho SPA route.

### P5 — Đóng gói app Linux + Windows ✅ *(phần Linux xong; Windows binary chờ GHA matrix)*

Vấn đề phải sửa trước: app hiện ghi data theo `process.cwd()` (`data/provider-keys.json`, `data/router.sqlite`… — xem `lib/provider-keys.ts:7`) — exe chạy từ thư mục bất kỳ sẽ không tìm thấy data. Vì vậy:

1. **Thư mục data chuẩn từng OS**: `dirs::data_dir()/zcode-usage-viewer` (`~/.local/share/zcode-usage-viewer` trên Linux, `%APPDATA%\zcode-usage-viewer` trên Windows). Giữ env override `ZUV_DATA_DIR`. Lần chạy đầu: nếu thấy `data/` cũ cạnh binary hoặc trong cwd → tự copy sang chỗ mới (một lần, ghi log).
2. ✅ **Tray tích hợp trong binary** (`tray-icon`): chạy server + tray trong cùng tiến trình — menu: *Mở dashboard* (mở browser 127.0.0.1:3111), *Thoát*. Code: `server/src/tray.rs`.
   - Backend **KSNI** (StatusNotifierItem qua D-Bus) — không cần GTK/libxdo, chạy được trên GNOME (ayatana extension), KDE, Sway. Không có watcher D-Bus → in log, ẩn tray, server vẫn chạy (`ZUV_NO_TRAY=1` để tắt hẳn).
   - Icon 64×64 RGBA nhúng sẵn (`server/assets/icon.rgba`, decode từ `tray/icon.png`) → không phụ thuộc file ngoài lúc chạy.
   - Script tray Python (`tray/llm-usage-viewer-tray.py`) còn dùng cho bản Next.js cũ; xoá sau khi cutover (P6).
3. **Tự khởi động**: ✅ Linux — systemd user unit `zcode-usage-viewer.service` (đính kèm trong .deb, `ExecStart=/usr/bin/zuv-server`); Windows — shortcut vào thư mục Startup hoặc registry Run key trỏ exe.
4. **Build 2 platform**: GitHub Actions matrix (`ubuntu-latest` → binary Linux; `windows-latest` → `.exe`), đính artifact vào mỗi GitHub Release. `rusqlite` bundled + `rust-embed` đều build gọn trên GHA; không cần cross-compile tay.
5. **Sản phẩm**:
   - Linux: `.deb` (`zcode-usage-viewer_0.1.0_amd64.deb`, build bằng `scripts/build-deb.sh`) chứa `usr/bin/zuv-server` + desktop entry + icon hicolor + systemd user unit → app hiện trong menu ứng dụng (icon desktop). Thêm AppImage sau nếu muốn double-click.
   - Windows: `zcode-usage-viewer-windows.zip` chứa 1 exe portable — không cần cài đặt.

### P6 — Cutover
- `start.sh` mới: exec binary Rust (build trước nếu chưa có), cùng biến môi trường (`ZCODE_DB_DIR`, `MACHINE_LABEL`).
- Systemd unit đổi `ExecStart`; xoá script tray cũ; `scripts/restart.ps1` thành "kill exe cũ → chạy exe mới".
- Chạy song song 1 thời gian: app cũ port 3111, app mới port 3112 với `ZUV_DATA_DIR` riêng (DB copy) — **không cho 2 bản cùng ghi 1 DB**.
- Xoá `bun`/next khỏi runtime sau khi bản Rust ổn định.

## Kiểm chứng cuối (theo CLAUDE.md)

```
login → 200 + cookie
/api/daily?source=claude-live&window=today → 200 + số liệu khớp app cũ
1 request /api/v1/messages stream → SSE event đúng định dạng
```

## Rủi ro chính

1. **SSE + combo fallback** (`stream.js` 520 dòng) — chỗ dễ sai nhất; phải test với upstream thật trước khi cắt.
2. **OAuth token refresh** — sai là mất credential upstream; test bằng credential thật, có checkpoint rollback (giữ app cũ + unit cũ chạy được).
3. **Schema `router.sqlite`** do code tạo — Rust phải tái tạo đúng từng version migration, nếu không combo/key người dùng mất.
4. Static export có thể vướng server component — kiểm tra ở P4, có fallback sẵn.
5. **Data dir đổi chỗ khi đóng gói** — migration `data/` cũ → thư mục OS chuẩn phải chạy đúng 1 lần, nếu sai người dùng mất API key/combo. Backup file cũ thay vì xoá.
6. **Tray Linux** dùng KSNI qua D-Bus — máy không có StatusNotifierWatcher (GNOME cần extension `gnome-shell-extension-appindicator`) thì ẩn tray (server vẫn chạy), không chết app.
