# Tổng quan kỹ thuật — llm-usage-view

> Tài liệu này gom toàn bộ hiểu biết về repo vào chính repo (trước đây nằm trong
> knowledge base multi-repo). Từ 2026-12-10 repo **hoạt động độc lập**: không
> còn phụ thuộc `../.knowledge-base/`, không có `/kb-*`, không cần đọc KB bên ngoài.
>
> Cập nhật lần cuối: 2026-12-11 (đổi tên app `llm-usage-view`, avatar header, bỏ ghi chú phiên rỗng).

## 1. Sản phẩm là gì

Ứng dụng **desktop chỉ-đọc** (Rust + GPUI + GPUI Kit) hiển thị lịch sử phiên và
thống kê token của các coding agent chạy trên máy:

- **Claude Code** — đọc transcript JSONL `~/.claude/projects/**.jsonl`.
- **OpenCode** (CLI / VS Code / desktop / OpenCode 2) — đọc SQLite
  `~/.local/share/opencode/opencode.db` (hoặc `OPENCODE_DB_PATH`).
- **Adapter khai báo** — thêm nguồn SQLite mới bằng file JSON, không cần build.
- **Snapshot máy khác** — đọc file `usage-<machine>-<tool>.db` trong thư mục
  sync chung (Syncthing/OneDrive).

Kèm 4 card **hạn mức** (Ollama, Command Code, ZCode, OpenCode free), popup quản
lý API key, và **icon tray** để app chạy nền.

Không còn: HTTP server, web/Next.js/Bun build, auth/JWT, trang router chat.
UI đọc thẳng DB cục bộ, mọi SQLite mở **readonly**.

## 2. Kiến trúc

```
┌──────────────────────────── app.rs (UI GPUI, 1 cửa sổ) ───────────────────────────┐
│ Dashboard: quota cards · KPI · chart token theo thời gian                          │
│ Sessions : search · filter nguồn · phân trang · chi tiết phiên (panel phải)        │
│ Modal    : API keys (3 provider)                                                    │
└───────────────▲───────────────────────────────────────────────┬────────────────────┘
                │ queries.rs (SQL gộp, shape JSON)               │ loaders (spawn)
                │                                               │
     ┌──────────┴───────────────────────────────────────────────▼──────────┐
     │ sources.rs — registry nguồn + connection cache (Arc<Mutex<Conn>>)   │
     └──┬───────────────┬──────────────────┬───────────────────┬───────────┘
        │               │                  │                   │
  claude.rs        opencode.rs        declarative.rs       sync.rs
  JSONL→SQLite     v1/v2→canonical    JSON adapter→canonical  snapshot máy khác
  (cache bền)      (fingerprint)      (SQL + map cột)        (đọc usage-*.db)
        │               │                  │
        └───────────────┴──────────────────┴──► canonical.rs (DDL schema chuẩn)

Ngoài UI: quota/* (4 provider HTTP + ước tính free) · provider_keys.rs
          context_window.rs (limit theo model) · db.rs (data dir) · tray.rs
```

Mọi adapter **ép về canonical schema** (`canonical.rs`: `session`, `model_usage`,
`tool_usage`, `message`, `part`) rồi `queries.rs`/UI đọc chung — thêm nguồn mới
không phải sửa SQL/UI.

## 3. Chức năng hiện có (theo UI)

### 3.1 Header / điều hướng
- Avatar app + nav **Thống kê** / **Phiên**.
- Bộ chọn nguồn: **Tổng hợp** (mặc định, cộng mọi nguồn) hoặc từng nguồn riêng.
- Nút **Làm mới** (quét lại nguồn + reload), **API keys**.
- Title bar: native trên Windows; client-side (tự vẽ nút min/max/close) trên Linux.

### 3.2 Dashboard
- **4 card hạn mức**: Ollama, Command Code, ZCode, OpenCode free — tiến trình %,
  số credit/request, thời điểm reset; tự reload mỗi **60 giây**.
- **KPI**: Input (mới), Input Cache, Output, Thinking — theo khoảng thời gian chọn.
- **Bộ lọc thời gian**: Hôm nay (theo giờ, từ 00:00) / 7 ngày / 30 ngày / 90 ngày
  / Tất cả (từ request đầu, cap 400 ngày). Timezone Việt Nam.
- **Chart "Token theo thời gian"**: cột chồng input (mới + cache) / output /
  thinking; khi xem Tổng hợp thì tách màu theo nguồn; tooltip số token từng nguồn.
- Phiên rỗng (0 request + 0 tool + 0 agent) bị ẩn khỏi danh sách, không hiện ghi chú.

### 3.3 Trang Phiên
- Ô **tìm kiếm** theo tiêu đề/thư mục (debounce qua InputEvent::Change).
- Danh sách **card phiên**, mỗi card: tiêu đề, thư mục, model(s), request, số
  agent, input/cache/tool, thời gian. Subagent được **gộp vào card cha**; phiên
  hoàn toàn rỗng bị ẩn.
- **Phân trang** (‹ / ›, hiển thị `trang/tổng`), tổng số phiên khớp bộ lọc.
- Bấm card → mở **panel chi tiết** bên phải (trang Phiên dạng 2 cột).

### 3.4 Panel chi tiết phiên
- Header: tiêu đề + thư mục + nút Đóng.
- **Token realtime (chỉ nguồn có cột live: OpenCode)**: poll **1 giây**, trạng
  thái đang chạy, token/s request mới nhất, TTFT, ai đang trả lời; nguồn khác
  hiện lý do "không ghi được real-time".
- **Context window**: thanh % `input_tokens request hoàn tất mới nhất / limit
  model` — limit đọc từ catalog ZCode (`zcode-builtin.json`), fallback 200k,
  env `CONTEXT_WINDOW_TOKENS` override.
- **Stat boxes**: Request, Input, Ranh giới input/cache, Cache, Tool.
- **Transcript (chỉ OpenCode/live có bảng message/part)**: user → assistant
  (text/reasoning gập/tool call), lazy load tối đa N message mới nhất + "tải thêm".
- Bảng **Model** (token theo model, lần dùng gần nhất), **Tool** (số lần, thời
  gian, output; token phân bổ xấp xỉ từ turn), **Agent** (subagent/task), **Turn**.

### 3.5 API keys
- Popup nhập/xoá key 3 provider: `ollama`, `zcode`, `commandcode`.
- Lưu `provider-keys.json` trong data dir (chmod 600), không bao giờ trả lại giá
  trị key; trạng thái chỉ "đã cấu hình / chưa".

### 3.6 Tray & chạy nền
- Icon tray (Linux: KSNI/StatusNotifierItem qua D-Bus; Windows: khay hệ thống).
- Menu: **Mở cửa sổ** (activate cửa sổ còn sống, hoặc mở lại cửa sổ mới nếu đã
  đóng) / **Thoát** (quit hẳn). Click icon = Mở cửa sổ.
- **Đóng cửa sổ (X) không thoát app** (`QuitMode::Explicit`): tiến trình + tray
  vẫn chạy. Vô hiệu tray bằng `ZUV_NO_TRAY=1` → đóng cửa sổ = thoát.
- Thiếu StatusNotifierWatcher: in log, ẩn tray, app vẫn chạy.

### 3.7 CLI
| Lệnh | Việc |
| --- | --- |
| `zuv-server` | Mở app desktop. |
| `zuv-server --selftest` | In nguồn, số phiên, token, chi tiết mẫu, context, live feed, quota — không mở cửa sổ. |
| `zuv-server --export-usage [DIR] [--force]` | Xuất snapshot usage ra `DIR` (mặc định `ZUV_SYNC_DIR` / `~/Sync/zuv-usage`); bỏ qua nếu fingerprint chưa đổi, `--force` để xuất lại. |

## 4. Nguồn dữ liệu & adapter

### 4.1 Claude Code (`claude.rs`)
- Đọc `~/.claude/projects/**.jsonl` (override `CLAUDE_PROJECTS_DIR`).
- Cache bền vững `data/claude-cache.sqlite`: transcript append-only → chỉ đọc
  phần byte mới; trạng thái `read_pos`/`carry` trong bảng `parsed_file`.
- Dedupe message assistant streaming (lấy bản cuối theo `message.id`); session
  trùng ở nhiều project folder → giữ file mtime mới nhất.
- Chuẩn hoá token: Claude input = token mới (cache tách riêng) → adapter cộng
  cache vào `input_tokens` để giữ công thức `fresh = input − cache_read`.
- Stale-while-revalidate: trả dữ liệu cũ ngay, sync nền ở tick sau.

### 4.2 OpenCode (`opencode.rs`)
- DB `~/.local/share/opencode/opencode.db` (override `OPENCODE_DB_PATH`).
- OpenCode 1 ghi `session`/`message`/`part`; OpenCode 2 ghi
  `session_v2`/`session_message`/`session_part`. Có dữ liệu v2 → đọc v2, không
  thì fallback v1.
- Cache theo fingerprint (mtime+size của file DB + `-wal`, **bỏ `-shm`** vì đổi
  liên tục), rebuild in-memory khi dữ liệu đổi.
- Tool v2 lấy output từ `state.content[]`; v1 từ `state.output`.
- Là nguồn duy nhất hiện có `message`/`part` → transcript + live feed hoạt động.

### 4.3 Adapter khai báo (`declarative.rs`)
- Drop JSON vào `<data dir>/adapters/*.json` (Linux
  `~/.config/llm-usage-view/adapters`, override `ZUV_ADAPTERS_DIR`, nhiều
  thư mục cách nhau `:`).
- Descriptor: `id`, `label`, `detect.files/globs`, và `sessions`/`usage`/
  `messages`/`parts` (mỗi cái gồm `sql` + `map` canonical→cột nguồn).
- Auto-detect chọn file mtime mới nhất; chỉ hiện nguồn khi file tồn tại; chạy SQL
  và map về canonical (số thiếu = 0, text thiếu = NULL); cache theo fingerprint
  DB + descriptor.
- Mẫu: `server/adapters/example-sqlite.json`. Giới hạn Phase A: chỉ SQLite.

### 4.4 Đồng bộ nhiều máy (`sync.rs`)
- Mỗi máy export snapshot nhỏ `usage-<machine>-<tool>.db` (bảng `session`,
  `model_usage`, `tool_usage` + bảng `meta`: machine/tool/label/source_id/format/
  exported_at).
- Fingerprint trong `.sync-state.json` (data dir): chỉ ghi file khi mtime nguồn
  đổi; `--force` bỏ qua.
- Tự export mỗi **15 phút** khi có `ZUV_SYNC_DIR`; export thủ công qua CLI.
- Viewer quét thư mục sync, bỏ snapshot của chính máy (theo `MACHINE_LABEL`), mở
  snapshot máy khác như **nguồn phụ** `snap:<machine>:<tool>`; dedupe giữ bản
  mtime mới nhất.
- Snapshot `tool=live` (di sản) bị bỏ qua.

### 4.5 Canonical schema (`canonical.rs`)
- Bảng: `session`, `model_usage`, `tool_usage`, `message`, `part` (index theo
  session). Tên cột theo DB ZCode gốc nhưng là hợp đồng trung lập.
- Quy ước: `input_tokens` = TỔNG context (gồm cache) →
  `fresh = input_tokens − cache_read_input_tokens`.

## 5. Tầng truy vấn (`queries.rs`)

| Hàm | Việc |
| --- | --- |
| `list_sessions` | 1 query lấy cả tầng main + subagent; gộp subagent vào card cha; lọc phiên rỗng (đếm `hidden_empty`); model theo lần dùng gần nhất; phân trang + tổng. |
| `usage_timeline` | Gộp `model_usage` thành bucket giờ (từ 00:00 hôm nay) hoặc ngày (n ngày; `count<0` = toàn bộ), cắt theo timezone (mặc định VN, hỗ trợ IANA qua chrono-tz). |
| `get_session_detail` | Session + model + turn + tool + agent; phân bổ token từ turn xuống tool, hiệu chỉnh sai số làm tròn dồn vào tool lớn nhất để tổng luôn khớp; agent rỗng bị ẩn. |
| `get_live_feed` | Totals + bucket token/s 60 giây + request mới nhất; "đang chạy" nếu có request `started_at` mới hơn `completed_at` cuối; nguồn không có cột ms → trả "không khả dụng" kèm lý do. |
| `get_session_context` | Transcript: user → assistant (text/reasoning/tool), lazy N message mới nhất, bỏ part JSON hỏng, cờ "còn bản cũ hơn". |
| `get_session_context_window` | `input_tokens` request hoàn tất mới nhất / limit model. |

Quy ước chung: `n()` NULL→0 như bản TS; SQL/shape JSON giữ tương thích với bản web cũ.

## 6. Bản đồ module

| File | Dòng | Vai trò |
| --- | ---: | --- |
| `main.rs` | ~120 | Entry point, parse `--selftest` / `--export-usage`, attach console Windows. |
| `app.rs` | ~2980 | Toàn bộ UI GPUI: palette obsidian/violet, header/nav, dashboard, sessions, detail, keys modal, loaders + tick (quota 60s, sync 15m, live 1s), tray wiring. |
| `queries.rs` | ~1210 | SQL gộp + hình dạng JSON cho list/timeline/detail/live/context/context-window. |
| `claude.rs` | ~940 | Adapter Claude: parse JSONL incremental, cache SQLite bền vững. |
| `opencode.rs` | ~820 | Adapter OpenCode v1/v2, fingerprint, ép canonical in-memory. |
| `declarative.rs` | ~560 | Adapter JSON khai báo (detect + SQL + map). |
| `sync.rs` | ~400 | Export snapshot, đọc snapshot máy khác, state fingerprint. |
| `types.rs` | ~340 | Struct/serialize của session, detail, live feed, context, context window. |
| `quota/*` | ~1240 | 4 provider: ollama, commandcode, zcode, opencode_free (cache 60s/30s + single-flight). |
| `sources.rs` | ~120 | Registry nguồn + connection cache. |
| `canonical.rs` | ~30 | DDL canonical schema. |
| `context_window.rs` | ~105 | Limit context theo model từ catalog ZCode + env override. |
| `provider_keys.rs` | ~86 | CRUD key trong `provider-keys.json` (chmod 600). |
| `db.rs` | ~90 | Data dir chuẩn OS + migrate data cũ từ `./data` và `zcode-usage-viewer`. |
| `tray.rs` | ~77 | Tray icon + menu (ksni/Windows), gửi lệnh Show/Quit về UI. |

Tổng ~9.100 dòng Rust trong `server/src` (+ unit test 16 cái).

## 7. Dữ liệu & cấu hình

### Thư mục data
`dirs::data_dir()/llm-usage-view` (Linux `~/.local/share/llm-usage-view`,
Windows `%APPDATA%\llm-usage-view`), override `ZUV_DATA_DIR`.
Lần chạy đầu tự copy data cũ từ `./data` và `~/.local/share/zcode-usage-viewer`
(tên app cũ, không bao giờ xoá nguồn).

| File | Nội dung |
| --- | --- |
| `provider-keys.json` | API key provider (chmod 600). |
| `claude-cache.sqlite` | Cache parse transcript Claude. |
| `.sync-state.json` | Fingerprint mtime nguồn đã export. |

### Biến môi trường
| Biến | Tác dụng |
| --- | --- |
| `ZUV_DATA_DIR` | Đổi thư mục data. |
| `ZUV_SYNC_DIR` | Bật đồng bộ: export định kỳ + đọc snapshot máy khác. |
| `ZUV_ADAPTERS_DIR` | Thư mục adapter khai báo (nhiều path cách `:`). |
| `ZUV_NO_TRAY=1` | Tắt tray (đóng cửa sổ = thoát). |
| `MACHINE_LABEL` | Nhãn máy trong dashboard/snapshot (mặc định hostname). |
| `CLAUDE_PROJECTS_DIR` | Đổi gốc transcript Claude. |
| `OPENCODE_DB_PATH` | Đổi DB OpenCode. |
| `OPENCODE_FREE_DAILY_LIMIT` | Cap request/ngày cho card OpenCode free (mặc định 200). |
| `OPENCODE_MODELS_PATH` | File catalog model OpenCode free. |
| `ZCODE_MODEL_CONFIG` | Catalog model ZCode (limit context). |
| `CONTEXT_WINDOW_TOKENS` | Override limit context cho mọi model. |
| `OLLAMA_HOST`, `COMMAND_CODE_HOST`, `COMMAND_CODE_MONTHLY_CREDITS`, `ZCODE_QUOTA_HOST`, `ZCODE_QUOTA_PATH` | Endpoint/limit quota. |

> App đọc **process env** (không tự nạp `.env`). Khi chạy từ desktop entry,
> export biến trong `~/.profile`/`~/.config/environment.d` hoặc sửa unit nếu tự
> tạo.

### Quota: nguồn & cơ chế
- **Ollama**: `/api/balance` + `/api/usage?range=7d&group_by=model`; Bearer, fallback
  key thô khi 401; giới hạn 10 req/phút → cache 60s + single-flight, 429 lùi theo
  `Retry-After`.
- **Command Code**: `/alpha/billing/credits`, `/subscriptions`, `/alpha/usage/summary`;
  timeout 30s, cache 60s.
- **ZCode**: gọi y như ZCode Desktop, header `authorization: <raw key>` (không
  Bearer), cache 60s.
- **OpenCode free**: không có API → **ước tính** đếm message assistant model free
  trong DB theo ngày UTC / cap cấu hình; cache 30s.

## 8. Build / chạy / đóng gói

```bash
# build (ra .output/, 8 job)
cargo build --release --manifest-path server/Cargo.toml

# chạy
pkill -x zuv-server 2>/dev/null || true
./.output/release/zuv-server

# kiểm tra nhanh
./.output/release/zuv-server --selftest
timeout 5 ./.output/release/zuv-server; echo "exit=$?"   # 124 = cửa sổ mở OK

# đóng gói — artifact ra dist/ (gitignore)
./scripts/build-deb.sh                 # dist/llm-usage-view_<ver>_amd64.deb (không cần sudo)
.\scripts\build-windows-installer.ps1  # dist/llm-usage-view_<ver>_x64_setup.exe (Inno Setup 6)
```

- **Linux .deb**: `usr/bin/zuv-server` + desktop entry + icon hicolor; postinst
  cập nhật cache menu/icon và dọn systemd unit cũ (bản HTTP server).
- **Windows**: installer per-user, `windows_subsystem = "windows"`, attach
  console cha khi chạy từ terminal; cần toolchain GNU + MinGW và
  `CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` để GPUI compile shader runtime.
- `server/build.rs` tự tạo symlink dev `libxkbcommon-x11.so` / `libxcb-xkb.so`
  khi máy chỉ có `.so.N` (Ubuntu tối giản), build không cần sudo.
- `server/Cargo.toml` thêm `tray-icon` (Linux feature `ksni`, Windows default).

## 9. Test & hợp đồng dữ liệu

- **16 unit test** trong `app.rs` (format quota meters, parse reset time…), `queries.rs`
  (bucket, allocation, context…) và `declarative.rs`/`sync.rs`/`types.rs`.
- Fixture `golden/` của bản web cũ (shape JSON, SSE, schema dump) đã **xoá 2026-12-10** —
  không còn dùng; shape dữ liệu hiện được khoá bằng struct trong `server/src/types.rs`.
- Kiểm tra thực tế nhanh nhất: `--selftest` (in nguồn/phiên/token/quota) và chạy
  app thật xem cửa sổ.

## 10. Hành vi & giới hạn cần nhớ

- **Readonly tuyệt đối** với DB của agent khác; WAL cho phép đọc khi agent đang chạy.
- Không còn ZCode live DB source: đã bỏ `db_dir`/`live_db_path`/`SourceKind::Live`
  (2026-12-10). ZCode chỉ còn là **card quota** + catalog model cho context limit.
- Transcript/live feed chỉ có ở nguồn có bảng `message`/`part` (hiện: OpenCode).
- Adapter khai báo chỉ hỗ trợ SQLite (Phase A).
- Đóng cửa sổ ≠ thoát app khi tray bật — muốn thoát dùng menu tray **Thoát**.
- Nếu schema nguồn thay đổi lạ, app báo lỗi thay vì crash; lỗi hiện trong panel.

## 11. Lịch sử ngắn

1. **Web (Next.js/Bun)** — dashboard + session slide-over, PWA, tray AppIndicator,
   systemd, API quota, router chat/SSE, snapshot qua git.
2. **Chuyển sang Rust desktop** — port SQL/shape sang `server/`, GPUI + GPUI Kit,
   bỏ web build/HTTP server/auth.
3. **Đa nguồn** — Claude adapter incremental, OpenCode v1/v2, canonical schema,
   adapter khai báo (Phase A).
4. **Đồng bộ đa máy** — export snapshot + Syncthing/OneDrive.
5. **2026-12-10** — dọn dead code di sản ZCode live, khôi phục **tray + chạy nền**
   (đóng X không thoát), tách repo khỏi KB multi-repo, gom tài liệu này vào repo.

## 12. Gợi ý phát triển tiếp

- Thêm test shape thật cho `queries.rs` (dựng DB canonical in-memory) thay cho fixture cũ đã xoá.
- Thêm cột "provider" cho chart khi xem tổng hợp nhiều nguồn snapshot.
- Adapter khai báo hỗ trợ JSONL (hiện chỉ SQLite).
- Cửa sổ settings để cấu hình `ZUV_SYNC_DIR`/`MACHINE_LABEL` trong app thay vì env.
- Tray: thêm item "Xuất usage ngay" gọi `sync::export_usage(force=true)`.
