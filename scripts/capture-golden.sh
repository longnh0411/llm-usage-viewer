#!/usr/bin/env bash
# P0 — chụp golden fixture từ app đang chạy (127.0.0.1:3111) làm hợp đồng test cho bản Rust.
# Sản phẩm: golden/*.json (đã scrub field key/token/secret), golden/schema/*.sql, golden/manifest.tsv
# Chạy lại bất cứ lúc nào để refresh fixture khi thêm/sửa endpoint.
set -euo pipefail
cd "$(dirname "$0")/.."

BASE="${ZUV_BASE:-http://127.0.0.1:3111}"
PASSWORD="${ZUV_PASSWORD:-123456}"
OUT=golden
JAR=$(mktemp)
mkdir -p "$OUT/schema"
: > "$OUT/manifest.tsv"

# Scrub mọi field có tên trông như bí mật VÀ giá trị là string (giữ nguyên số/bool).
scrub() {
  jq 'walk(
    if type == "object" then
      with_entries(
        if ((.key | ascii_downcase | test("key|token|secret|password|credential|authorization")) and ((.value | type) == "string"))
        then .value = "***" else . end
      )
    else . end
  )'
}

# cap <tên> <curl-args...> — lưu response, scrub nếu JSON, ghi manifest.
cap() {
  local name="$1"; shift
  local raw="$OUT/$name.raw"
  local meta code ctype
  if ! meta=$(curl -s --max-time 90 -b "$JAR" -o "$raw" -w '%{http_code}\t%{content_type}' "$@"); then
    printf '%s\tCURL_FAIL\t-\n' "$name" >> "$OUT/manifest.tsv"; return 0
  fi
  code=${meta%%$'\t'*}; ctype=${meta#*$'\t'}
  case "$ctype" in
    application/json*|*json*)
      if jq empty "$raw" 2>/dev/null; then scrub < "$raw" > "$OUT/$name.json"; rm -f "$raw";
      else mv "$raw" "$OUT/$name.json"; fi ;;
    *) mv "$raw" "$OUT/$name" ;;
  esac
  printf '%s\t%s\t%s\n' "$name" "$code" "$ctype" >> "$OUT/manifest.tsv"
}

# --- Trước login: shape lỗi xác thực ---
cap auth-status-unauth "$BASE/api/auth/status"
cap auth-login-wrong  -X POST -H 'Content-Type: application/json' --data '{"password":"golden-fixture-wrong-pw"}' "$BASE/api/auth/login"

# --- Login thật ---
cap auth-login-ok -c "$JAR" -X POST -H 'Content-Type: application/json' --data "{\"password\":\"$PASSWORD\"}" "$BASE/api/auth/login"
cap auth-status "$BASE/api/auth/status"
cap auth-logout-shape -X POST -b "$JAR" "$BASE/api/auth/logout" # chỉ xem shape; cookie trong jar vẫn dùng được cho GET đọc

# --- API đọc chính ---
cap sources "$BASE/api/sources"
# Id nguồn lấy động từ fixture (máy nào cũng chạy được, không hardcode)
SRC1=$(jq -r '.sources[0].id // "claude-live"' "$OUT/sources.json")
SRC2=$(jq -r '.sources[1].id // empty' "$OUT/sources.json")
cap sessions-default "$BASE/api/sessions?source=$SRC1"
cap sessions-sub "$BASE/api/sessions?source=$SRC1&sub=1"
[[ -n "$SRC2" ]] && cap sessions-source2 "$BASE/api/sessions?source=$SRC2"
cap live-no-id "$BASE/api/live?source=$SRC1"
cap daily-today "$BASE/api/daily?source=$SRC1&window=today"
cap daily-7d "$BASE/api/daily?source=$SRC1&window=7d"
cap quota "$BASE/api/quota"
cap zcode-quota "$BASE/api/zcode-quota"
cap commandcode-quota "$BASE/api/commandcode-quota"
cap opencode-quota "$BASE/api/opencode-quota"
cap provider-keys "$BASE/api/provider-keys"
cap combos "$BASE/api/combos"
cap router-flow "$BASE/api/router-flow"

# --- Chi tiết 1 phiên (lấy id thật từ fixture sessions) ---
SID=$(jq -r '.sessions[0].id // empty' "$OUT/sessions-default.json" 2>/dev/null || true)
if [[ -n "$SID" ]]; then
  cap session-detail "$BASE/api/sessions/$SID?source=$SRC1"
  cap session-context "$BASE/api/sessions/$SID/context?source=$SRC1"
else
  echo 'không có session nào — bỏ qua session-detail/context' >&2
fi

# --- Shape lỗi 404 ---
cap error-sessions-badsource "$BASE/api/sessions?source=nguon-khong-ton-tai"
cap error-daily-badsource "$BASE/api/daily?source=nguon-khong-ton-tai"
cap error-session-404 "$BASE/api/sessions/golden-fixture-khong-co.html?source=$SRC1"

# --- SSE: cần ít nhất 1 combo đã cấu hình; request nhỏ (max_tokens 16) ---
COMBO=$(jq -r '.combos[0].name // empty' "$OUT/combos.json" 2>/dev/null || true)
if [[ -n "$COMBO" ]]; then
  echo "SSE: dùng combo '$COMBO' (max_tokens=16)"
  cap sse-chat-completions --max-time 120 -X POST -H 'Content-Type: application/json' \
    --data "{\"model\":\"$COMBO\",\"stream\":true,\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" \
    "$BASE/api/v1/chat/completions"
  cap sse-messages --max-time 120 -X POST -H 'Content-Type: application/json' \
    --data "{\"model\":\"$COMBO\",\"max_tokens\":16,\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" \
    "$BASE/api/v1/messages"
else
  echo 'SKIP SSE: chưa có combo nào — TODO chụp tay sau khi cấu hình combo' | tee "$OUT/sse-SKIPPED.txt"
fi

# --- Dump schema SQLite ---
dump_schema() {
  local db="$1" out="$2"
  [[ -f "$db" ]] || return 0
  if command -v sqlite3 >/dev/null; then
    sqlite3 "$db" '.schema' > "$out"
  else
    bun -e 'const{Database}=require("bun:sqlite");const db=new Database(process.argv[1],{readonly:true});process.stdout.write(db.query("SELECT sql||\";\" AS s FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all().map(r=>r.s).join("\n\n")+"\n")' "$db" > "$out"
  fi
  printf 'schema/%s\tDUMPED\t-\n' "$(basename "$out")" >> "$OUT/manifest.tsv"
}
dump_schema data/router.sqlite "$OUT/schema/router.sql"
dump_schema data/claude-cache.sqlite "$OUT/schema/claude-cache.sql"
dump_schema "$HOME/.zcode/cli/db/db.sqlite" "$OUT/schema/db-live.sql" 2>/dev/null || true

rm -f "$JAR"
echo "=== Xong. Xem: golden/manifest.tsv ==="
column -t -s $'\t' "$OUT/manifest.tsv" 2>/dev/null || cat "$OUT/manifest.tsv"
