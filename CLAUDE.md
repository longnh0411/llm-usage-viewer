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

Khi người dùng nói **"build"** (hoặc "build lại"), luôn làm đúng 2 bước:

1. `bun run build`
2. `systemctl --user restart llm-usage-viewer.service`

Sau đó kiểm tra service đang chạy: `systemctl --user is-active llm-usage-viewer.service`.
Người dùng chỉ cần **F5** tại `http://127.0.0.1:3111` để xem kết quả.

Không tự bật `bun run dev` hay server khác — service systemd (`start.sh` → `bun run start`, cổng 3111) là môi trường chạy chính.

