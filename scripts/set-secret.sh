#!/usr/bin/env bash
# Save whatever is on the clipboard into .env as NAME="value", without printing it.
# Usage: copy the key, then run   ./scripts/set-secret.sh TELNYX_API_KEY
set -euo pipefail
cd "$(dirname "$0")/.."

name="${1:?Usage: $0 ENV_VAR_NAME}"
[[ "$name" =~ ^[A-Z0-9_]+$ ]] || { echo "Invalid variable name: $name" >&2; exit 1; }

if command -v wl-paste >/dev/null; then value="$(wl-paste --no-newline 2>/dev/null || true)"
elif command -v xclip >/dev/null; then value="$(xclip -selection clipboard -o 2>/dev/null || true)"
elif command -v pbpaste >/dev/null; then value="$(pbpaste)"
else echo "No clipboard tool found (wl-paste, xclip or pbpaste)." >&2; exit 1; fi

value="$(printf '%s' "$value" | tr -d '\r\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
[[ -n "$value" ]] || { echo "Clipboard is empty: copy the key first." >&2; exit 1; }
[[ "$value" != *'"'* ]] || { echo "Value contains a double quote; refusing." >&2; exit 1; }

touch .env
tmp="$(mktemp)"
if grep -q "^${name}=" .env; then
  NAME="$name" VALUE="$value" awk 'BEGIN{n=ENVIRON["NAME"]; v=ENVIRON["VALUE"]} index($0, n"=")==1 {print n"=\""v"\""; next} {print}' .env > "$tmp"
else
  { cat .env; printf '%s="%s"\n' "$name" "$value"; } > "$tmp"
fi
cat "$tmp" > .env && rm -f "$tmp"

echo "Saved ${name} (${#value} characters, starts with ${value:0:3}…)."
