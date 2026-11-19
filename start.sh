#!/usr/bin/env bash
# Chạy LLM Usage Viewer trực tiếp bằng Bun (không Docker).
# Dùng cho systemd user service, desktop icon hoặc chạy tay.
set -euo pipefail
cd "$(dirname "$0")"

# systemd không kế thừa PATH của shell — bổ sung chỗ cài bun của user.
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export NODE_ENV=production

if ! command -v bun >/dev/null 2>&1; then
  echo "Không tìm thấy bun trong PATH ($PATH)" >&2
  exit 1
fi

# next start cần build production; build lần đầu hoặc sau khi pull code mới.
if [[ ! -f .next/BUILD_ID ]]; then
  echo "Chưa có build production — đang chạy bun run build…"
  bun run build
fi

exec bun run start
