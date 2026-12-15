#!/usr/bin/env bash
# ops/switch-mode.sh の手元の試験（通信しない）: bash ops/switch-mode.test.sh
# 一時のフォルダに git init --bare の置き場と写しを作り、計画 1 の Task 8 の表の全部の場面を流す。1 つでも違えば終了 1
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/switch-mode.sh"
REAL_GIT="$(command -v git)"
T="$(mktemp -d "${TMPDIR:-/tmp}/switch-mode-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT

# 手元の git の設定に左右されないようにする（設定は変えない。この試験の中の環境の値だけ）
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=tester GIT_AUTHOR_EMAIL=tester@example.invalid
export GIT_COMMITTER_NAME=tester GIT_COMMITTER_EMAIL=tester@example.invalid

FAILS=0
CASES=0
fail() { echo "  NG: $*"; FAILS=$((FAILS + 1)); }
ok() { echo "  ok: $*"; }
check() { # check <説明> <実際> <期待>
  if [ "$2" = "$3" ]; then ok "$1"; else fail "$1（実際: '$2' 期待: '$3'）"; fi
}

# git の包み（PATH の先頭に置く）。fetch・push・checkout の回数を数え、場面ごとの振る舞い（$CTL/behavior）を読む
WRAP="$T/wrap"
mkdir -p "$WRAP"
cat > "$WRAP/git" <<EOF
#!/usr/bin/env bash
REAL_GIT='$REAL_GIT'
sub="\${1:-}"
case "\$sub" in
  fetch | push | checkout)
    n=\$(( \$(cat "\$CTL/count.\$sub" 2>/dev/null || echo 0) + 1 ))
    echo "\$n" > "\$CTL/count.\$sub"
    if [ -f "\$CTL/behavior" ]; then
      . "\$CTL/behavior"
      if declare -F "on_\$sub" >/dev/null; then "on_\$sub" "\$n" "\$@"; fi
    fi
    ;;
esac
exec "\$REAL_GIT" "\$@"
EOF
chmod +x "$WRAP/git"

# 場面ごとに新しい置き場を作る。A＝台本を流す写し・B＝2 つ目の写し
new_repo() {
  S="$T/s$CASES"
  mkdir -p "$S"
  CTL="$S/ctl"
  mkdir -p "$CTL"
  export CTL
  R="$S/remote.git"
  "$REAL_GIT" init -q --bare --initial-branch=main "$R"
  cat > "$R/hooks/pre-receive" <<EOF
#!/bin/sh
if [ -f '$CTL/reject_always' ]; then echo "test: rejected by pre-receive" >&2; exit 1; fi
if [ -f '$CTL/reject_once' ]; then rm -f '$CTL/reject_once'; echo "test: rejected once by pre-receive" >&2; exit 1; fi
exit 0
EOF
  chmod +x "$R/hooks/pre-receive"
  local seed="$S/seed"
  "$REAL_GIT" init -q --initial-branch=main "$seed"
  printf 'normal\n' > "$seed/mode.txt"
  printf -- '- 0\n' > "$seed/mode-req.txt"
  printf 'readme\n' > "$seed/README.md"
  "$REAL_GIT" -C "$seed" add mode.txt mode-req.txt README.md
  "$REAL_GIT" -C "$seed" commit -q -m init
  "$REAL_GIT" -C "$seed" push -q "$R" HEAD:refs/heads/main
  A="$S/a"
  B="$S/b"
  "$REAL_GIT" clone -q "$R" "$A"
  "$REAL_GIT" clone -q "$R" "$B"
}

# 2 つ目の写しから置き場へ入れる（本物の git・包みを通さない）: bput <mode.txt の中身> <mode-req.txt の中身> [README に足す 1 行]
cat > "$T/bput" <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "\$B"
'$REAL_GIT' fetch -q origin main
'$REAL_GIT' checkout -q --detach origin/main
printf '%s\n' "\$1" > mode.txt
printf '%s\n' "\$2" > mode-req.txt
if [ "\$#" -ge 3 ]; then printf '%s\n' "\$3" >> README.md; fi
'$REAL_GIT' add mode.txt mode-req.txt README.md
'$REAL_GIT' commit -q -m "bput \$2"
'$REAL_GIT' push -q origin HEAD:refs/heads/main
EOF
chmod +x "$T/bput"
bput() { B="$B" "$T/bput" "$@"; }
# 包みの中（別の bash）からは "$T/bput" を道で呼ぶ（B は run が渡す）

# 台本を流す: run <mode> <req> [tag] （SWITCH_ATTEMPT は ${ATT}。既定 1）。OUT・RC・LAST を残す
run() {
  local att="${ATT-1}"
  local envs=()
  if [ "${ATT-unset}" != "__none__" ]; then envs=("SWITCH_ATTEMPT=$att"); fi
  OUT="$(cd "$A" && env -u SWITCH_ATTEMPT ${envs[@]+"${envs[@]}"} PATH="$WRAP:$PATH" B="$B" REAL_GIT="$REAL_GIT" bash "$SCRIPT" "$@" 2>"$CTL/stderr")"
  RC=$?
  LAST="$(printf '%s\n' "$OUT" | tail -n 1)"
}
rmode() { "$REAL_GIT" --git-dir="$R" show main:mode.txt; }
rreq() { "$REAL_GIT" --git-dir="$R" show main:mode-req.txt; }
rcount() { "$REAL_GIT" --git-dir="$R" rev-list --count main; }
rhead() { "$REAL_GIT" --git-dir="$R" rev-parse main; }
cnt() { cat "$CTL/count.$1" 2>/dev/null || echo 0; }
behavior() { cat > "$CTL/behavior"; }
no_behavior() { rm -f "$CTL/behavior"; }
is_word_line() {
  case "${1%% *}" in applied | superseded | not-applied | unknown | conflict | foreign) return 0 ;; esac
  return 1
}
scene() { CASES=$((CASES + 1)); echo "[$CASES] $*"; }

# ---- 1〜6: 同じ置き場で続けて ----
scene "番号 5 で stopped（置き場は最初の - 0）"
new_repo
before=$(rcount)
run stopped 5 777
check "終了" "$RC" 0
check "mode.txt" "$(rmode)" stopped
check "mode-req.txt" "$(rreq)" "777 5"
check "commit が 1 つ増える" "$(rcount)" "$((before + 1))"
check "最後の行" "$LAST" "applied $(rcount) $(rhead)"
EP5=$(rcount)

scene "続けて番号 4 で normal（頼んだ順と動いた順が逆）"
before=$(rcount)
run normal 4 777
check "終了" "$RC" 3
check "最後の行" "$LAST" "superseded 5"
check "commit が増えない" "$(rcount)" "$before"
check "mode.txt" "$(rmode)" stopped

scene "番号 5 で stopped をもう一度（返事だけが失われた後の読み直し）"
before=$(rcount)
run stopped 5 777
check "終了" "$RC" 0
check "最後の行" "$LAST" "applied $(rcount) $(rhead)"
check "commit が増えない" "$(rcount)" "$before"
check "ep が置き場の commit の数" "${LAST#applied }" "$EP5 $(rhead)"

scene "番号 5 で normal（同じ番号で mode が違う）"
before=$(rcount)
run normal 5 777
check "終了" "$RC" 5
check "最後の行" "$LAST" "conflict 5 stopped"
check "何も書かない" "$(rcount)" "$before"

scene "番号 6 で stopped（値は同じ）"
before=$(rcount)
run stopped 6 777
check "終了" "$RC" 0
check "commit が 1 つ増える" "$(rcount)" "$((before + 1))"
check "ep が 1 つ増える" "$LAST" "applied $((EP5 + 1)) $(rhead)"
check "mode-req.txt" "$(rreq)" "777 6"

scene "2 つ目の写しが番号 8 の normal を入れた後に、1 つ目の写し（前の版）で番号 7 の stopped"
bput normal "777 8"
run stopped 7 777
check "終了" "$RC" 3
check "最後の行" "$LAST" "superseded 8"
check "mode.txt" "$(rmode)" normal

# ---- ここから場面ごとに新しい置き場 ----
scene "push が 1 回断られる（pre-receive が 1 回目だけ断る）"
new_repo
before=$(rcount)
touch "$CTL/reject_once"
run stopped 5 777
check "終了" "$RC" 0
check "push が 2 回" "$(cnt push)" 2
check "commit は 1 つだけ増える" "$(rcount)" "$((before + 1))"
check "最後の行" "$LAST" "applied $(rcount) $(rhead)"

scene "push は入ったが、返事が失敗になる"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { if [ "$1" -eq 1 ]; then shift; "$REAL_GIT" "$@"; exit 1; fi; }
EOF
run stopped 5 777
check "終了" "$RC" 0
check "最後の行" "$LAST" "applied $(rcount) $(rhead)"
check "commit は 1 つだけ増える" "$(rcount)" "$((before + 1))"
check "mode-req.txt" "$(rreq)" "777 5"

scene "push が 5 回とも断られる（pre-receive が毎回断る）"
new_repo
before=$(rcount)
touch "$CTL/reject_always"
run stopped 5 777
check "終了" "$RC" 1
check "最後の行" "$LAST" "not-applied 0"
check "commit が増えない" "$(rcount)" "$before"
check "fetch が 6 回" "$(cnt fetch)" 6
check "push が 5 回" "$(cnt push)" 5

scene "push が 5 回とも通信の失敗（行を出さずに終了 128）"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { exit 128; }
EOF
run stopped 5 777
check "終了" "$RC" 4
check "最後の行" "$LAST" "unknown"
check "commit が増えない" "$(rcount)" "$before"
check "fetch が 6 回" "$(cnt fetch)" 6

scene "1 回目の push だけ結果が分からず、2〜5 回目ははっきり断られる"
new_repo
before=$(rcount)
behavior <<EOF
on_push() { if [ "\$1" -eq 1 ]; then touch '$CTL/reject_always'; exit 128; fi; }
EOF
run stopped 5 777
check "終了" "$RC" 4
check "最後の行" "$LAST" "unknown"
check "push が 5 回" "$(cnt push)" 5
check "commit が増えない" "$(rcount)" "$before"

scene "fetch が 5 回とも失敗し、6 回目だけ読める"
new_repo
behavior <<'EOF'
on_fetch() { if [ "$1" -le 5 ]; then exit 1; fi; }
EOF
run stopped 5 777
check "終了" "$RC" 1
check "最後の行" "$LAST" "not-applied 0"
check "push は 0 回" "$(cnt push)" 0

scene "5 回目の push だけが入り、返事が失敗になる"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { if [ "$1" -le 4 ]; then exit 1; fi; shift; "$REAL_GIT" "$@"; exit 1; }
EOF
run stopped 5 777
check "終了" "$RC" 0
check "最後の行" "$LAST" "applied $(rcount) $(rhead)"
check "commit は 1 つだけ増える" "$(rcount)" "$((before + 1))"
check "fetch が 6 回" "$(cnt fetch)" 6

scene "最後の読み直しが読めない"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { exit 1; }
on_fetch() { if [ "$1" -eq 6 ]; then exit 1; fi; }
EOF
run stopped 5 777
check "終了" "$RC" 4
check "最後の行" "$LAST" "unknown"
check "commit が増えない" "$(rcount)" "$before"

scene "相手が成功を知らせない（[remote failure]）"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { printf '!\tHEAD:refs/heads/main\t[remote failure] (remote failed to report status)\n'; exit 1; }
EOF
run stopped 5 777
check "終了" "$RC" 4
check "最後の行" "$LAST" "unknown"
check "commit が増えない" "$(rcount)" "$before"

scene "早送りでない（1 回目の push の前に、2 つ目の写しが番号 9 の normal を入れる。依頼は番号 10 の stopped）"
new_repo
behavior <<EOF
on_push() {
  if [ "\$1" -eq 1 ]; then
    "$T/bput" normal "777 9"
    shift
    out="\$("\$REAL_GIT" "\$@")"; rc=\$?
    printf '%s\n' "\$out" > '$CTL/push1.out'
    printf '%s\n' "\$out"
    exit "\$rc"
  fi
}
EOF
run stopped 10 777
check "終了" "$RC" 0
check "1 回目は本物の [rejected]" "$(grep -c $'^!\tHEAD:refs/heads/main\t\\[rejected\\]' "$CTL/push1.out")" 1
check "push が 2 回" "$(cnt push)" 2
check "mode-req.txt" "$(rreq)" "777 10"
check "mode.txt" "$(rmode)" stopped

scene "本物の [rejected] が最後まで続く（push の前に毎回、2 つ目の写しが README を変える）"
new_repo
behavior <<EOF
on_push() {
  "$T/bput" normal "- 0" "line \$1"
  shift
  out="\$("\$REAL_GIT" "\$@")"; rc=\$?
  printf '%s\n' "\$out" >> '$CTL/push.out'
  printf '%s\n' "\$out"
  exit "\$rc"
}
EOF
run stopped 5 777
check "終了" "$RC" 1
check "最後の行" "$LAST" "not-applied 0"
check "5 回とも本物の [rejected]" "$(grep -c $'^!\tHEAD:refs/heads/main\t\\[rejected\\]' "$CTL/push.out")" 5
check "mode-req.txt は変わらない" "$(rreq)" "- 0"

scene "別の枝の行しか無い"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { printf '!\tHEAD:refs/heads/other\t[rejected] (non-fast-forward)\n'; exit 1; }
EOF
run stopped 5 777
check "終了" "$RC" 4
check "最後の行" "$LAST" "unknown"
check "commit が増えない" "$(rcount)" "$before"

scene "結果が分からずに終わり、やり直しではっきり断られ、その後に遅れて入る"
new_repo
before=$(rcount)
behavior <<'EOF'
on_push() { exit 128; }
EOF
ATT=1 run stopped 5 777
check "1 回目: 終了" "$RC" 4
check "1 回目: 最後の行" "$LAST" "unknown"
no_behavior
touch "$CTL/reject_always"
ATT=2 run stopped 5 777
check "2 回目: 終了" "$RC" 4
check "2 回目: 最後の行（not-applied にしない）" "$LAST" "unknown"
check "2 回目: commit が増えない" "$(rcount)" "$before"
rm -f "$CTL/reject_always"
bput stopped "777 5"
late=$(rcount)
ATT=3 run stopped 5 777
check "3 回目: 終了" "$RC" 0
check "3 回目: 最後の行" "$LAST" "applied $late $(rhead)"
check "3 回目: commit が増えない" "$(rcount)" "$late"

scene "古い依頼のやり直しが、後の依頼を上書きしない"
new_repo
touch "$CTL/reject_always"
ATT=1 run normal 10 777
check "番号 10: 終了" "$RC" 1
check "番号 10: 最後の行" "$LAST" "not-applied 0"
rm -f "$CTL/reject_always"
ATT=1 run stopped 11 777
check "番号 11: 終了" "$RC" 0
before=$(rcount)
ATT=2 run normal 10 777
check "番号 10 のやり直し: 終了" "$RC" 3
check "番号 10 のやり直し: 最後の行" "$LAST" "superseded 11"
check "commit が増えない" "$(rcount)" "$before"
check "mode.txt" "$(rmode)" stopped

scene "名札が違う（置き場が 888 3。番号 9・2・3 の stopped）"
new_repo
bput normal "888 3"
before=$(rcount)
for n in 9 2 3; do
  run stopped "$n" 777
  check "番号 $n: 終了" "$RC" 6
  check "番号 $n: 最後の行" "$LAST" "foreign 888 3"
done
check "push は 0 回" "$(cnt push)" 0
check "commit が増えない" "$(rcount)" "$before"

scene "読み直しで名札が違う物を読む（1 回目の push の前に 888 4 が入る）"
new_repo
behavior <<EOF
on_push() {
  if [ "\$1" -eq 1 ]; then
    "$T/bput" normal "888 4"
    shift
    out="\$("\$REAL_GIT" "\$@")"; rc=\$?
    printf '%s\n' "\$out" > '$CTL/push1.out'
    printf '%s\n' "\$out"
    exit "\$rc"
  fi
}
EOF
run stopped 10 777
check "終了" "$RC" 6
check "最後の行" "$LAST" "foreign 888 4"
check "1 回目は本物の [rejected]" "$(grep -c $'^!\tHEAD:refs/heads/main\t\\[rejected\\]' "$CTL/push1.out")" 1
check "push は 1 回" "$(cnt push)" 1
check "mode-req.txt は 888 4 のまま" "$(rreq)" "888 4"

scene "6 回目の読み直しで初めて名札が違う物を読む"
new_repo
before=$(rcount)
touch "$CTL/reject_always"
behavior <<EOF
on_fetch() {
  if [ "\$1" -eq 6 ]; then
    rm -f '$CTL/reject_always'
    "$T/bput" normal "888 4"
  fi
}
EOF
run stopped 10 777
check "終了" "$RC" 6
check "最後の行（not-applied にしない）" "$LAST" "foreign 888 4"
check "commit は 2 つ目の写しの 1 つだけ増える" "$(rcount)" "$((before + 1))"
check "push は 5 回" "$(cnt push)" 5

scene "途中の命令が失敗する（git checkout が終了 1）"
new_repo
before=$(rcount)
behavior <<'EOF'
on_checkout() { exit 1; }
EOF
run stopped 5 777
if [ "$RC" -ne 0 ]; then ok "0 でない終了（${RC}）"; else fail "終了が 0"; fi
if is_word_line "$LAST"; then fail "最後の行に状態の語がある（'$LAST'）"; else ok "最後の行に状態の語が無い"; fi
check "何も書かない" "$(rcount)" "$before"

scene "入力の誤り"
new_repo
before=$(rcount)
bad_input() { # bad_input <説明> <ATT の値か __none__> 引数...
  local what="$1" att="$2"
  shift 2
  ATT="$att" run "$@"
  check "$what: 終了" "$RC" 2
  if is_word_line "$LAST"; then fail "$what: 状態の語が出た"; fi
}
bad_input "mode=stop" 1 stop 5 777
bad_input "req=0" 1 stopped 0 777
bad_input "req=-1" 1 stopped -1 777
bad_input "req=1a" 1 stopped 1a 777
bad_input "tag が無い" 1 stopped 5
bad_input "tag=0" 1 stopped 5 0
bad_input "tag=x" 1 stopped 5 x
bad_input "tag=-" 1 stopped 5 -
bad_input "SWITCH_ATTEMPT が無い" __none__ stopped 5 777
bad_input "SWITCH_ATTEMPT=0" 0 stopped 5 777
bad_input "SWITCH_ATTEMPT=x" x stopped 5 777
check "何も書かない" "$(rcount)" "$before"
check "fetch も push もしない" "$(cnt fetch) $(cnt push)" "0 0"

scene "置き場のファイルが決まりの外"
bad_file() { # bad_file <説明> <mode.txt> <mode-req.txt>
  new_repo
  bput "$2" "$3"
  local b
  b=$(rcount)
  run stopped 5 777
  if [ "$RC" -ne 0 ]; then ok "$1: 失敗（${RC}）"; else fail "$1: 終了が 0"; fi
  if is_word_line "$LAST"; then fail "$1: 状態の語が出た（'$LAST'）"; fi
  check "$1: 何も書かない" "$(rcount)" "$b"
  check "$1: push しない" "$(cnt push)" 0
}
bad_file "mode-req.txt が x" normal "x"
bad_file "mode-req.txt が 5（名札が無い）" normal "5"
bad_file "mode-req.txt が - 3" normal "- 3"
bad_file "mode-req.txt が 777  5（空白 2 つ）" normal "777  5"
bad_file "mode.txt が stop" stop "777 3"

echo
echo "場面 ${CASES}・NG $FAILS"
if [ "$FAILS" -ne 0 ]; then exit 1; fi
exit 0
