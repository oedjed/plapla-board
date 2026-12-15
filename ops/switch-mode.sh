#!/usr/bin/env bash
# 止める・再開の切り替え: SWITCH_ATTEMPT=<何回目> bash ops/switch-mode.sh <mode> <req> <tag>
#   <mode> normal か stopped / <req> この依頼の番号（set-mode.yml の実行の番号）/ <tag> この依頼の set-mode.yml の名札（workflow の id）
# シェルと git だけを使う。決まった終わり方では、標準出力の最後の行に状態の語を出す:
#   0 applied <ep> <commit>  / 1 not-applied <読んだ番号> / 3 superseded <読んだ番号>
#   4 unknown / 5 conflict <読んだ番号> <読んだ mode> / 6 foreign <読んだ名札> <読んだ番号>
#   2 入力の誤り（語を出さない）。途中の命令が失敗した時も語は出ない
# git の出力は標準エラーへ回す（標準出力は状態の語の行だけ）
set -euo pipefail

BOT_NAME='github-actions[bot]'
BOT_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
MAX_READS=6   # 読み直しの回数（push は 5 回まで。6 回目では push しない）

is_pos_int() {
  case "$1" in
    '' | *[!0-9]* | 0*) return 1 ;;
  esac
  return 0
}

if [ "$#" -ne 3 ]; then
  echo "switch-mode: usage: SWITCH_ATTEMPT=<n> switch-mode.sh <normal|stopped> <req> <tag>" >&2
  exit 2
fi
MODE="$1"
REQ="$2"
TAG="$3"
ATTEMPT="${SWITCH_ATTEMPT:-}"
case "$MODE" in
  normal | stopped) ;;
  *) echo "switch-mode: mode must be normal or stopped" >&2; exit 2 ;;
esac
if ! is_pos_int "$REQ"; then echo "switch-mode: req must be a positive integer" >&2; exit 2; fi
if ! is_pos_int "$TAG"; then echo "switch-mode: tag must be a positive integer" >&2; exit 2; fi
if ! is_pos_int "$ATTEMPT"; then echo "switch-mode: SWITCH_ATTEMPT must be a positive integer" >&2; exit 2; fi

# ファイルの中身を、後ろの改行 1 つだけを除いて読む（2 つ以上の改行や、途中の改行は残す＝形の誤りになる）
read_one_line() {
  local s
  s="$(cat "$1"; printf x)"
  s="${s%x}"
  s="${s%$'\n'}"
  printf '%s' "$s"
}

wait_a_bit() {
  sleep "$((2 + RANDOM % 4))"
}

unknown_push=0   # 結果の分からない push が、この回の中で 1 回でもあったか
reads=0
while [ "$reads" -lt "$MAX_READS" ]; do
  reads=$((reads + 1))
  if ! git fetch origin main >&2; then
    if [ "$reads" -ge "$MAX_READS" ]; then
      echo "switch-mode: could not read main on the last try" >&2
      echo "unknown"
      exit 4
    fi
    wait_a_bit
    continue
  fi
  if [ -n "$(git status --porcelain)" ]; then
    echo "switch-mode: the work tree has uncommitted changes" >&2
    exit 7
  fi
  git checkout -q --detach origin/main >&2

  if [ ! -f mode.txt ] || [ ! -f mode-req.txt ]; then
    echo "switch-mode: mode.txt or mode-req.txt is missing" >&2
    exit 7
  fi
  cur_mode="$(read_one_line mode.txt)"
  case "$cur_mode" in
    normal | stopped) ;;
    *) echo "switch-mode: mode.txt is not normal or stopped" >&2; exit 7 ;;
  esac
  cur_req="$(read_one_line mode-req.txt)"
  if [[ ! "$cur_req" =~ ^(-|[1-9][0-9]*)\ (0|[1-9][0-9]*)$ ]]; then
    echo "switch-mode: mode-req.txt is not '<tag> <number>'" >&2
    exit 7
  fi
  cur_tag="${BASH_REMATCH[1]}"
  cur_num="${BASH_REMATCH[2]}"
  if [ "$cur_tag" = "-" ] && [ "$cur_num" != "0" ]; then
    echo "switch-mode: mode-req.txt has no tag but the number is not 0" >&2
    exit 7
  fi

  # 名札が違えば、番号を比べない（番号は workflow ごとに 1 から数える）
  if [ "$cur_tag" != "-" ] && [ "$cur_tag" != "$TAG" ]; then
    echo "foreign $cur_tag $cur_num"
    exit 6
  fi
  if [ "$cur_num" -gt "$REQ" ]; then
    echo "superseded $cur_num"
    exit 3
  fi
  if [ "$cur_num" -eq "$REQ" ]; then
    # 前の回の push が入っていて、返事だけが失われた形
    if [ "$cur_mode" = "$MODE" ]; then
      echo "applied $(git rev-list --count HEAD) $(git rev-parse HEAD)"
      exit 0
    fi
    echo "conflict $cur_num $cur_mode"
    exit 5
  fi

  # 読んだ番号が、この依頼より小さい
  if [ "$reads" -ge "$MAX_READS" ]; then
    if [ "$unknown_push" -eq 1 ]; then
      echo "unknown"
      exit 4
    fi
    if [ "$ATTEMPT" = "1" ]; then
      echo "not-applied $cur_num"
      exit 1
    fi
    # やり直しの回: 前の回の、結果の分からない push が後から入りうる
    echo "unknown"
    exit 4
  fi

  # 値が今と同じでも書く（番号が変わるので commit が出来、ep が必ず増える）
  printf '%s\n' "$MODE" > mode.txt
  printf '%s %s\n' "$TAG" "$REQ" > mode-req.txt
  git add mode.txt mode-req.txt >&2
  GIT_AUTHOR_NAME="$BOT_NAME" GIT_AUTHOR_EMAIL="$BOT_EMAIL" \
    GIT_COMMITTER_NAME="$BOT_NAME" GIT_COMMITTER_EMAIL="$BOT_EMAIL" \
    git commit -q -m "mode: $MODE (#$REQ)" >&2

  push_rc=0
  push_out="$(git push --porcelain origin HEAD:refs/heads/main)" || push_rc=$?
  printf '%s\n' "$push_out" >&2
  if [ "$push_rc" -eq 0 ]; then
    echo "applied $(git rev-list --count HEAD) $(git rev-parse HEAD)"
    exit 0
  fi
  # はっきり断られた: 1 つ目の欄が「!」・2 つ目の欄が「:refs/heads/main」で終わる・3 つ目の欄が [rejected] か [remote rejected] で始まる行がある
  if printf '%s\n' "$push_out" | awk -F'\t' '
      $1 == "!" && $2 ~ /:refs\/heads\/main$/ && ($3 ~ /^\[rejected\]/ || $3 ~ /^\[remote rejected\]/) { found = 1 }
      END { exit(found ? 0 : 1) }'; then
    echo "switch-mode: push was rejected (try $reads)" >&2
  else
    echo "switch-mode: the result of the push is unknown (try $reads)" >&2
    unknown_push=1
  fi
  wait_a_bit
done

# ここへは来ない（6 回目の読み直しは、どれかの終わり方で必ず終わる）
echo "unknown"
exit 4
