#!/usr/bin/env bash
# Bật git hook chặn commit .env*/secret cho repo này (chạy 1 lần mỗi máy).
set -euo pipefail
cd "$(dirname "$0")/.."
git config core.hooksPath .githooks
chmod +x .githooks/pre-commit
echo "✓ Đã bật core.hooksPath=.githooks"
