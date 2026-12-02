# Golden fixtures — hợp đồng API cho bản Rust

Đây là kết quả chụp từ app Bun/Next.js đang chạy (`scripts/capture-golden.sh`, P0 của
`docs/rust-migration-plan.md`). Bản Rust ở `server/` phải trả response **cùng cấu trúc** với
các fixture này.

## Quy ước so khớp (dùng khi test bản Rust)

1. **JSON**: so theo cấu trúc — bộ tên field + kiểu giá trị từng cấp — KHÔNG so giá trị
   tuyệt đối (session/quota thay đổi theo thời gian). Giá trị số chỉ so khoảng hợp lý
   (vd `days` có length > 0).
2. **Mảng**: so shape của phần tử (field + kiểu); số lượng phần tử không bắt buộc bằng.
3. **SSE** (`golden/sse-chat-completions`, `golden/sse-messages`): so theo **loại event và
   thứ tự tương đối**:
   - `/api/v1/chat/completions` → OpenAI chunk: `chat.completion.chunk`, delta có
     `reasoning_content` trước `content`, kết thúc `finish_reason` != null + `[DONE]`.
   - `/api/v1/messages` → Anthropic: `message_start` → `content_block_start`(thinking) →
     `thinking_delta` → (sau thinking) `content_block_*` text → `message_delta`/`message_stop`.
4. **Status code**: khớp chính xác (xem `manifest.tsv` — gồm cả shape lỗi 401/404).
5. **Lỗi**: `error-sessions-badsource`, `error-daily-badsource`, `error-session-404`,
   `auth-login-wrong`, `auth-status-unauth` là shape lỗi bắt buộc phải giống.

## Đã scrub gì

`capture-golden.sh` thay mọi field có tên khớp `key|token|secret|password|credential` (giá trị
string) bằng `***`. `session-context-source2.json` chỉ giữ 2 message đầu, chuỗi >40 ký tự bị
mask (`***LONGSTR***`) — vì chứa nội dung hội thoại thật. Fixture an toàn để commit.

## Refresh

Chạy lại `./scripts/capture-golden.sh` (app phải đang chạy ở `127.0.0.1:3111`, password qua
env `ZUV_PASSWORD`, mặc định `123456`). Script tự lấy source id từ `/api/sources` — không
hardcode. Chú ý: script thử 1 lần login sai mật khẩu để khoá shape lỗi 401 (limiter cho phép
5 lần trước khi khoá, và login thành công sau đó sẽ reset).

## Schema DB

`golden/schema/*.sql` — dump `.schema` của `data/router.sqlite` và `data/claude-cache.sqlite`.
Bản Rust (rusqlite) phải tạo đúng schema này. `db-live.sql` (từ `~/.zcode/cli/db/db.sqlite`)
chỉ có trên máy có ZCode CLI — bỏ qua nếu thiếu.
fixture router-flow: đặt về trạng thái idle (đúng contract) — event thật sẽ được so khi P3
