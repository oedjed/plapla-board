#!/usr/bin/env bash
# 止めた時に出す物を組む: bash stopped/assemble.sh <出すフォルダ> <ep>
# シェルと cp・sed・date・shasum・grep（と mkdir・find・wc）だけを使う。Node・npm・DB・state の枝・通信を使わない
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "assemble: usage: assemble.sh <out-dir> <ep>" >&2
  exit 2
fi
OUT="$1"
EP="$2"
case "$EP" in
  '' | *[!0-9]* | 0*) echo "assemble: ep must be a positive integer" >&2; exit 1 ;;
esac

HERE="$(cd "$(dirname "$0")" && pwd)"
SITE="$HERE/../site/index.html"

# 時刻は 1 回だけ読む（秒と ISO の書き方を、同じ呼び出しで取る）
NOW="$(date -u '+%s %Y-%m-%dT%H:%M:%SZ')"
TS="${NOW%% *}"
ISO="${NOW#* }"
case "$TS" in
  '' | *[!0-9]*) echo "assemble: could not read the time" >&2; exit 1 ;;
esac

(cd "$HERE" && shasum -a 256 -c SHA256SUMS >/dev/null)

if [ -e "$OUT" ] && [ -n "$(find "$OUT" -mindepth 1 -print -quit)" ]; then
  echo "assemble: $OUT already exists and is not empty" >&2
  exit 1
fi
mkdir -p "$OUT/v1/p"
i=0
while [ "$i" -lt 64 ]; do
  cp "$HERE/blank.jpg" "$OUT/v1/p/$(printf '%02d' "$i").jpg"
  i=$((i + 1))
done
cp "$HERE/atlas.jpg" "$OUT/v1/atlas.jpg"
cp "$HERE/poster-ja.png" "$OUT/v1/poster-ja.png"
cp "$SITE" "$OUT/index.html"
sed -e "s/__TS__/$TS/g" -e "s/__ISO__/$ISO/g" -e "s/__EP__/$EP/g" "$HERE/feed.template.json" > "$OUT/v1/feed.json"
sed -e "s/__TS__/$TS/g" -e "s/__ISO__/$ISO/g" "$HERE/status.template.json" > "$OUT/v1/status.json"

# 出す前の確かめ（ふだんの物と違い verifyOutput を通らないため）
COUNT="$(find "$OUT" -type f | wc -l)"
if [ "$((COUNT))" -ne 69 ]; then
  echo "assemble: expected 69 files, got $((COUNT))" >&2
  exit 1
fi
sha_of() {
  local s
  s="$(shasum -a 256 "$1")"
  printf '%s' "${s%% *}"
}
BLANK_SHA="$(sha_of "$HERE/blank.jpg")"
i=0
while [ "$i" -lt 64 ]; do
  if [ "$(sha_of "$OUT/v1/p/$(printf '%02d' "$i").jpg")" != "$BLANK_SHA" ]; then
    echo "assemble: p/$(printf '%02d' "$i").jpg is not the blank image" >&2
    exit 1
  fi
  i=$((i + 1))
done
for f in "$OUT/v1/feed.json" "$OUT/v1/status.json"; do
  for p in __TS__ __ISO__ __EP__; do
    if grep -Fq "$p" "$f"; then
      echo "assemble: $p is left in $(basename "$f")" >&2
      exit 1
    fi
  done
done
for p in "\"ep\":$EP," '"disabled":true' '"events":[]'; do
  if ! grep -Fq "$p" "$OUT/v1/feed.json"; then
    echo "assemble: feed.json does not have $p" >&2
    exit 1
  fi
done

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "ts=$TS"
    echo "ep=$EP"
    echo "blank_sha=$BLANK_SHA"
    echo "atlas_sha=$(sha_of "$OUT/v1/atlas.jpg")"
    echo "poster_sha=$(sha_of "$OUT/v1/poster-ja.png")"
  } >> "$GITHUB_OUTPUT"
fi
echo "assemble: ok ep=$EP ts=$TS"
