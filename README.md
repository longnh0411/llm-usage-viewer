# LLM Usage Viewer

Web app **chỉ-đọc** liệt kê lịch sử phiên làm việc của **ZCode** (`~/.zcode/cli/db/db.sqlite`), **Claude Code** (`~/.claude/projects/**.jsonl`) và **OpenCode** (`~/.local/share/opencode/opencode.db`) kèm thống kê token:

- **Theo phiên (session)**: input (chia *đọc mới* và *cache đọc*), output, reasoning, số request, số tool call, số agent — dashboard dạng **card**, mỗi card cha gộp các task/subagent inline trong phiên.
- **Chi tiết phiên = slide-over panel kiểu Jira**: click card/bài phiйn → panel bên phải trượt ra (~40% màn hình) thay vì sang trang riêng. Panel gồm: **Token realtime** (poll 1 giây, chart token/s 60 giây gần nhất + tốc độ request mới nhất + TTFT — chỉ nguồn live), **Context phiên** (transcript user prompt → assistant trả lời → tool call, đọc bảng `message`/`part` — chỉ nguồn live), tổng token, bảng theo model, agents (click để xem tiếp phiên con), tools (gập gọn), turns.
- **Theo tool**: mỗi loại tool gọi bao nhiêu lần, tốn bao nhiêu thời gian/output — token được **phân bổ xấp xỉ** theo turn (mỗi turn có N tool thì chia đều N phần; tổng luôn khớp đúng tổng phiên, đã kiểm chứng ±0 token).
- **Theo agent/task**: các phiên con (`sess_subagent_*` — task chạy bằng Agent tool) là 1 bảng riêng trong panel chi tiết.
- **Token theo ngày** (đầu trang dashboard): chart chồng màu fresh/cache/out/reasoning với cửa sổ **Hôm nay (theo giờ, từ 00:00 — mặc định) / 1 tuần / 1 tháng / 3 tháng / Tất cả** (Tất cả tính từ request đầu tiên trong nguồn, capped 400 ngày), timezone Việt Nam — gộp từ `started_at` từng request, cả 3 nguồn đều xem được.
- **Hạn mức Ollama / Command Code / ZCode / OpenCode free (card trong content)**: 4 card ở đầu dashboard — avatar tròn provider + các dòng thanh tiến trình `5h` / `Tuần` và % đã dùng trực tiếp, không cần hover/click. Ollama: `GET /api/balance` + `/api/usage` (cửa sổ 5h/tuần + model, tổng requests 7d). Command Code: `GET /alpha/billing/credits` (5h/tuần used/cap/reset + credit còn lại tháng/mua/tặng) + `subscriptions`/`usage/summary` cho block hạn mức tháng (used/allowance + mốc reset kỳ billing; fallback env `COMMAND_CODE_MONTHLY_CREDITS`). ZCode: endpoint monitor của ZCode Desktop. **OpenCode free**: không có API quota công khai (tính theo IP, secret server) → đếm request assistant của model free trong DB local theo **ngày UTC**, so với cap ước tính env `OPENCODE_FREE_DAILY_LIMIT` (mặc định 200/ngày/model), kèm countdown reset 00:00 UTC. Server cache 60s (OpenCode 30s), client chỉ poll khi tab đang focus. Key các provider nhập trong popup **🔑 Cấu hình API key** (cạnh tiêu đề card hạn mức), lưu ở `provider-keys.json` trong thư mục data; KHÔNG đọc key từ `.env`.
- **Luồng gọi API (cột phải dashboard)**: topology định tuyến của router — node **Router** ở giữa, node **combo** (màu hổ phách), node **provider** (màu xanh lá = Ollama, hổ phách = GLM). Tia laser chạy dọc cạnh đang có request; cạnh không hoạt động vẽ nét đứt. Node Router sáng viền vàng + badge đếm số request đang chạy. Dưới graph là *Request gần nhất* (model → combo → model đã phục vụ → status). Dữ liệu đến từ `GET /api/router-flow` (poll 1s) — router ghi log mỗi request vào buffer in-memory `server/src/router/flow.rs`.

> **Nội dung chat (Context phiên)** chỉ đọc được ở nguồn **live** của máy sở hữu DB và nguồn **OpenCode** (adapter dựng lại bảng `message`/`part` từ DB của OpenCode).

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

App giờ là **1 binary Rust duy nhất** (frontend Vite SPA nhúng sẵn bên trong):

```bash
# Cài từ .deb (đã gồm desktop entry + icon + systemd user unit)
sudo dpkg -i zcode-usage-viewer_0.1.0_amd64.deb
systemctl --user enable --now zcode-usage-viewer.service

# Hoặc chạy thẳng từ source
cargo build --release --manifest-path server/Cargo.toml
./server/target/release/zuv-server        # http://127.0.0.1:3111
```

- Server **chỉ lắng nghe 127.0.0.1** — không mở ra LAN.
- **Thư mục data**: `dirs::data_dir()/zcode-usage-viewer` (`~/.local/share/zcode-usage-viewer` trên Linux, `%APPDATA%\zcode-usage-viewer` trên Windows). Override bằng env `ZUV_DATA_DIR`. Lần chạy đầu tự copy `data/` cũ (cạnh binary hoặc trong cwd) sang chỗ mới — chỉ copy, không bao giờ xoá.
- Cần `~/.zcode/cli/db/db.sqlite` tồn tại (máy có ZCode). Nếu DB ở chỗ khác: đặt `ZCODE_DB_DIR` trong `.env`.
- Đọc DB bằng `rusqlite` (bundled SQLite) ở chế độ readonly — không cần native addon, không cần build tools.
- `PORT` override cổng (mặc định 3111).

### Build lại từ source

```bash
cd frontend && bun install && bun run build     # → frontend/dist (rust-embed nhúng lúc compile)
cp -r frontend/dist server/frontend/dist        # rust-embed đọc từ server/frontend/dist
cargo build --release --manifest-path server/Cargo.toml
./scripts/build-deb.sh                          # → zcode-usage-viewer_0.1.0_amd64.deb
```

## Tự khởi động khi bật máy (Ubuntu/Linux)

systemd **user service** `zcode-usage-viewer.service` (đính kèm trong .deb ở `/usr/lib/systemd/user/`):

```bash
systemctl --user enable --now zcode-usage-viewer.service
systemctl --user status zcode-usage-viewer.service
journalctl --user -u zcode-usage-viewer.service -f   # xem log
```

- Đã bật `loginctl enable-linger $USER` → service chạy ngay khi bật máy, **không cần đăng nhập**.
- Sau khi pull code mới: build lại binary → `systemctl --user restart zcode-usage-viewer.service`.
- macOS: thêm vào Login Items.

## Icon desktop (Ubuntu)

Shortcut ở `~/Desktop/llm-usage-viewer.desktop` (và trong menu ứng dụng tại `~/.local/share/applications/`):

- Click icon → `scripts/open-app.sh` bật service nếu chưa chạy, chờ app trả lời rồi mở trình duyệt.
- Icon lấy từ hicolor đã cài (`/usr/share/icons/hicolor/64x64/apps/zcode-usage-viewer.png`).
- Nếu Ubuntu hỏi "Untrusted application launcher": chuột phải → **Allow Launching**, hoặc chạy `gio set ~/Desktop/llm-usage-viewer.desktop metadata::trusted true`.

## Icon trên thanh trên cùng (Ubuntu/GNOME)

Tray đã gộp vào **binary Rust** (`server/src/tray.rs`) — server và icon chạy cùng tiến trình:

- **Menu**: *Mở dashboard* (mở `http://127.0.0.1:3111`) / *Thoát*.
- Backend **KSNI** (StatusNotifierItem qua D-Bus) → không cần GTK/libxdo, chạy được trên GNOME (ayatana extension), KDE, Sway. Icon 64×64 nhúng sẵn trong binary.
- Không có StatusNotifierWatcher (GNOME thiếu extension) → in log, **ẩn tray, server vẫn chạy**. Tắt hẳn: `ZUV_NO_TRAY=1`.
- Cần extension `gnome-shell-extension-appindicator` (mặc định có trên Ubuntu):
  `gnome-extensions info gnome-shell-extension-appindicator`

## Nguồn Claude Code (Phase 2)

Picker "Nguồn" có thêm **🧞 Claude Code (jsonl)** nếu máy có `~/.claude/projects` — đọc trực tiếp transcript JSONL:

- **Ép về schema ZCode** (`session`/`model_usage`/`tool_usage`) → toàn bộ SQL/UI/chi tiết phiên chạy lại không đổi.
- **Cache bền vững** trong `data/claude-cache.sqlite`. Transcript là append-only → mỗi lần chỉ đọc **phần byte mới**; trạng thái parse (`read_pos`, `carry`) lưu trong bảng `parsed_file` → restart server không phải đọc lại toàn bộ transcript.
  - Bảng phụ `file_msg`/`file_tool` giữ message theo từng file (kèm cờ `synced`); bảng chính `model_usage`/`tool_usage` dựng lại từ file **mới nhất** của mỗi session.
  - Message mới chép sang bảng chính bằng `synced = 0 → 1` → O(1), không quét lại toàn bảng.
- **Dedupe bắt buộc**: cùng một message assistant được ghi nhiều dòng (streaming) → chỉ lấy bản **cuối** theo `message.id`; session id trùng ở 2 project folder → giữ file **mtime mới nhất**.
- **Chuẩn hoá ngữ nghĩa token**: Claude `input_tokens` = chỉ token MỚI (cache_read/cache_creation riêng) — khác ZCode (input là tổng) → adapter cộng lại để công thức "fresh = input − cache đọc" giữ nguyên. Đã đối chiếu tuyệt đối với phép sum độc lập (9.823 messages).
- **Stale-while-revalidate**: file vừa đổi → trả dữ liệu cũ ngay (vài chục ms), sync ở tick sau; nhiều route gọi cùng lúc chỉ hẹn **một** lần sync.

## Nguồn OpenCode

Picker "Nguồn" có thêm **OpenCode (SQLite)** nếu máy có `~/.local/share/opencode/opencode.db`:

- OpenCode CLI, extension VS Code và app desktop trên cùng máy dùng **chung một DB** này (extension VS Code thực chất chỉ mở CLI trong terminal).
- Đọc bảng `session`/`message`/`part` của OpenCode rồi **ép về schema ZCode trong bộ nhớ** (`session`/`model_usage`/`tool_usage` + `message`/`part`) → mọi SQL/UI/chi tiết phiên, transcript và feed realtime dùng lại không đổi.
- Token lấy từ `message.data.tokens`; `input` của OpenCode là token mới (cache tách riêng) nên adapter cộng `cache.read`/`cache.write` để giữ công thức "fresh = input − cache đọc".
- Cache theo fingerprint (mtime+size của `opencode.db`, `-wal`, `-shm`) — OpenCode ghi WAL liên tục nên lần gọi sau tự rebuild khi dữ liệu đổi.
- DB ở chỗ khác: đặt `OPENCODE_DB_PATH` trong `.env`.
- Hạn mức free (`/api/opencode-quota`) là **ước tính**: OpenCode không trả quota free qua API key (IP-bucketed + secret `ZEN_LIMITS`), nên panel đếm message assistant model free trong DB theo ngày UTC. Đổi cap bằng `OPENCODE_FREE_DAILY_LIMIT` (mặc định 200).

## Router / proxy LLM

App đồng thời là **router LLM** — mọi CLI của bạn có thể trỏ `base_url` vào đây.

| Endpoint | Format client | Provider |
|---|---|---|
| `POST /api/v1/chat/completions` | OpenAI Chat Completions | ollama, glm |
| `POST /api/v1/messages` | Anthropic Messages | ollama, glm |

Model string dạng `<provider>/<model>` — ví dụ `glm/glm-5.3-flash`, `ollama/glm-5.3-flash:cloud`.

```bash
curl http://127.0.0.1:3111/api/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"glm/glm-5.3-flash","messages":[{"role":"user","content":"Say OK"}]}'
```

- **GLM** có 2 endpoint ở Z.ai: client gọi `/v1/messages` → dùng endpoint anthropic (không dịch format, giữ nguyên `thinking` + `text` blocks); client gọi `/v1/chat/completions` → dùng endpoint openai.
- **Ollama** dùng endpoint native `/api/chat` (NDJSON), engine tự dịch sang OpenAI/Anthropic.
- Engine là open-sse của 9Router đã rút gọn: 2 provider, 6 translator, `DefaultExecutor`. Không port RTK/MITM/thống kê 9Router.
- **Credential**: Ollama lấy key trong app (popup *🔑 Cấu hình API key* → `data/provider-keys.json`). GLM ưu tiên key nhập tay, không có thì fallback đọc connection `glm` từ DB 9Router (`%APPDATA%/9router/db/data.sqlite`) — token đã đăng nhập ở 9Router dùng được ngay.
- `/api/v1/*` **không** cần cookie dashboard (CLI gọi bằng key riêng). Mọi route khác của app cần đăng nhập.

### Combo (fallback)

Combo là nhóm model: client gọi bằng **tên combo** thay vì `provider/model`. Router thử lần lượt từng model — model trước lỗi (429 / 401 / 404 / timeout / 5xx) thì chuyển sang model sau. Hết danh sách thì trả 503 kèm message của lỗi cuối.

```bash
# tạo combo "rẻ" — thử ollama trước, hết hạn mức thì chuyển sang GLM
curl -X POST http://127.0.0.1:3111/api/combos \
  -H 'Content-Type: application/json' \
  -d '{"name":"re","models":["ollama/glm-5.3-flash:cloud","glm/glm-5.3-flash"]}'

# dùng combo
curl http://127.0.0.1:3111/api/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"re","messages":[{"role":"user","content":"Say OK"}]}'
```

- Tên combo chỉ gồm chữ/số/`-`/`_`/`.` (không có dấu `/` — để không lẫn với `provider/model`).
- Lưu trong SQLite riêng `data/router.sqlite` (bảng `combos`).
- API: `GET /api/combos`, `POST /api/combos`, `PATCH /api/combos/:id`, `DELETE /api/combos/:id`.
- Quản lý trong panel **Router LLM** của dashboard (mục *Combo*).
- Quy tắc quyết định fallback lấy nguyên từ 9Router (`open-sse/services/accountFallback.js`).
- Bản đồ định tuyến (combo → model → provider) hiển thị ở cột phải dashboard — xem mục *Luồng gọi API*.
- `GET /api/router-flow` trả về request đang chạy + lịch sử gần đây (buffer in-memory, mất khi restart server).

### Đăng nhập

App yêu cầu đăng nhập (port từ 9Router): JWT cookie HS256 24h + bcrypt, mật khẩu mặc định `123456`, khóa dần sau 5 lần sai (30s → 2m → 10m → 30m).

- Đặt mật khẩu riêng: ghi hash bcrypt vào `auth.json` trong thư mục data (`~/.local/share/zcode-usage-viewer/auth.json`).
- `JWT_SECRET` env để đặt secret cố định; không có thì tự sinh file `jwt-secret` trong thư mục data.

## PWA

- `frontend/public/manifest.json` — manifest PWA: cài home screen kiểu standalone, theme `#18181b`, icon maskable.
- `frontend/public/sw.js` — service worker: static assets **cache-first**; navigation **network-first** fallback cache; `/api/*` luôn đi mạng (số liệu thống kê phải tươi). Auto-update: install bỏ qua chờ → `controllerchange` → trang tự reload đúng 1 lần.
- `frontend/src/_components/PwaRegister.tsx` — đăng ký SW + lắng nghe controllerchange; lỗi đăng ký không phá app.
- Icon app: `frontend/public/icon.png` (favicon) + `tray/icon.png` (icon thanh trên cùng, đã decode thành `server/assets/icon.rgba`).

## Cấu trúc

```
server/                  # backend Rust (axum + tokio + rusqlite bundled + rust-embed)
  src/
    main.rs              # router axum, static SPA fallback, khởi động tray
    tray.rs              # tray icon + menu (KSNI/D-Bus)
    db.rs                # thư mục data chuẩn từng OS + migrate data cũ
    auth.rs              # JWT cookie + bcrypt + limiter
    queries.rs           # SQL gộp: sessions / turns / tools / agents / parts
    sources.rs           # registry nguồn (live + claude jsonl + opencode sqlite)
    claude.rs, opencode.rs, context_window.rs   # adapter nguồn ngoài
    provider_keys.rs, combos.rs                  # CRUD key + combo (data/router.sqlite)
    quota/               # hạn mức ollama / commandcode / zcode / opencode
    router/              # engine proxy (port từ 9Router)
      chat.rs            # pipeline: detect format → dịch → gọi upstream → stream/JSON
      translator/        # openai ↔ claude ↔ ollama (request + response, streaming)
      executors.rs, flow.rs, model_catalog.rs, auth.rs
  assets/icon.rgba       # icon 64×64 nhúng sẵn cho tray
  frontend/dist/         # Vite build output được rust-embed nhúng vào binary

frontend/                # Vite + React SPA (giữ nguyên component gốc)
  src/_components/       # DashboardHeader, KpiCard, SessionCard, SessionDrawer, LiveTokens,
                         # QuotaCards, RouterPanel, RoutingFlow, ComboManager, ProviderKeys…
  src/lib/               # types + format + router/model-catalog (thuần TS, client-safe)
  dist/                  # build output (copy vào server/frontend/dist khi build Rust)

packaging/linux/         # .deb: usr/bin/zuv-server + desktop entry + icon + systemd unit
scripts/
  open-app.sh            # bật service + mở trình duyệt (icon desktop)
  build-deb.sh           # build .deb từ binary release
  capture-golden.sh      # chụp golden fixture (hợp đồng test)
  compare-golden.sh      # so shape response với golden
golden/                  # fixture JSON + schema SQL (P0)
docs/rust-migration-plan.md
.env                     # cấu hình máy (gitignore) — MACHINE_LABEL, *_DB_PATH…
```

## Lưu ý & bẫy

- **Máy có proxy công ty**: `curl`/trình duyệt có thể đẩy cả localhost qua proxy → kiểm tra bằng `curl --noproxy '*' http://127.0.0.1:3111` (`scripts/open-app.sh` đã thêm `--noproxy '*'`).
- **Đổi code frontend** → build lại `frontend/` rồi copy `dist` vào `server/frontend/dist` và build lại binary Rust, nếu không sẽ vẫn thấy bản cũ trong app.
- **Đổi code Rust** → `cargo build --release --manifest-path server/Cargo.toml` rồi `sudo ./scripts/build-deb.sh` cài lại, hoặc `systemctl --user restart zcode-usage-viewer.service` nếu chạy từ source.
- Nếu có DB nhưng bảng lạ (schema thay đổi): app báo "File không phải DB ZCode hợp lệ".
- App chỉ **mở SQLite ở chế độ readonly** — không bao giờ ghi/xoá gì vào DB của ZCode.

## Thêm nguồn dữ liệu mới

`server/src/sources.rs` là chỗ cắm adapter thêm nguồn — registry nguồn (`list_sources` / `find_source` / `open_source`) đã có sẵn cho *live* (ZCode), *claude jsonl* và *opencode sqlite*. Thêm nguồn mới: viết adapter trả về cùng schema `Usage`, đăng ký vào registry → dashboard tự hiện.
