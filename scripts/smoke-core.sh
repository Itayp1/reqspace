#!/usr/bin/env bash
# Core smoke test: exercises the primary user journey end-to-end against a
# running server, crossing the authentication boundary (register/login is not
# enough — see TODO.md). Intended to run in CI against a fresh server on any backend.
#
# Usage: scripts/smoke-core.sh [BASE_URL]   (default http://localhost:3005)
set -euo pipefail

B="${1:-http://localhost:3005}"
J="$(mktemp)"
trap 'rm -f "$J"' EXIT

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
jqid() { python3 -c 'import sys,json;print(json.load(sys.stdin)["_id"])'; }

# 1. login with the superadmin created by apply-test-settings.js (first-run setup)
r=$(curl -s -c "$J" -X POST "$B/api/auth/login" -H 'Content-Type: application/json' -d '{"email":"admin","password":"admin123456"}')
echo "$r" | grep -q '"isSuperAdmin":true' && pass "login" || fail "login: $r"

# 2. FIRST AUTHENTICATED CALL — the one that 500'd on SQL before CR#1
r=$(curl -s -b "$J" "$B/api/auth/me"); echo "$r" | grep -q '"isSuperAdmin":true' && pass "GET /me (authenticated)" || fail "me: $r"

# 3. workspace -> collection -> folder -> request (ids round-trip: ObjectId or UUID)
WS=$(curl -s -b "$J" -X POST "$B/api/workspaces" -H 'Content-Type: application/json' -d '{"name":"SmokeWS"}' | jqid); [ -n "$WS" ] && pass "create workspace" || fail "workspace"
curl -s -b "$J" "$B/api/workspaces" | grep -q "SmokeWS" && pass "list workspaces" || fail "list workspaces"
C=$(curl -s -b "$J" -X POST "$B/api/workspaces/$WS/collections" -H 'Content-Type: application/json' -d '{"name":"SmokeC"}' | jqid); [ -n "$C" ] && pass "create collection" || fail "collection"
F=$(curl -s -b "$J" -X POST "$B/api/collections/$C/folders" -H 'Content-Type: application/json' -d '{"name":"SmokeF"}' | jqid); [ -n "$F" ] && pass "create folder" || fail "folder"
RQ=$(curl -s -b "$J" -X POST "$B/api/collections/$C/requests" -H 'Content-Type: application/json' -d "{\"name\":\"SmokeR\",\"method\":\"GET\",\"url\":\"https://example.com\",\"folderId\":\"$F\"}" | jqid); [ -n "$RQ" ] && pass "create request" || fail "request"

# 4. read back, update, delete
curl -s -b "$J" "$B/api/collections/$C/requests" | grep -q "SmokeR" && pass "list requests" || fail "list requests"
curl -s -b "$J" -X PUT "$B/api/requests/$RQ" -H 'Content-Type: application/json' -d '{"name":"SmokeR2"}' | grep -q "SmokeR2" && pass "update request" || fail "update request"

# 5. what each database words in its own SQL: attached files, history, search, the admin lists, a backup
js() { curl -s -b "$J" -H 'Content-Type: application/json' "$@"; }
FILE="$(mktemp)"; DUMP="$(mktemp)"; trap 'rm -f "$J" "$FILE" "$DUMP"' EXIT
echo "smoke $RANDOM" > "$FILE"
SHA=$(python3 -c 'import sys,hashlib;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$FILE")
r=$(curl -s -o /dev/null -w '%{http_code}' -b "$J" -X PUT "$B/api/workspaces/$WS/files/$SHA" -H 'Content-Type: application/octet-stream' --data-binary "@$FILE")
[[ "$r" == 20* ]] && pass "attach file" || fail "attach file: $r"
js -X PUT "$B/api/requests/$RQ" -d "{\"body\":{\"mode\":\"binary\",\"binary\":{\"filename\":\"a.txt\",\"sha256\":\"$SHA\"}}}" | grep -q "$SHA" && pass "save a request with the file" || fail "request with file"
js -X POST "$B/api/workspaces/$WS/history" -o /dev/null -w '%{http_code}' -d '{"requestSnapshot":{"method":"GET","url":"https://example.com"},"responseBody":"ok","responseStatus":200,"responseStatusText":"OK","responseHeaders":{},"responseTime":5,"responseSize":2}' | grep -q '^20' && pass "save history" || fail "history"
curl -s -b "$J" "$B/api/workspaces/$WS/history" | grep -q "example.com" && pass "list history" || fail "list history"
WS2=$(js -X POST "$B/api/workspaces/$WS/duplicate" -d '{"name":"SmokeWS copy","includeCollections":true}' | jqid); [ -n "$WS2" ] && pass "duplicate workspace" || fail "duplicate workspace"
curl -s -b "$J" "$B/api/workspaces/$WS2/files/$SHA" | cmp -s - "$FILE" && pass "the copy has the file" || fail "file of the copy"

# Writers and readers of the same rows at once: a database that locks readers out answers 500 or hangs here.
OK=$(for i in $(seq 1 30); do
  js -m 20 -o /dev/null -w '%{http_code}\n' -X POST "$B/api/collections/$C/requests" -d "{\"name\":\"P$i\",\"method\":\"GET\",\"url\":\"https://example.com\"}" &
  js -m 20 -o /dev/null -w '%{http_code}\n' "$B/api/collections/$C/requests" &
done; wait)
[ "$(echo "$OK" | grep -c '^20')" = 60 ] && pass "30 writes and 30 reads at once" || fail "parallel: $(echo "$OK" | sort | uniq -c | tr '\n' ' ')"

U="smoke$RANDOM$RANDOM"
js -X POST "$B/api/admin/users" -d "{\"name\":\"$U [a]_b\",\"email\":\"$U@example.com\",\"password\":\"smoke-pass-1\"}" | grep -q "$U@example.com" && pass "create user" || fail "create user"
curl -s -b "$J" -G "$B/api/users/search" --data-urlencode "q=$U [a]_" | grep -q "$U@example.com" && pass "search a user" || fail "search a user"
curl -s -b "$J" -G "$B/api/admin/users" --data-urlencode "q=$U [a]_" | grep -q "$U@example.com" && pass "admin: search a user" || fail "admin user search"
[ "$(curl -s -b "$J" -G "$B/api/users/search" --data-urlencode "q=${U}%b")" = "[]" ] && pass "a wildcard is plain text" || fail "wildcard search"
curl -s -b "$J" "$B/api/admin/workspaces?q=smokews" | grep -q "SmokeWS copy" && pass "admin: workspaces with sizes" || fail "admin workspaces"
curl -s -b "$J" "$B/api/admin/errors?sort=count" | grep -q '"groups"' && pass "admin: errors" || fail "admin errors"

b64() { printf %s "$1" | base64; }
js -X POST "$B/api/admin/system/export" -d '{"password":"backup-pass-1","currentPassword":"admin123456","includeHistory":true}' -o "$DUMP"
restore() { curl -s -b "$J" -X POST "$B/api/admin/system/import?$1" -H 'Content-Type: application/octet-stream' -H "x-transfer-password: $(b64 backup-pass-1)" -H "x-account-password: $(b64 admin123456)" --data-binary "@$DUMP"; }
curl -s -b "$J" -X DELETE "$B/api/workspaces/$WS2" >/dev/null
r=$(restore 'mode=merge&onConflict=keep'); echo "$r" | grep -q '"inserted"' && pass "backup: merge, keep" || fail "merge keep: ${r:0:400}"
curl -s -b "$J" "$B/api/workspaces" | grep -q "SmokeWS copy" && pass "backup: the deleted workspace is back" || fail "restored workspace"
r=$(restore 'mode=merge&onConflict=overwrite'); echo "$r" | grep -q '"inserted"' && pass "backup: merge, overwrite" || fail "merge overwrite: ${r:0:400}"
# Replaces everything in the database: only where the caller says it is a throwaway one.
if [ -n "${SMOKE_REPLACE:-}" ]; then
  r=$(restore 'mode=replace'); echo "$r" | grep -q '"inserted"' && pass "backup: replace" || fail "replace: ${r:0:400}"
  curl -s -b "$J" "$B/api/workspaces/$WS2/files/$SHA" | cmp -s - "$FILE" && pass "backup: the file is back" || fail "restored file"
fi

curl -s -b "$J" -X DELETE "$B/api/requests/$RQ" | grep -q "deleted" && pass "delete request" || fail "delete request"
curl -s -b "$J" -X DELETE "$B/api/collections/$C" | grep -q "deleted" && pass "delete collection" || fail "delete collection"

# 6. logout clears the cookie with matching attributes
curl -s -i -b "$J" -X POST "$B/api/auth/logout" | grep -qi "set-cookie: token=;" && pass "logout clears cookie" || fail "logout"

echo "ALL CORE SMOKE CHECKS PASSED against $B"
