<!-- KB-POINTER:START — managed by agent-knowledge-base /kb-onboard. Do not edit by hand. -->
## 🧭 Multi-repo workspace — Knowledge Base

This repository is part of a **multi-repo workspace**. A shared knowledge base
describes every repo here and how they connect.

- **KB location:** `../.knowledge-base/`
- **This repo in the KB:** `../.knowledge-base/repos/zcode-usage-viewer/overview.md`

**Before any cross-cutting work** (new feature, refactor, anything that might
touch more than this repo), read in order and stop when you have enough:

1. `../.knowledge-base/INDEX.md` — what every repo is.
2. `../.knowledge-base/relationships.md` — how they connect + impact table.
3. `../.knowledge-base/repos/zcode-usage-viewer/overview.md` — this repo's map.

For a feature that may span repos, run `/kb-feature "<description>"` **from the
KB** (the `feature-workflow` skill at
`../.claude/skills/feature-workflow/SKILL.md`): it finds affected repos via the
KB, drafts a plan + self-contained task specs, writes testcases before
implementation, and can execute the plan with tiered executor/verifier
subagents. Plans live in `../.knowledge-base/plans/`.

`/kb-*` commands don't exist in a session opened directly in this repo — open
one in the KB (or run `/kb-install-root` once from the KB to also get them at
the workspace root). From here, just read the KB files by path as above.

If you changed code here, keep the KB current with `/kb-update`.
<!-- KB-POINTER:END -->

## Build & restart

**Sau MỖI lần sửa code xong, luôn build rồi restart** — không dừng ở mức "đã sửa xong".
Người dùng chỉ cần **F5** tại `http://127.0.0.1:3111` là thấy kết quả.

### Windows (máy này)

```powershell
.\scripts\restart.ps1            # build + restart tray + server
.\scripts\restart.ps1 -NoBuild   # chỉ restart (đã build rồi)
```

Script tự dừng server cũ → build → khởi động lại tray (tray tự start server) → kiểm tra port 3111.

**Bắt buộc dừng server trước khi build** — build khi server đang chạy sẽ vỡ `.next`.

### Linux

1. `bun run build`
2. `systemctl --user restart llm-usage-viewer.service`

Sau đó kiểm tra: `systemctl --user is-active llm-usage-viewer.service`.

Không tự bật `bun run dev` hay server khác — service systemd (`start.sh` → `bun run start`, cổng 3111) là môi trường chạy chính.

### Sau khi restart, verify bằng cách gọi thật

```powershell
$jar = "$env:TEMP\zuv-cookies.txt"
curl.exe -s -c $jar -X POST -H "Content-Type: application/json" `
  --data-binary '@{"password":"123456"}' http://127.0.0.1:3111/api/auth/login -o NUL
curl.exe -s -b $jar -o NUL -w "%{http_code} %{time_total}s`n" `
  "http://127.0.0.1:3111/api/daily?source=claude-live&window=today"
```

Xem cả **status** lẫn **số liệu** — 200 với số liệu đúng, không chỉ 200 rỗng.

