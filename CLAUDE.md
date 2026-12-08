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

## Build & chạy

**Sau MỖI lần sửa code xong, luôn build lại và chạy thử** — không dừng ở mức "đã sửa xong".

App là **một binary Rust desktop dùng GPUI + GPUI Kit**. Không còn Bun/Next.js,
không còn HTTP server, không còn web build: UI đọc thẳng DB cục bộ.

### Build

```bash
cargo build --release --manifest-path server/Cargo.toml
```

Build ghi vào `.output/` (khai báo trong `.cargo/config.toml`, giới hạn 8 job ~50% CPU).
Trên Windows cần toolchain GNU (`stable-x86_64-pc-windows-gnu` + MinGW) và đặt
`CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` để GPUI biên dịch shader lúc chạy
(không cần Windows SDK/fxc).

### Chạy / restart

```bash
# dừng bản đang chạy (nếu có) rồi mở lại
pkill -x zuv-server 2>/dev/null || true
./.output/release/zuv-server
```

Khi cài qua .deb, mở app từ menu ứng dụng (desktop entry `zcode-usage-viewer`).
Trên Windows: `.\scripts\install-windows.ps1` (cài nhanh) hoặc build installer
`.\scripts\build-windows-installer.ps1` → `zcode-usage-viewer_<ver>_x64_setup.exe`
(cần Inno Setup 6: `winget install JRSoftware.InnoSetup`).

### Build lại gói cài đặt

```bash
sudo ./scripts/build-deb.sh              # Linux → .deb
.\scripts\build-windows-installer.ps1    # Windows → *_x64_setup.exe
```

Không tự bật server HTTP hay `bun run dev` — app giờ là cửa sổ desktop native.

### Kiểm tra nhanh

```bash
timeout 5 ./.output/release/zuv-server; echo "exit=$?"
# exit=124 nghĩa là app mở cửa sổ và chạy ổn (bị timeout dừng), không crash.

# kiểm tra data/quota không cần cửa sổ
./.output/release/zuv-server --selftest
```
