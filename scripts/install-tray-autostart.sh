#!/usr/bin/env bash
# Cài tray AppIndicator để icon tự hiện trên thanh trên cùng mỗi lần đăng nhập.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
autostart="$HOME/.config/autostart/llm-usage-viewer-tray.desktop"

mkdir -p "$(dirname "$autostart")"
cat > "$autostart" <<EOF
[Desktop Entry]
Type=Application
Name=LLM Usage Viewer Tray
Comment=Icon LLM Usage Viewer trên thanh trên cùng
Exec=/usr/bin/python3 $repo/tray/llm-usage-viewer-tray.py
Icon=$repo/tray/icon.png
Terminal=false
NoDisplay=true
Hidden=false
X-GNOME-Autostart-enabled=true
EOF

echo "Đã cài autostart: $autostart"

if [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
  setsid nohup python3 "$repo/tray/llm-usage-viewer-tray.py" \
    >/tmp/llm-usage-viewer-tray.log 2>&1 < /dev/null &
  echo "Đã khởi động tray (nếu chưa có instance khác)."
fi
