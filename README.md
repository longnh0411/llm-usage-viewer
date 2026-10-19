# LLM Usage Viewer

Web app **chỉ-đọc** liệt kê toàn bộ lịch sử phiên làm việc của ZCode (`~/.zcode/cli/db/db.sqlite`) kèm thống kê token:

- **Theo phiên (session)**: input (chia *đọc mới* và *cache đọc*), output, reasoning, số request, số tool call, số agent — dashboard dạng **card**, mỗi card cha gộp các task/subagent inline trong phiên.
- **Theo tool**: mỗi loại tool gọi bao nhiêu lần, tốn bao nhiêu thời gian/output — token được **phân bổ xấp xỉ** theo turn (mỗi turn có N tool thì chia đều N phần; tổng luôn khớp đúng tổng phiên, đã kiểm chứng ±0 token).
- **Theo agent/task**: các phiên con (`sess_subagent_*` — task chạy bằng Agent tool) là 1 bảng riêng trong trang chi tiết phiên.
- **Token theo ngày** (đầu trang dashboard): chart chồng màu fresh/cache/out/reasoning với cửa sổ **24 giờ (theo giờ) / 1 tuần / 1 tháng / 3 tháng / Tất cả** (tính từ request đầu tiên trong nguồn, capped 400 ngày), timezone Việt Nam — gộp từ `started_at` từng request, cả 3 nguồn đều xem được.

> **Snapshot rút gọn**: chỉ chụp 4 bảng thống kê (`session`, `model_usage`, `turn_usage`, `tool_usage`) — bỏ `message`/`part` (nội dung chat, ~107MB) nên snapshot giảm từ ~181MB xuống vài MB, Syncthing đồng bộ gần tức thì. Không có chức năng đọc lại nội dung chat — muốn xem chi tiết một phiên thì mở trong app ZCode.

## Cách dữ liệu hiểu

| Cột | Ý nghĩa |
|---|---|
| **In mới** | `input − cache_read` — phần context thực sự được model xử lý (đắt) |
| **Cache đọc** | phần context được serve từ prompt cache (rẻ hơn rất nhiều) |
| Input thô | cả 2 cộng lại — luôn to vì mỗi request gửi lại toàn bộ history |
| Output / Reasoning | token sinh ra |
| `cache_write` | luôn 0 với provider zai — vẫn hiển thị để đủ |

App chỉ **mở SQLite ở chế độ readonly** — không bao giờ ghi/xóa gì vào DB của ZCode. WAL mode cho phép app đọc trong khi ZCode Desktop đang chạy.

## Chạy ở máy dev

```bash
npm install
npm run dev        # http://localhost:3110
```

Yêu cầu folder `~/.zcode/cli/db/db.sqlite` tồn tại (máy có ZCode). Nếu DB ở chỗ khác: `ZCODE_DB_DIR=/đường/dẫn npm run dev`.

## Chạy KHÔNG Docker (máy không có Docker)

App chỉ cần **Node 22+** — clone + chạy thẳng, không cần Docker Desktop:

```bash
git clone https://github.com/longnh0411/llm-usage-viewer.git
cd llm-usage-viewer
npm install
npm run dev          # http://localhost:3110 (chế độ dev)
# hoặc bản production nhẹ hơn:
npm run build && npm start
```

- Copy `.env.example` thành `.env` và đặt `MACHINE_LABEL=home` + đường dẫn theo OS:
  - Linux/macOS: `BRIDGE_DIR=$HOME/zcode-usage-sync`, `ZCODE_DB_DIR=$HOME/.zcode/cli/db`
  - Windows: `BRIDGE_DIR=C:\Users\<tên>\zcode-usage-sync`, `ZCODE_DB_DIR=C:\Users\<tên>\.zcode\cli\db`
- `better-sqlite3` tự tải binary prebuilt khi `npm install` (Windows/Linux/mac đều có; nếu lỗi mới cần build tools).
- **Tự khởi động khi bật máy** (thay cho Docker Desktop): Windows — tạo `.bat` chạy `npm run start` đặt vào thư mục Startup (`shell:startup`); Linux — systemd user service hoặc thêm vào autostart; macOS — Login Items.
- Snapshot/Syncthing **không phụ thuộc Docker**: chỉ cần share folder bridge (`zcode-usage-sync`) như thường.

## Đóng gói Docker + tự khởi động cùng Docker Desktop

```bash
./deploy.sh            # build image + docker compose up -d → http://localhost:3111
./deploy.sh --export   # + xuất image tar vào ~/zcode-usage-sync/images/ (đồng bộ máy kia)
```

- `restart: unless-stopped` → container tự bật **mỗi lần Docker Desktop khởi động**
  (nhớ bật *Settings → General → Start Docker Desktop when you log in*).
- Volumes:

```yaml
volumes:
  - ${ZCODE_DB_DIR:-$HOME/.zcode/cli/db}:/data/zcode-db:ro   # DB ZCode (readonly)
  - ${BRIDGE_DIR:-$HOME/zcode-usage-sync}:/data/bridge        # folder bridge r/w
```

Đường dẫn khác máy → copy `.env.example` thành `.env` và đặt `ZCODE_DB_DIR` / `BRIDGE_DIR` / `MACHINE_LABEL`.

## Đồng bộ 2 máy (nhà + công) qua Syncthing

Folder bridge là nơi app xuất **snapshot sqlite 1 file rút gọn** (`<MACHINE_LABEL>.snapshot.sqlite`, chỉ 4 bảng thống kê, journal DELETE — không cần cặp `-wal/-shm`) → an toàn để sync mọi thời điểm, và nhỏ nên chụp mọi 10 phút chi phí gần bằng 0.

### Kênh "cloud snapshot" qua git (máy kia offline)

Syncthing cần cả 2 máy online cùng lúc — nếu không, đưa snapshot vào repo (private) là kênh chuyển dữ liệu qua cloud:

- App **tự quét thêm folder `bridge-snapshots/` trong repo** (bên cạnh bridge) — clone/pull máy khác là có nguồn, badge nhãn đúng, không cần cấu hình gì.
- Cập nhật snapshot trong repo (chạy ở máy có DB, khi muốn chia sẻ): copy `~/zcode-usage-sync/<label>.snapshot.sqlite` vào `bridge-snapshots/` rồi commit — file ~10MB; **đừng tự động commit mỗi 10'** (repo phình nhanh), chỉ commit khi cần chuyển data.
- Trùng nhãn (file bridge + file repo) tự dedupe — giữ bản mtime mới hơn.

1. Máy home: `.env` đặt `MACHINE_LABEL=home`; máy công: `MACHINE_LABEL=work`.
2. Cài [Syncthing](https://docs.syncthing.net/) trên 2 máy, **share folder `~/zcode-usage-sync`** 2 chiều (muốn tự chạy nền Linux: `syncthing` + process autostart).
3. App mỗi máy quét mọi `*.snapshot.sqlite` trong bridge → dashboard có picker "Nguồn" để xem **phiên của cả 2 máy**, badge nhãn (home/work/DB sống).
4. Image cần gói sang máy nếu không build được ở đó: `deploy.sh --export` → Syncthing sẽ chuyển file → bên kia `docker load`.

Máy này không có ZCode? App vẫn chạy xem được snapshot của máy kia.

## Snapshot định kỳ

Tạo snapshot ngay khi app boot + lặp **10 phút** (env `SNAPSHOT_INTERVAL_MS` để đổi, `SNAPSHOT_FORCE=1` bỏ qua throttle). Ghi qua file `.tmp` rồi rename nguyên tử — Syncthing không bao giờ thấy file dở dang.

## Nguồn Claude Code (Phase 2)

Picker "Nguồn" có thêm **🧞 Claude Code (jsonl)** nếu máy có `~/.claude/projects` — đọc trực tiếp transcript JSONL:

- **Ép về schema ZCode trong bộ nhớ** (`session`/`model_usage`/`tool_usage`) → toàn bộ SQL/UI/chi tiết phiên chạy lại không đổi.
- **Dedupe bắt buộc**: cùng một message assistant được ghi nhiều dòng (streaming) → chỉ lấy bản **cuối** theo `message.id`; session id trùng ở 2 project folder → giữ file **mtime mới nhất**.
- **Chuẩn hoá ngữ nghĩa token**: Claude `input_tokens` = chỉ token MỚI (cache_read/cache_creation riêng) — khác ZCode (input là tổng) → adapter cộng lại để công thức "fresh = input − cache đọc" giữ nguyên. Đã đối chiếu tuyệt đối với phép sum độc lập (9.823 messages).
- Cache theo fingerprint (mtime+size mọi file) — khi có phiên claude mới ghi, lần gọi API sau tự rebuild (~1-5s cho ~114MB).
- Chưa đồng bộ claude qua bridge (chỉ đọc nguồn máy hiện tại); nếu cần sẽ thêm `<label>.claude.sqlite` sau.

## PWA

- `app/manifest.ts` — manifest Next native (`/manifest.webmanifest`): cài home screen kiểu standalone, theme `#18181b`, icon maskable.
- `public/sw.js` — service worker: static `.next/static` + `/icons` **cache-first**; navigation **network-first** fallback cache; `/api/*` luôn đi mạng (số liệu thống kê phải tươi). Auto-update: install bỏ qua chờ → `controllerchange` → trang tự reload đúng 1 lần.
- `components/PwaRegister.tsx` — đăng ký SW + lắng nghe controllerchange; lỗi đăng ký không phá app.
- Icons tự sinh bằng `node scripts/gen-icons.mjs` (PNG encoder thuần node, không cần sharp/canvas) — đổi logo thì sửa hàm `drawIcon` rồi chạy lại; `app/icon.png` là favicon (Next tự serve).

## Cấu trúc

```
app/                    # Next.js App Router (page + api routes)
                      # dashboard = card view, subagent inline trong card cha
components/             # UsageCards…
lib/
  db.ts                 # đường dẫn + openReadonly
  sources.ts            # registry nguồn (live + snapshot), cache connection
  queries.ts            # SQL gộp: sessions / turns / tools phân bổ / agents / parts
  snapshot.ts           # rút gọn DB (4 bảng thống kê) → bridge, file-lock + journal DELETE
  types.ts, format.ts
instrumentation.ts      # snapshot boot + interval 10'
Dockerfile, docker-compose.yml, .env.example, deploy.sh
```

## Lưu ý & bẫy

- **Dev qua `127.0.0.1`**: `allowedDevOrigins` đã có trong `next.config.mjs` — thiếu là hydration chết lặng (HMR bị chặn).
- **Không chạy `next build` khi dev server đang mở trên cùng host** (vỡ `.next`); build trong Docker thì không ảnh hưởng vì ignore context.
- **Docker Desktop macOS/Windows**: cần share folder chứa DB trong *Settings → Resources → File Sharing*; đường dẫn Windows đặt dạng `- C:/Users/<tên>/.zcode/cli/db` hoặc WSL.
- **Permission**: container chạy non-root default vẫn ghi được vì bridge mount; nếu volume của user khác → thêm `user: "1000:1000"` trong compose.
- Nếu có DB nhưng bảng lạ (schema thay đổi): app báo "File không phải DB ZCode hợp lệ".

## Phase 2 (chưa làm)

`lib/sources.ts` là chỗ cắm adapter thêm nguồn — ví dụ đọc lịch sử **Claude Code** (`~/.claude/projects/*.jsonl`: chứa message + usage/token_field per message) — triển khai interface `listSources/findSource/openSource` tương tự rồi hiển thị thêm nguồn mới trên dashboard.
