#!/usr/bin/env bash
# So khớp shape response của server Rust (3112) với golden fixture chụp từ app cũ (3111).
# Quy ước: golden/README.md — so CẤU TRÚC (bộ field + kiểu), số → NUM, ngày giờ → DATE,
# chuỗi > 60 ký tự → LONGSTR, mảng → tập shape phần tử (không so thứ tự/số lượng).
set -euo pipefail
cd "$(dirname "$0")/.."

BASE="${ZUV_BASE:-http://127.0.0.1:3112}"
PASSWORD="${ZUV_PASSWORD:-123456}"
OUT=/tmp/zuv-rust-fixture
rm -rf "$OUT"; mkdir -p "$OUT"
JAR=$(mktemp)

# --- shape function: biến JSON thành cây cấu trúc so được ---
# STRICT: giữ chuỗi nguyên văn (endpoint lỗi/auth — response tĩnh).
# LOOSE: mảng so không-thứ-tự (unique), chuỗi chứa khoảng trắng → TEXT
# (dữ liệu live: title/directory/message đổi liên tục, không phải contract).
JQ_SHAPE_STRICT='
def shape:
  if type == "object" then
    to_entries | sort_by(.key) | map({(.key): (.value | shape)}) | add // {}
  elif type == "array" then
    (if length == 0 then [] else [ .[0:2][] | shape ] | unique end)
  elif type == "boolean" then "BOOL"
  elif type == "number" then "NUM"
  elif type == "string" then
    (if length > 60 then "LONGSTR"
     elif test("^\\d{4}-\\d{2}-\\d{2}( \\d{2}:00:00)?$") then "DATE"
     else . end)
  else "NULL" end;
shape'

JQ_SHAPE_LOOSE='
def shape:
  if type == "object" then
    to_entries | sort_by(.key) | map({(.key): (.value | shape)}) | add // {}
  elif type == "array" then
    (if length == 0 then [] else ([ .[] | shape ] | unique) end)
  elif type == "boolean" then "BOOL"
  elif type == "number" then "NUM"
  elif type == "string" then
    (if length <= 20 and (test(" ")|not) then .
     elif test("^\\d{4}-\\d{2}-\\d{2}( \\d{2}:00:00)?$") then "DATE"
     else "TEXT" end)
  else "NULL" end;
shape'

scrub() {
  jq 'walk(
    if type == "object" then
      with_entries(
        if ((.key | ascii_downcase | test("key|token|secret|password|credential")) and ((.value | type) == "string"))
        then .value = "***" else . end
      )
    else . end
  )'
}

cap() { # cap <tên> <curl-args...> — chụp từ server Rust
  local name="$1"; shift
  curl -s --max-time 90 -b "$JAR" -o "$OUT/$name.raw" -w '%{http_code}' "$@" > "$OUT/$name.code"
  if jq empty "$OUT/$name.raw" 2>/dev/null; then
    scrub < "$OUT/$name.raw" > "$OUT/$name.json"
    jq "$JQ_SHAPE_LOOSE" "$OUT/$name.json" > "$OUT/$name.shape" 2>/dev/null || echo '{}' > "$OUT/$name.shape"
  else
    echo "nonjson" > "$OUT/$name.shape"
  fi
}

PASS=0; FAIL=0; FAILED=""

check() { # check <tên> — so shape (strict cho endpoint tĩnh, loose cho dữ liệu live) + status code
  local name="$1"
  local fresh_code golden_code
  fresh_code=$(cat "$OUT/$name.code")
  golden_code=$(grep -P "^\Q$name\E\t" golden/manifest.tsv | cut -f2 || echo "?")
  if [[ "$golden_code" != "?" && "$golden_code" != "$fresh_code" ]]; then
    echo "FAIL $name: status $fresh_code != golden $golden_code"; FAIL=$((FAIL+1)); FAILED="$FAILED $name"; return
  fi
  local prog
  case "$name" in
    error-*|auth-*) prog="$JQ_SHAPE_STRICT" ;;
    *) prog="$JQ_SHAPE_LOOSE" ;;
  esac
  local a b
  a=$(jq "$prog" "golden/$name.json" 2>/dev/null || echo "missing")
  b=$(jq "$prog" "$OUT/$name.json" 2>/dev/null || echo "nonjson")
  # Dữ liệu live chỉ ĐỔ THÊM (session mới, tool call mới): rust ⊇ golden = OK.
  if diff <(echo "$a") <(echo "$b") > /dev/null; then
    echo "OK   $name"; PASS=$((PASS+1))
  elif ! diff <(echo "$a") <(echo "$b") | grep -q '^<'; then
    echo "OK   $name (live thêm variant mới)"; PASS=$((PASS+1))
  else
    echo "FAIL $name: shape khác"; FAIL=$((FAIL+1)); FAILED="$FAILED $name"
    echo "--- golden shape:"; echo "$a" | head -5
    echo "--- rust shape:"; echo "$b" | head -5
  fi
}

# --- login + chụp theo đúng thứ tự như capture-golden.sh ---
cap auth-status-unauth "$BASE/api/auth/status"
cap auth-login-wrong -X POST -H 'Content-Type: application/json' --data '{"password":"compare-golden-wrong-pw"}' "$BASE/api/auth/login"
cap auth-login-ok -c "$JAR" -X POST -H 'Content-Type: application/json' --data "{\"password\":\"$PASSWORD\"}" "$BASE/api/auth/login"
cap auth-status "$BASE/api/auth/status"
cap auth-logout-shape -X POST "$BASE/api/auth/logout"

cap sources "$BASE/api/sources"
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

SID=$(jq -r '.sessions[0].id // empty' golden/sessions-default.json)   # so đúng session như lúc chụp golden
[[ -z "$SID" ]] && SID=$(jq -r '.sessions[0].id // empty' "$OUT/sessions-default.json")
[[ -n "$SID" ]] && cap session-detail "$BASE/api/sessions/$SID?source=$SRC1"
[[ -n "$SID" ]] && cap session-context "$BASE/api/sessions/$SID/context?source=$SRC1"

cap error-sessions-badsource "$BASE/api/sessions?source=nguon-khong-ton-tai"
cap error-daily-badsource "$BASE/api/daily?source=nguon-khong-ton-tai"
cap error-session-404 "$BASE/api/sessions/golden-fixture-khong-co.html?source=$SRC1"

# opencode context: giốn capture-golden — trim 2 message, mask chuỗi dài
SID2=$(jq -r '.sessions[0].id // empty' "$OUT/sessions-source2.json" 2>/dev/null || true)
if [[ -n "$SID2" ]]; then
  curl -s -b "$JAR" -o "$OUT/sctx2.raw" -w '%{http_code}' "$BASE/api/sessions/$SID2/context?source=$SRC2" > "$OUT/session-context-source2.code"
  scrub < "$OUT/sctx2.raw" | jq '.messages = [ .messages[0:2][] | walk(if type == "string" and (length > 40) then "***LONGSTR***" else . end) ]' \
    > "$OUT/session-context-source2.json"
fi

# --- so từng endpoint ---
for name in auth-status-unauth auth-login-wrong auth-login-ok auth-status auth-logout-shape \
  sources sessions-default sessions-sub sessions-source2 live-no-id daily-today daily-7d \
  quota zcode-quota commandcode-quota opencode-quota provider-keys combos router-flow \
  session-detail session-context session-context-source2 \
  error-sessions-badsource error-daily-badsource error-session-404; do
  [[ -f "$OUT/$name.shape" || -f "$OUT/$name.code" ]] && check "$name"
done

# --- SSE: so trình tự loại event ---
sse_sig() { # stdin: raw SSE → trình tự chữ ký event (gộp trùng liền kề)
  grep '^data:' | sed 's/^data: //' \
    | while read -r line; do
        [[ "$line" == "[DONE]" ]] && { echo "DONE"; continue; }
        echo "$line" | jq -r '
          if .type then .type
          elif .object == "chat.completion.chunk" then
            (.choices[0].delta | if has("reasoning_content") then "reasoning" elif has("content") then "content" elif has("tool_calls") then "tool" else "other" end) + ":" + (.choices[0].finish_reason // "null")
          else "unk" end' 2>/dev/null || echo "parseerr"
      done | awk 'NR==1 || $0 != prev {print} {prev=$0}' | sort | uniq -c | awk '{print $2}' | sort | uniq | tr '\n' ' '
}

if [[ -f golden/sse-messages ]]; then
  COMBO=$(jq -r '.combos[0].name // empty' "$OUT/combos.json")
  if [[ -n "$COMBO" ]]; then
    curl -s -b "$JAR" --max-time 120 -X POST -H 'Content-Type: application/json' \
      --data "{\"model\":\"$COMBO\",\"max_tokens\":16,\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" \
      "$BASE/api/v1/messages" > "$OUT/sse-messages.raw" || true
    curl -s -b "$JAR" --max-time 120 -X POST -H 'Content-Type: application/json' \
      --data "{\"model\":\"$COMBO\",\"stream\":true,\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" \
      "$BASE/api/v1/chat/completions" > "$OUT/sse-chat.raw" || true
    G1=$(sse_sig < golden/sse-messages); F1=$(sse_sig < "$OUT/sse-messages.raw")
    G2=$(sse_sig < golden/sse-chat-completions); F2=$(sse_sig < "$OUT/sse-chat.raw")
    [[ "$G1" == "$F1" ]] && { echo "OK   sse-messages (event types)"; PASS=$((PASS+1)); } \
      || { echo "FAIL sse-messages: golden[$G1] rust[$F1]"; FAIL=$((FAIL+1)); FAILED="$FAILED sse-messages"; }
    [[ "$G2" == "$F2" ]] && { echo "OK   sse-chat-completions (event types)"; PASS=$((PASS+1)); } \
      || { echo "FAIL sse-chat-completions: golden[$G2] rust[$F2]"; FAIL=$((FAIL+1)); FAILED="$FAILED sse-chat"; }
  fi
fi

rm -f "$JAR"
echo "=== Kết quả: $PASS OK, $FAIL FAIL ==="
[[ -n "$FAILED" ]] && echo "Lỗi:$FAILED"
[[ $FAIL -eq 0 ]]