# LLM Usage Viewer

Ứng dụng **desktop chỉ-đọc** (Rust + GPUI/GPUI Kit) liệt kê lịch sử phiên làm việc của **Claude Code** (`~/.claude/projects/**.jsonl`) và **OpenCode** (`~/.local/share/opencode/opencode.db`, cả v1 và OpenCode 2) kèm thống kê token. UI đọc thẳng DB cục bộ, **không HTTP server, không web build**. Nguồn khác (SQLite) thêm được bằng adapter JSON, và usage của máy khác đọc qua snapshot đồng bộ.

> Tổng quan kiến trúc + danh mục chức năng đầy đủ: [`docs/OVERVIEW.md`](docs/OVERVIEW.md).

- **Chạy nền + tray**: bấm X chỉ đóng cửa sổ, app vẫn chạy với icon tray; menu tray có **Mở cửa sổ** / **Thoát** (tắt bằng `ZUV_NO_TRAY=1`).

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
sudo dpkg -i dist/llm-usage-view_0.1.0_amd64.deb

# Hoặc build & chạy thẳng từ source
cargo build --release --manifest-path server/Cargo.toml
./.output/release/zuv-server
```

Build ghi vào `.output/` (cấu hình ở `.cargo/config.toml`, giới hạn 8 job).

### Windows

```powershell
cargo build --release --manifest-path server/Cargo.toml

# Cách 1 — build installer .exe (tương đương gói .deb)
.\scripts\build-windows-installer.ps1   # -> dist\llm-usage-view_0.1.0_x64_setup.exe
# rồi chạy file setup để cài (per-user, không cần admin)

# Cách 2 — cài nhanh từ source, không đóng gói
.\scripts\install-windows.ps1
```

Installer tạo icon + shortcut Desktop/Start Menu và entry gỡ cài trong
Settings > Apps; gỡ cài **giữ nguyên data** ở `%APPDATA%\llm-usage-view`.
Build installer cần Inno Setup 6: `winget install JRSoftware.InnoSetup`.

- Mở app từ menu ứng dụng **llm-usage-view** (hoặc chạy binary ở trên).
- **Đóng cửa sổ (nút X) không thoát app**: app chạy nền với icon trên tray. Menu
  tray có **Mở cửa sổ** (mở lại dashboard) và **Thoát** (dừng hẳn).
  Đặt `ZUV_NO_TRAY=1` để tắt tray (khi đó đóng cửa sổ = thoát app).
- **Thư mục data**: `dirs::data_dir()/llm-usage-view` (`~/.local/share/llm-usage-view` trên Linux, `%APPDATA%\llm-usage-view` trên Windows). Override bằng env `ZUV_DATA_DIR`.
- Đọc DB bằng `rusqlite` (bundled SQLite) ở chế độ readonly — không cần native addon.
- Build trên Linux cần thư viện X11/Wayland (fontconfig, freetype, xkbcommon, xcb). Nếu máy chỉ có runtime `libxkbcommon-x11.so.0`/`libxcb-xkb.so.1`, `server/build.rs` tự tạo symlink dev tạm để linker chạy được mà không cần sudo.

### Build lại gói .deb

```bash
cargo build --release --manifest-path server/Cargo.toml
./scripts/build-deb.sh                          # → dist/llm-usage-view_0.1.0_amd64.deb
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

Mỗi máy tự xuất một **snapshot usage** nhỏ, đặt vào một thư mục chung do
Syncthing đồng bộ. Viewer quét thư mục đó, mở snapshot như nguồn phụ — chart và
bảng phiên tự cộng thêm, không cần server trung tâm.

```text
Máy Windows                              Máy Linux
  zuv-server --export-usage                zuv-server --export-usage
          │                                        │
          ▼                                        ▼
  usage-windows-claude.db          usage-linux-claude.db
  usage-windows-opencode.db        usage-linux-opencode.db
          │                                        │
          └────────►  ~/Sync/zuv-usage  ◄──────────┘
                     (Syncthing 2 chiều)
                              │
                              ▼
              Viewer quét file của máy KHÁC
              → thêm nguồn "windows · Claude", "linux · OpenCode"…
```

### Dữ liệu được sync

- Snapshot gồm **chỉ** `session` / `model_usage` / `tool_usage` + `meta`
  (`machine`, `tool`, `exported_at`).
- **Không** có transcript, nội dung message, prompt, code hay API key.
- Có **title và directory** của phiên (để bảng Phiên hiển thị được) — nếu tên
  phiên/đường dẫn dự án là thông tin nhạy cảm, chỉ chia sẻ thư mục qua Syncthing
  riêng tư, đừng dùng cloud công khai.
- Tên file: `usage-<machine>-<claude|opencode>.db`. Mỗi máy **chỉ ghi file của
  chính nó** nên không bao giờ conflict khi sync.
- Kích thước thực tế ~vài trăm KB–vài MB (Claude 7k message ≈ 3,8 MB), nhỏ hơn
  rất nhiều so với raw `~/.claude/projects` (hàng trăm MB) hay `opencode.db`.

### Chuẩn bị chung (làm trên cả 2 máy)

1. Cài app bản có tính năng sync (build từ repo này, hoặc gói `.deb`/installer).
2. Chọn một thư mục chung, ví dụ:
   - Windows: `%USERPROFILE%\Sync\zuv-usage`
   - Linux: `~/Sync/zuv-usage`
3. Đặt biến môi trường `ZUV_SYNC_DIR` trỏ tới thư mục đó. Viewer chỉ bật đồng bộ
   khi biến này tồn tại; app cũng tự export mỗi 15 phút khi đang mở.
4. (Tuỳ chọn) Đặt `MACHINE_LABEL` thành tên ngắn (`windows`, `linux`) để tên
   nguồn dễ đọc. Mặc định là hostname.
   > **Lưu ý:** `MACHINE_LABEL` nằm trong tên file và dùng để bỏ qua file của
   > chính máy mình. Nếu đổi label sau khi đã có snapshot cũ, phải **xoá các file
   > `usage-<label-cũ>-*.db`** trên cả 2 máy, nếu không chúng sẽ bị coi là của
   > "máy khác" và bị đếm hai lần.

### Cài & cấu hình Syncthing trên Windows

```powershell
winget install --id Syncthing.Syncthing -e --accept-package-agreements --accept-source-agreements
```

Sau khi cài, mở terminal mới rồi chạy (hoặc mở Syncthing từ Start Menu):

```powershell
syncthing serve --no-browser
```

- Mở GUI: <http://127.0.0.1:8384>
- Tạo/khai báo folder trỏ tới `%USERPROFILE%\Sync\zuv-usage`
  (GUI: **Add Folder** → Folder ID `zuv-usage`, Path như trên).
- Lấy **Device ID** của máy Windows (GUI: **Actions → Show ID**) để nhập sang máy Linux.
- Muốn Syncthing tự chạy khi đăng nhập: tạo shortcut trong `shell:startup`
  trỏ tới `syncthing.exe serve --no-browser --no-restart`, đặt **Run: Minimized**.
- Lần đầu chạy, cho phép Windows Firewall trên mạng riêng để 2 máy thấy nhau.

Đặt biến môi trường cho app (mở PowerShell mới sau khi chạy):

```powershell
[Environment]::SetEnvironmentVariable('ZUV_SYNC_DIR', "$env:USERPROFILE\Sync\zuv-usage", 'User')
```

Xuất snapshot lần đầu và kiểm tra:

```powershell
& "$env:LOCALAPPDATA\Programs\llm-usage-view\zuv-server.exe" --export-usage "$env:USERPROFILE\Sync\zuv-usage"
Get-ChildItem "$env:USERPROFILE\Sync\zuv-usage"
# usage-<machine>-claude.db, usage-<machine>-opencode.db
```

### Cài & cấu hình Syncthing trên Linux

```bash
# Debian/Ubuntu
sudo apt install syncthing
systemctl --user enable --now syncthing   # gói distro thường kèm user service
```

- Mở GUI: <http://127.0.0.1:8384> (nếu chạy tay: `syncthing serve --no-browser`).
- Lấy **Device ID** của máy Linux (GUI: **Actions → Show ID**).
- Nhận folder `zuv-usage` do máy Windows chia sẻ, chọn path `~/Sync/zuv-usage`
  (hoặc tự Add Folder rồi share ngược lại cho máy Windows).

Đặt `ZUV_SYNC_DIR` cho app desktop. Cách bền vững trên distro dùng systemd:

```bash
mkdir -p ~/.config/environment.d
echo 'ZUV_SYNC_DIR=%h/Sync/zuv-usage' > ~/.config/environment.d/zuv-sync.conf
# đăng xuất/đăng nhập lại để desktop session nhận biến
```

Hoặc tạm thời trong shell:

```bash
export ZUV_SYNC_DIR="$HOME/Sync/zuv-usage"
zuv-server --export-usage
ls ~/Sync/zuv-usage
```

### Ghép 2 máy (pairing)

1. Trên **Windows** → Add Remote Device → dán Device ID của Linux.
2. Trên **Linux** → nhận device vừa xuất hiện (hoặc Add Remote Device → dán
   Device ID Windows).
3. Trên **Windows**: sửa folder `zuv-usage` → tab **Sharing** → tick máy Linux.
4. Trên **Linux**: nhận folder chia sẻ, đặt path `~/Sync/zuv-usage`.
5. Chờ cả hai báo **Up to date**. Kiểm tra mỗi bên thấy đủ 4 file:

```text
usage-windows-claude.db    usage-linux-claude.db
usage-windows-opencode.db  usage-linux-opencode.db
```

### Lịch export tự động

**Windows — Task Scheduler, 15 phút/lần** (đã tạo sẵn nếu bạn dùng bản cài):

```powershell
schtasks /Create /SC MINUTE /MO 15 /TN "zuv-export-usage" /TR "\"$env:LOCALAPPDATA\Programs\llm-usage-view\zuv-server.exe\" --export-usage \"$env:USERPROFILE\Sync\zuv-usage\"" /F
schtasks /Run /TN "zuv-export-usage"   # chạy thử
```

**Linux — systemd user timer:**

```ini
# ~/.config/systemd/user/zuv-export.service
[Service]
Type=oneshot
Environment=ZUV_SYNC_DIR=%h/Sync/zuv-usage
# đổi path nếu binary nằm chỗ khác (gói .deb thường là /usr/bin/zuv-server)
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

```bash
systemctl --user daemon-reload
systemctl --user enable --now zuv-export.timer
systemctl --user list-timers zuv-export.timer
```

Nếu app đang mở và đã có `ZUV_SYNC_DIR`, app tự export mỗi 15 phút; lịch trên
chỉ cần cho lúc app đóng. Export chỉ ghi file khi dữ liệu local đổi
(fingerprint mtime); dùng `--force` nếu muốn xuất lại bằng mọi giá.

### Xem dữ liệu máy kia trong app

- Mở app trên **một trong hai máy** (máy nào cũng được).
- Header có thêm nút nguồn, ví dụ `linux · Claude Code`, `linux · OpenCode`.
- Chọn **Tổng hợp** để cộng tất cả, hoặc chọn 1 nguồn để xem riêng.
- Snapshot mới về trong lúc app đang mở: bấm **Làm mới** để nạp lại danh sách
  nguồn (không cần khởi động lại).
- Context/transcript của máy khác để trống — chỉ máy sở hữu dữ liệu gốc mới có.

### Kiểm tra & xử lý sự cố

| Hiện tượng | Kiểm tra |
|---|---|
| Không thấy nguồn máy kia | Syncthing đã **Up to date**? Đúng 4 file trong thư mục? Đã bấm **Làm mới**? `ZUV_SYNC_DIR` của app có trỏ đúng thư mục? |
| File không cập nhật | App/timer có chạy? Chạy tay `zuv-server --export-usage`; nếu vẫn không ghi, thêm `--force` |
| Bị đếm hai lần | Đã đổi `MACHINE_LABEL` mà chưa xoá snapshot cũ? Hoặc copy cùng một phiên sang 2 máy — chọn 1 nguồn ở header để xem riêng |
| Snapshot mở lỗi | File đang sync dở: chờ Syncthing xong rồi **Làm mới**; xoá file `.tmp` còn sót nếu có |
| Số theo ngày lệch | Row lưu epoch ms, bucket theo múi giờ máy đang xem; đặt 2 máy cùng TZ nếu cần khớp tuyệt đối |
| Muốn kiểm tra nhanh | `zuv-server --selftest` — liệt kê mọi nguồn (kể cả snapshot) và số token 7 ngày |

> Snapshot **chưa tự dedupe** theo message id. Phiên bình thường trên 2 máy là
> khác nhau nên không ảnh hưởng; chỉ đếm đôi khi bạn copy nguyên một phiên từ
> máy này sang máy kia.

## Cấu trúc

```
server/                  # ứng dụng desktop Rust (GPUI + GPUI Kit + rusqlite bundled)
  src/
    main.rs              # entry point: mở cửa sổ GPUI
    app.rs               # toàn bộ UI GPUI: dashboard, sessions, chi tiết, provider keys
    db.rs                # thư mục data chuẩn từng OS + migrate data cũ
    queries.rs           # SQL gộp: sessions / turns / tools / agents / parts
    canonical.rs         # DDL schema chuẩn nội bộ — hợp đồng chung của mọi adapter
    sources.rs           # registry nguồn (builtin + snapshot máy khác + adapter khai báo)
    declarative.rs       # adapter JSON (auto-detect SQLite → canonical schema)
    sync.rs              # export/đọc snapshot usage để đồng bộ nhiều máy
    claude.rs, opencode.rs, context_window.rs   # adapter nguồn ngoài
    provider_keys.rs     # CRUD API key provider (data/provider-keys.json)
    tray.rs              # icon tray + menu (Linux KSNI / Windows), chạy nền
    quota/               # hạn mức ollama / commandcode / zcode / opencode
  adapters/              # mẫu adapter khai báo (example-sqlite.json)
  build.rs               # vá symlink dev libxkbcommon-x11 / libxcb-xkb khi thiếu

docs/OVERVIEW.md         # tổng quan kiến trúc + toàn bộ chức năng (đọc trước khi sửa code)
packaging/linux/         # .deb: DEBIAN/ + usr/bin/zuv-server + desktop entry + icon
packaging/windows/       # Inno Setup .iss -> installer .exe (per-user)
scripts/
  build-deb.sh           # build .deb từ binary release -> dist/
  build-windows-installer.ps1  # build installer .exe (Inno Setup) -> dist/
  install-windows.ps1    # cài nhanh Windows: icon + shortcut + entry gỡ cài
.cargo/config.toml       # build ra .output/ + giới hạn 8 job
.output/                 # output build (gitignore)
dist/                    # .deb/.exe build ra đây (gitignore)
.env                     # cấu hình máy (gitignore) — app đọc process env, không tự nạp .env
```

## Lưu ý & bẫy

- **Đổi code Rust** → `cargo build --release --manifest-path server/Cargo.toml` rồi chạy lại binary / build lại .deb.
- Nếu có DB nhưng bảng lạ (schema thay đổi): app báo "File không phải DB ZCode hợp lệ".
- App chỉ **mở SQLite ở chế độ readonly** — không bao giờ ghi/xoá gì vào DB của ZCode.
- Cửa sổ mở nhưng không thấy nội dung: kiểm tra log terminal; lần đầu có thể chậm do sync Claude/OpenCode.
- Kiểm tra headless (không mở cửa sổ): `./.output/release/zuv-server --selftest` — in số nguồn, session, token, context, quota.

## Thêm nguồn dữ liệu mới

Có 2 cách, ưu tiên cách 1:

### 1) Adapter khai báo (không cần build lại)

Drop file JSON vào `~/.config/llm-usage-view/adapters/*.json` (Linux;
macOS `~/Library/Application Support/llm-usage-view/adapters`, Windows
`%APPDATA%\llm-usage-view\adapters`). Override bằng `ZUV_ADAPTERS_DIR`
(nhiều thư mục ngăn cách bằng `:`).

- **Auto-detect**: mỗi adapter khai báo `detect.files` / `detect.globs`; app tự
  quét, chọn file mtime mới nhất, và chỉ hiện nguồn khi file tồn tại.
- App chạy `sessions` / `usage` / `messages` / `parts` (tuỳ chọn), map cột trả
  về **canonical schema** (`server/src/canonical.rs`), cache in-memory theo
  fingerprint DB + descriptor.
- `map` = canonical field → tên cột nguồn; cột số thiếu mặc định `0`, text
  thiếu `NULL`. Transcript (`messages`/`parts`) cần cột `data` chứa JSON string
  (dùng `json_object(...)` của SQLite).
- Mẫu đầy đủ: `server/adapters/example-sqlite.json`.

```bash
mkdir -p ~/.config/llm-usage-view/adapters
cp server/adapters/example-sqlite.json ~/.config/llm-usage-view/adapters/codex.json
# sửa id/label/detect/sql theo DB của agent mới, mở lại app
```

Giới hạn Phase A: mới hỗ trợ nguồn **SQLite**. Dedupe streaming, subagent,
turn_id hay JSONL phức tạp vẫn nên viết adapter Rust (cách 2).

### 2) Adapter Rust (builtin)

`server/src/sources.rs` là registry: adapter builtin trả `SourceInfo` + dựng
canonical schema trong bộ nhớ (`claude.rs`, `opencode.rs`). Adapter khai báo
được nạp tự động qua `server/src/declarative.rs`.
