#!/usr/bin/env bash
# Run after an upgrade: the data that smoke-core.sh of the older version left in the database is still there.
# Usage: scripts/smoke-upgraded.sh [BASE_URL]   (default http://localhost:3005)
set -euo pipefail

B="${1:-http://localhost:3005}"
J="$(mktemp)"; FILE="$(mktemp)"
trap 'rm -f "$J" "$FILE"' EXIT

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
get() { curl -s -b "$J" "$B/api/$1"; }
# the _id of the row with this name
idof() { python3 -c 'import sys,json;print(next((r["_id"] for r in json.load(sys.stdin) if r["name"]==sys.argv[1]),""))' "$1"; }

curl -s -c "$J" -X POST "$B/api/auth/login" -H 'Content-Type: application/json' -d '{"email":"admin","password":"admin123456"}' | grep -q '"isSuperAdmin":true' && pass "sign in with the old account" || fail "login"
OLD=$(get workspaces | idof "SmokeWS"); [ -n "$OLD" ] && pass "the workspace" || fail "workspace"
get "workspaces/$OLD/history" | grep -q "example.com" && pass "its history" || fail "history"
WS=$(get workspaces | idof "SmokeWS copy"); [ -n "$WS" ] && pass "the second workspace" || fail "second workspace"
C=$(get "workspaces/$WS/collections" | idof "SmokeC"); [ -n "$C" ] && pass "its collection" || fail "collection"
R=$(get "collections/$C/requests"); echo "$R" | grep -q "SmokeR2" && pass "its request" || fail "request: ${R:0:400}"
SHA=$(echo "$R" | grep -oE '"sha256":"[0-9a-f]{64}"' | head -1 | cut -d'"' -f4)
get "workspaces/$WS/files/$SHA" > "$FILE"
[ "$(python3 -c 'import sys,hashlib;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$FILE")" = "$SHA" ] && pass "the attached file" || fail "file"
curl -s -b "$J" -G "$B/api/users/search" --data-urlencode "q=smoke" | grep -q "@example.com" && pass "the other user" || fail "user"

echo "THE DATA SURVIVED THE UPGRADE on $B"
