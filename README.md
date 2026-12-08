# LLM Usage Viewer

Ứng dụng **desktop chỉ-đọc** (Rust + GPUI/GPUI Kit) liệt kê lịch sử phiên làm việc của **ZCode** (`~/.zcode/cli/db/db.sqlite`), **Claude Code** (`~/.claude/projects/**.jsonl`) và **OpenCode** (`~/.local/share/opencode/opencode.db`) kèm thống kê token. UI đọc thẳng DB cục bộ, **không HTTP server, không web build**.

- **Theo phiên (session)**: input (chia *đọc mới* và *cache đọc*), output, reasoning, số request, số tool call, số agent — dashboard dạng **card**, mỗi card cha gộp các task/subagent.
- **Chi tiết phiên**: click card → panel bên phải gồm **Token realtime** (poll 1 giây, tốc độ request mới nhất, TTFT — chỉ nguồn live), **Context phiên** (transcript user → assistant → tool call), tổng token, bảng theo model, agents, tools, turns.
- **Theo tool**: số lần gọi, thời gian, output; token được phân bổ xấp xỉ theo turn (tổng luôn khớp tổng phiên).
- **Theo agent/task**: các phiên con (`sess_subagent_*`) là bảng riêng trong panel chi tiết.
- **Token theo thời gian**: chart chồng màu input/cache/output/thinking với cửa sổ **Hôm nay (theo giờ, từ 00:00) / 1 tuần / 1 tháng / 3 tháng / Tất cả** (Tất cả tính từ request đầu tiên, capped 400 ngày), timezone Việt Nam.
- **Hạn mức Ollama / Command Code / ZCode / OpenCode free**: 4 card ở đầu dashboard, thanh tiến trình + % đã dùng. Ollama/Command Code/ZCode lấy từ API provider; **OpenCode free** đếm request model free trong DB local theo ngày UTC, so với cap env `OPENCODE_FREE_DAILY_LIMIT` (mặc định 200/ngày/model). Key provider nhập trong popup **API keys**, lưu ở `provider-keys.json` trong thư mục data; KHÔNG đọc key từ `.env`.

> **Transcript (Context phiên)** chỉ đọc được ở nguồn **live** của máy sở hữu DB và nguồn **OpenCode**.

## Cách dữ liệu hiểu

| Cột | Ý nghĩa |
|---|---|
| **In mới** | `input − cache_read` — phần context thực sự được model xử lý (đắt) |
| **Cache đọc** | phần context được serve từ prompt cache (rẻ hơn rất nhiều) |
| Input thô | cả 2 cộng lại — luôn to vì mỗi request gửi lại toàn bộ history |
| Output / Reasoning | token sinh ra |
| `cache_write` | luôn 0 với provider zai — vẫn hiển thị để đủ |

App chỉ **mở SQLite ở chế độ readonly** — không bao giờ ghi/xóa gì vào DB của ZCode. WAL mode cho phép app đọc trong khi ZCode Desktop đang chạy.

## Chạy

App là **một binary Rust desktop** dùng GPUI + GPUI Kit:

```bash
# Cài từ .deb (desktop entry + icon)
sudo dpkg -i zcode-usage-viewer_0.1.0_amd64.deb

# Hoặc build & chạy thẳng từ source
cargo build --release --manifest-path server/Cargo.toml
./.output/release/zuv-server
```

Build ghi vào `.output/` (cấu hình ở `.cargo/config.toml`, giới hạn 8 job).

### Windows

```powershell
cargo build --release --manifest-path server/Cargo.toml

# Cách 1 — build installer .exe (tương đương gói .deb)
.\scripts\build-windows-installer.ps1   # -> zcode-usage-viewer_0.1.0_x64_setup.exe
# rồi chạy file setup để cài (per-user, không cần admin)

# Cách 2 — cài nhanh từ source, không đóng gói
.\scripts\install-windows.ps1
```

Installer tạo icon + shortcut Desktop/Start Menu và entry gỡ cài trong
Settings > Apps; gỡ cài **giữ nguyên data** ở `%APPDATA%\zcode-usage-viewer`.
Build installer cần Inno Setup 6: `winget install JRSoftware.InnoSetup`.

- Mở app từ menu ứng dụng **zcode-usage-viewer** (hoặc chạy binary ở trên).
- **Thư mục data**: `dirs::data_dir()/zcode-usage-viewer` (`~/.local/share/zcode-usage-viewer` trên Linux, `%APPDATA%\zcode-usage-viewer` trên Windows). Override bằng env `ZUV_DATA_DIR`.
- Cần `~/.zcode/cli/db/db.sqlite` tồn tại (máy có ZCode). Nếu DB ở chỗ khác: đặt env `ZCODE_DB_DIR`.
- Đọc DB bằng `rusqlite` (bundled SQLite) ở chế độ readonly — không cần native addon.
- Build trên Linux cần thư viện X11/Wayland (fontconfig, freetype, xkbcommon, xcb). Nếu máy chỉ có runtime `libxkbcommon-x11.so.0`/`libxcb-xkb.so.1`, `server/build.rs` tự tạo symlink dev tạm để linker chạy được mà không cần sudo.

### Build lại gói .deb

```bash
cargo build --release --manifest-path server/Cargo.toml
./scripts/build-deb.sh                          # → zcode-usage-viewer_0.1.0_amd64.deb
```

## Nguồn Claude Code (Phase 2)

Chọn nguồn **Claude Code (jsonl)** trong header — đọc trực tiếp transcript JSONL từ `~/.claude/projects`:

- **Ép về schema ZCode** (`session`/`model_usage`/`tool_usage`) → toàn bộ SQL/UI/chi tiết phiên chạy lại không đổi.
- **Cache bền vững** trong `data/claude-cache.sqlite`. Transcript là append-only → mỗi lần chỉ đọc **phần byte mới**; trạng thái parse (`read_pos`, `carry`) lưu trong bảng `parsed_file` → mở lại app không phải đọc lại toàn bộ transcript.
  - Bảng phụ `file_msg`/`file_tool` giữ message theo từng file (kèm cờ `synced`); bảng chính `model_usage`/`tool_usage` dựng lại từ file **mới nhất** của mỗi session.
  - Message mới chép sang bảng chính bằng `synced = 0 → 1` → O(1), không quét lại toàn bảng.
- **Dedupe bắt buộc**: cùng một message assistant được ghi nhiều dòng (streaming) → chỉ lấy bản **cuối** theo `message.id`; session id trùng ở 2 project folder → giữ file **mtime mới nhất**.
- **Chuẩn hoá ngữ nghĩa token**: Claude `input_tokens` = chỉ token MỚI (cache_read/cache_creation riêng) — khác ZCode (input là tổng) → adapter cộng lại để công thức "fresh = input − cache đọc" giữ nguyên. Đã đối chiếu tuyệt đối với phép sum độc lập (9.823 messages).
- **Stale-while-revalidate**: file vừa đổi → trả dữ liệu cũ ngay (vài chục ms), sync ở tick sau; nhiều thao tác gọi cùng lúc chỉ hẹn **một** lần sync.

## Nguồn OpenCode

Chọn nguồn **OpenCode (SQLite)** trong header — đọc DB tại `~/.local/share/opencode/opencode.db`:

- OpenCode CLI, extension VS Code, app desktop và **OpenCode 2** (runtime `opencode2` do Orca quản lý) trên cùng máy dùng **chung một DB** này (extension VS Code thực chất chỉ mở CLI trong terminal). Chúng chỉ là các phiên bản/runtime khác nhau của **cùng một dịch vụ OpenCode**, không phải provider riêng.
- **OpenCode 1 vs OpenCode 2 — 2 bộ bảng trong cùng file DB:** v1 ghi `session`/`message`/`part`; v2 ghi `session_v2`/`session_message`/`session_part`. Khi DB có dữ liệu v2, adapter đọc **v2** (v2 đã migrate toàn bộ phiên v1); nếu chưa có mới fallback về v1. Trước đây chỉ đọc v1 nên sau khi chuyển sang OpenCode 2 sẽ **không thấy usage mới**.
- Đọc bảng của OpenCode rồi **ép về schema ZCode trong bộ nhớ** (`session`/`model_usage`/`tool_usage` + `message`/`part`) → mọi SQL/UI/chi tiết phiên, transcript và feed realtime dùng lại không đổi.
- Token lấy từ `data.tokens` (v1) / `data.tokens` trong `session_message` (v2); `input` của OpenCode là token mới (cache tách riêng) nên adapter cộng `cache.read`/`cache.write` để giữ công thức "fresh = input − cache đọc".
- Cache theo fingerprint (mtime+size của `opencode.db`, `-wal`, `-shm`) — OpenCode ghi WAL liên tục nên lần gọi sau tự rebuild khi dữ liệu đổi.
- DB ở chỗ khác: đặt env `OPENCODE_DB_PATH`.
- Hạn mức free (card OpenCode) là **ước tính**: OpenCode không trả quota free qua API key (IP-bucketed + secret `ZEN_LIMITS`), nên panel đếm message assistant model free trong DB theo ngày UTC. Đổi cap bằng `OPENCODE_FREE_DAILY_LIMIT` (mặc định 200).

## Đồng bộ usage giữa nhiều máy

Mỗi máy tự xuất một **snapshot usage** nhỏ rồi đặt vào thư mục chung (Syncthing,
OneDrive, Google Drive…). Viewer quét thư mục đó và mở snapshot như nguồn phụ —
chart và bảng phiên tự cộng thêm, không cần server trung tâm.

```bash
# xuất snapshot (không mở cửa sổ). Không truyền DIR thì dùng ZUV_SYNC_DIR
# hoặc ~/Sync/zuv-usage. Chỉ ghi lại khi dữ liệu local đổi; thêm --force
# nếu muốn xuất lại bằng mọi giá.
zuv-server --export-usage "$HOME/Sync/zuv-usage"
```

- Snapshot gồm **chỉ** `session` / `model_usage` / `tool_usage` + `meta`
  (`machine`, `tool`, `exported_at`) — **không** transcript, prompt, code hay API key.
- Tên file: `usage-<machine>-<claude|opencode>.db`. Mỗi máy chỉ ghi file của
  chính nó nên sync không bao giờ conflict.
- Đặt env `ZUV_SYNC_DIR` trỏ tới thư mục chung: viewer tự quét file của **máy
  khác** (bỏ file của chính máy này để không đếm đôi), thêm nút nguồn
  `<machine> · Claude Code` / `<machine> · OpenCode`, và tự export mỗi 15 phút
  khi dữ liệu local đổi (fingerprint mtime).
- Máy kia chưa có app? Chỉ cần chép snapshot vào thư mục chung là đủ; nút
  **Làm mới** sẽ nạp lại danh sách nguồn.
- Context/transcript của máy khác để trống (chỉ máy sở hữu dữ liệu gốc mới có).
- Ngày/giờ tính theo epoch ms và múi giờ máy đang xem; nếu 2 máy khác TZ thì
  số liệu theo ngày sẽ lệch — đặt cùng TZ nếu cần khớp tuyệt đối.
- Chưa tự dedupe theo message id: nếu bạn copy cùng một phiên sang cả 2 máy
  thì phiên đó sẽ xuất hiện ở cả hai nguồn (chọn 1 nguồn ở header để xem riêng).

### Lịch export tự động

Windows (Task Scheduler, mỗi 15 phút):

```powershell
schtasks /Create /SC MINUTE /MO 15 /TN "zuv-export-usage" /TR "\"%LOCALAPPDATA%\Programs\zcode-usage-viewer\zuv-server.exe\" --export-usage \"%USERPROFILE%\Sync\zuv-usage\""
```

Linux (systemd user timer):

```ini
# ~/.config/systemd/user/zuv-export.service
[Service]
Type=oneshot
Environment=ZUV_SYNC_DIR=%h/Sync/zuv-usage
ExecStart=%h/.local/bin/zuv-server --export-usage
```

```ini
# ~/.config/systemd/user/zuv-export.timer
[Timer]
OnBootSec=2min
OnUnitActiveSec=15min
[Install]
WantedBy=timers.target
```

Bật: `systemctl --user enable --now zuv-export.timer`.

## Cấu trúc

```
server/                  # ứng dụng desktop Rust (GPUI + GPUI Kit + rusqlite bundled)
  src/
    main.rs              # entry point: mở cửa sổ GPUI
    app.rs               # toàn bộ UI GPUI: dashboard, sessions, chi tiết, provider keys
    db.rs                # thư mục data chuẩn từng OS + migrate data cũ
    queries.rs           # SQL gộp: sessions / turns / tools / agents / parts
    sources.rs           # registry nguồn (claude jsonl + opencode sqlite + snapshot máy khác)
    sync.rs              # export/đọc snapshot usage để đồng bộ nhiều máy
    claude.rs, opencode.rs, context_window.rs   # adapter nguồn ngoài
    provider_keys.rs     # CRUD API key provider (data/provider-keys.json)
    quota/               # hạn mức ollama / commandcode / zcode / opencode
  build.rs               # vá symlink dev libxkbcommon-x11 / libxcb-xkb khi thiếu

packaging/linux/         # .deb: usr/bin/zuv-server + desktop entry + icon
packaging/windows/       # Inno Setup .iss -> installer .exe (per-user)
scripts/
  build-deb.sh           # build .deb từ binary release
  build-windows-installer.ps1  # build installer .exe (Inno Setup)
  install-windows.ps1    # cài nhanh Windows: icon + shortcut + entry gỡ cài
  capture-golden.sh      # chụp golden fixture (hợp đồng test)
  compare-golden.sh      # so shape response với golden
golden/                  # fixture JSON + schema SQL (P0)
.cargo/config.toml       # build ra .output/ + giới hạn 8 job
.output/                 # output build (gitignore)
.env                     # cấu hình máy (gitignore) — MACHINE_LABEL, *_DB_PATH…
```

## Lưu ý & bẫy

- **Đổi code Rust** → `cargo build --release --manifest-path server/Cargo.toml` rồi chạy lại binary / build lại .deb.
- Nếu có DB nhưng bảng lạ (schema thay đổi): app báo "File không phải DB ZCode hợp lệ".
- App chỉ **mở SQLite ở chế độ readonly** — không bao giờ ghi/xoá gì vào DB của ZCode.
- Cửa sổ mở nhưng không thấy nội dung: kiểm tra log terminal; lần đầu có thể chậm do sync Claude/OpenCode.
- Kiểm tra headless (không mở cửa sổ): `./.output/release/zuv-server --selftest` — in số nguồn, session, token, context, quota.

## Thêm nguồn dữ liệu mới

`server/src/sources.rs` là chỗ cắm adapter thêm nguồn — registry nguồn (`list_sources` / `find_source` / `open_source`) đã có sẵn cho *live* (ZCode), *claude jsonl* và *opencode sqlite*. Thêm nguồn mới: viết adapter trả về cùng schema `Usage`, đăng ký vào registry → dashboard tự hiện.
