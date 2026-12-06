#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$root/repo"

sync() {
  local name="$1" url="$2" dir="$root/repo/$1"
  if [ -d "$dir/.git" ]; then
    git -C "$dir" pull --ff-only --depth 50
  else
    git clone --depth 50 "$url" "$dir"
  fi
  echo "$name @ $(git -C "$dir" rev-parse --short HEAD)"
}

sync alchemy https://github.com/alchemy-run/alchemy.git
sync multica https://github.com/multica-ai/multica.git
