#!/bin/bash
# Puts Kanbo's server functions in, one after the other, with one Supabase token.
#
#   bash scripts/renew-functions.sh                  the ones that wait: DEPLOYMENT.md, Step 30
#   bash scripts/renew-functions.sh all              those, and the booking links: Step 33
#   bash scripts/renew-functions.sh crm mail         only these
#
# Whether a function checks the sign-in by itself is read from supabase/config.toml. The token is typed here, unseen,
# and is gone when this ends. Running it twice does no harm: what's in already is put in again.
cd "$(dirname "$0")/.." || exit 1
REF=htnchiljplrnjkwimgla
# (invite-member goes last: /admin asks it whether the new ones are in)
WAITING="notify daily-reminders delete-account device calendar mail profile-photo api mcp slack-app notion crm ai-assist invite-member"
names=${*:-$WAITING}; [ "$names" = all ] && names="book $WAITING"
total=$(echo $names | wc -w | tr -d ' ')

command -v supabase > /dev/null || { echo "The Supabase program isn't on this computer. Nothing has changed."; exit 1; }
for f in $names; do [ -f "supabase/functions/$f/index.ts" ] || { echo "$f isn't in this folder. Nothing has changed."; exit 1; }; done

read -r -s -p "Paste your Supabase token, then press Enter: " SUPABASE_ACCESS_TOKEN; echo
[ -n "$SUPABASE_ACCESS_TOKEN" ] || { echo "No token, so nothing has changed."; exit 1; }
export SUPABASE_ACCESS_TOKEN
log=$(mktemp); trap 'rm -f "$log"' EXIT

open() { awk -v s="[functions.$1]" '$0 ~ /^\[/ { in_ = ($0 == s) } in_ && /^verify_jwt *= *false/ { found = 1 } END { exit !found }' supabase/config.toml; }
put() { if open "$1"; then supabase functions deploy "$1" --no-verify-jwt --project-ref $REF --use-api; else supabase functions deploy "$1" --project-ref $REF --use-api; fi > "$log" 2>&1; }

n=0
for f in $names; do
  n=$((n + 1)); printf '%2d of %d  %s' $n "$total" "$f"
  # (a slow moment at Supabase: once more)
  if put "$f" || { sleep "${WAIT:-5}"; put "$f"; }; then echo "  is in"; continue; fi
  echo "  didn't go in:"; tail -4 "$log"; echo
  echo "Stopped there. $((n - 1)) of $total are in, and Kanbo works as before. Run the same line again, or send me what it says above."
  exit 1
done
[ "$total" = 1 ] && echo "It's in." || echo "All $total are in."
