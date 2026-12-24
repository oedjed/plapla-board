#!/usr/bin/env bash
# ops/tick.sh の手元の試験（通信しない）: bash ops/tick.test.sh
# gh と sleep を偽物に替え、頼んだ順と終わり方を見る。1 つでも違えば終了 1
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/tick.sh"
T="$(mktemp -d "${TMPDIR:-/tmp}/tick-test.XXXXXX")"
trap 'rm -r "$T"' EXIT

FAILS=0
CASES=0
ok() { echo "  ok: $*"; }
fail() { echo "  NG: $*"; FAILS=$((FAILS + 1)); }
check() { # check <説明> <実際> <期待>
  if [ "$2" = "$3" ]; then ok "$1"; else fail "$1（実際: '$2' 期待: '$3'）"; fi
}

# 偽の gh。GitHub の決まり（住所・ref・inputs）に合わない頼み方は断る
#   $CTL/runs.json … 一覧の返事／$CTL/fail.<list|tick|build> … はじめの何回を失敗させるか
#   $CTL/disabled … あれば、tick は無効（GitHub の断りの文を返す）
#   $CTL/asked … 受け付けた頼みを順に書く／$CTL/count.<…> … 呼ばれた回数／$CTL/waits … build が通るまでに待った回数
BIN="$T/bin"
mkdir -p "$BIN"
cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
set -uo pipefail
bump() { local n; n=$(( $(cat "$CTL/count.$1" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$CTL/count.$1"; [ "$n" -gt "$(cat "$CTL/fail.$1" 2>/dev/null || echo 0)" ]; }
[ "${1:-}" = "api" ] || { echo "fake gh: api だけ" >&2; exit 1; }
shift
method=GET; path=""; ref=""; lane=""; jqx=""; extra=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -X) method="$2"; shift 2 ;;
    -H) shift 2 ;;
    --jq) jqx="$2"; shift 2 ;;
    -f | -F)
      case "$2" in
        ref=*) ref="${2#ref=}" ;;
        'inputs[lane]='*) lane="${2#inputs\[lane\]=}" ;;
        return_run_details=true) ;;
        *) extra="$2" ;;
      esac
      shift 2 ;;
    *) path="$1"; shift ;;
  esac
done
emit() { if [ -n "$jqx" ]; then jq -r "$jqx"; else cat; fi; }
case "$method $path" in
  "GET repos/o/r/actions/workflows/tick.yml/runs?per_page="*)
    bump list || { echo "fake gh: HTTP 502" >&2; exit 1; }
    emit < "$CTL/runs.json" ;;
  "POST repos/o/r/actions/workflows/tick.yml/dispatches")
    bump tick || { echo "fake gh: HTTP 500" >&2; exit 1; }
    if [ -e "$CTL/disabled" ]; then echo "gh: Cannot trigger a 'workflow_dispatch' on a disabled workflow (HTTP 422)" >&2; exit 1; fi
    if [ "$ref" != main ] || [ -n "$extra" ] || { [ "$lane" != main ] && [ "$lane" != spare ]; }; then echo "bad tick ref=$ref lane=$lane $extra" >> "$CTL/asked"; exit 1; fi
    echo "tick $lane" >> "$CTL/asked"
    echo '{"workflow_run_id": 999}' | emit ;;
  "POST repos/o/r/actions/workflows/build.yml/dispatches")
    bump build || { echo "fake gh: HTTP 500" >&2; exit 1; }
    if [ "$ref" != main ] || [ -n "$extra" ] || [ -n "$lane" ]; then echo "bad build ref=$ref lane=$lane $extra" >> "$CTL/asked"; exit 1; fi
    echo "build" >> "$CTL/asked"
    cat "$CTL/slept" 2>/dev/null | wc -l | tr -d ' ' > "$CTL/waits"
    echo '{"workflow_run_id": 998}' | emit ;;
  *) echo "fake gh: 知らない頼み方 $method $path" >&2; echo "bad $method $path" >> "$CTL/asked"; exit 1 ;;
esac
GH
printf '#!/usr/bin/env bash\necho "$1" >> "$CTL/slept"\n' > "$BIN/sleep"
# 偽の date: date +%s だけ、偽の sleep で待った分を足した時刻を返す
cat > "$BIN/date" <<'DATE'
#!/usr/bin/env bash
[ "$*" = "+%s" ] || exec /bin/date "$@"
echo $(($(/bin/date +%s) + $(cat "$CTL/slept" 2>/dev/null | awk '{ s += $1 } END { print s + 0 }')))
DATE
chmod +x "$BIN/gh" "$BIN/sleep" "$BIN/date"

NOW="$(date +%s)"
SELF=500
MIN=60
utc() { jq -rn --argjson t "$1" '$t | todateiso8601'; } # 秒 → 2026-12-27T08:00:00Z の形
DAY="$(utc $((NOW + 24 * 60 * MIN)))"
UNTIL="$DAY" # 試しの期限。ふだんの場面では 1 日先

# 1 件の実行: one <番号> <名前> <状態> <何秒前に頼まれたか>
one() { printf '%s|%s|%s|%s' "$1" "$2" "$3" "$4"; }
scene() {
  CASES=$((CASES + 1))
  echo "[$CASES] $*"
  CTL="$T/s$CASES"
  export CTL
  mkdir -p "$CTL"
}
runs() {
  printf '%s\n' "$@" | jq -Rn --argjson now "$NOW" '
    [inputs | split("|") | {id: (.[0] | tonumber), display_title: .[1], status: .[2],
      conclusion: (if .[2] == "completed" then "success" else null end), created_at: ($now - (.[3] | tonumber) | todateiso8601)}]
    | {total_count: length, workflow_runs: .}' > "$CTL/runs.json"
}
run() { # run <組の名前…>  OUT・RC・ASKED・SLEPT を残す
  OUT="$(PATH="$BIN:$PATH" GITHUB_REPOSITORY=o/r GITHUB_RUN_ID="$SELF" GH_TOKEN=dummy TICK_UNTIL="$UNTIL" bash "$SCRIPT" "$@" 2>&1)"
  RC=$?
  ASKED="$(paste -sd, "$CTL/asked" 2>/dev/null)"
}
calls() { cat "$CTL/count.$1" 2>/dev/null || echo 0; }
slept() { cat "$CTL/slept" 2>/dev/null | awk '{ s += $1 } END { print s + 0 }'; }

# ---- ふだん ----
scene "main が 29 分待って起きた: 次の main と build を頼む"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,build"
check "終わり方" "$RC" 0

scene "spare が起きた: 次の spare だけを頼む（build は頼まない）"
runs "$(one $SELF 'tick spare' in_progress $((29 * MIN)))" "$(one 490 'tick main' waiting $((14 * MIN)))"
run spare
check "頼んだ物" "$ASKED" "tick spare"
check "終わり方" "$RC" 0

# ---- 待ち時間の設定が外れた時（休みなく回り続けない） ----
scene "頼まれて 10 秒で起きた: 何も頼まずに失敗"
runs "$(one $SELF 'tick main' in_progress 10)" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" ""
check "終わり方" "$RC" 1

scene "24 分で起きた: まだ早いので頼まない"
runs "$(one $SELF 'tick main' in_progress $((24 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" ""
check "終わり方" "$RC" 1

scene "26 分で起きた: 待ったとみて頼む"
runs "$(one $SELF 'tick main' in_progress $((26 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,build"

# ---- 同じ組が 2 本になった時は 1 本に戻る ----
scene "自分より新しい main が待っている: 次の自分は頼まず、build だけ"
runs "$(one 510 'tick main' waiting $((5 * MIN)))" "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" "build"
check "終わり方" "$RC" 0

scene "自分より新しい main は取り消されている: 次の自分を頼む"
runs "$(one 510 'tick main' completed $((5 * MIN)))" "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,build"

scene "自分より古い main がまだ待っている: 新しい自分が続ける"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 480 'tick main' waiting $((31 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,build"

# ---- 片方が止まった時は、もう片方が起こす ----
scene "spare が居ない: main が spare を起こす"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' completed $((44 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,tick spare,build"
check "終わり方" "$RC" 0

scene "main が居ない: spare が main を起こし、build もすぐ頼む"
runs "$(one $SELF 'tick spare' in_progress $((29 * MIN)))" "$(one 490 'tick main' completed $((44 * MIN)))"
run spare
check "頼んだ物" "$ASKED" "tick main,tick spare,build"
check "終わり方" "$RC" 0

scene "main が 41 分前から待ちのまま（固まった）: 居ないのと同じに扱う"
runs "$(one $SELF 'tick spare' in_progress $((29 * MIN)))" "$(one 490 'tick main' waiting $((41 * MIN)))"
run spare
check "頼んだ物" "$ASKED" "tick main,tick spare,build"

scene "main が 39 分前から順番待ち（遅れているだけ）: 起こさない"
runs "$(one $SELF 'tick spare' in_progress $((29 * MIN)))" "$(one 490 'tick main' queued $((39 * MIN)))"
run spare
check "頼んだ物" "$ASKED" "tick spare"

scene "知らない名前の実行は、どちらの組にも数えない"
runs "$(one 510 'tick' waiting $((5 * MIN)))" "$(one 511 'tick mainx' waiting $((5 * MIN)))" "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,tick spare,build"

# ---- 増え続けない ----
scene "自分の名前が想定と違う（run-name が効いていない）: 組を数えられないので頼まない"
runs "$(one $SELF 'tick' in_progress $((29 * MIN)))" "$(one 490 'tick' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" ""
check "終わり方" "$RC" 1

scene "40 分の間に 11 本生まれている: 増え続けているとみて、時計は頼まず build だけ"
many=("$(one $SELF 'tick main' in_progress $((29 * MIN)))")
for i in 1 2 3 4 5 6 7 8 9 10; do many+=("$(one $((480 + i)) 'tick main' completed $((39 * MIN)))"); done
runs "${many[@]}"
run main
check "頼んだ物" "$ASKED" "build"
check "終わり方" "$RC" 1

scene "40 分の間に 10 本: ふだんどおり"
runs "${many[@]:0:10}"
run main
check "頼んだ物" "$ASKED" "tick main,tick spare,build"
check "終わり方" "$RC" 0

scene "40 分より前に生まれた実行が 48 本ある（一覧はいつも過去の分で埋まっている）: ふだんどおり"
many=("$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))")
for i in $(seq 1 48); do many+=("$(one $((400 + i)) 'tick main' completed $(((41 + 15 * i) * MIN)))"); done
runs "${many[@]}"
run main
check "頼んだ物" "$ASKED" "tick main,build"
check "終わり方" "$RC" 0

# ---- 両方とも止まった時は、GitHub の定期の実行（revive）が起こす ----
scene "revive: 両方とも居ない（始める時・両方とも止まった時）→ 両方と build をすぐ頼む"
runs "$(one $SELF 'tick revive' in_progress 10)" "$(one 490 'tick main' completed $((200 * MIN)))"
run revive
check "頼んだ物" "$ASKED" "tick main,tick spare,build"
check "終わり方" "$RC" 0

scene "revive: 両方とも居る → 何も頼まない"
runs "$(one $SELF 'tick revive' in_progress 10)" "$(one 490 'tick main' waiting $((14 * MIN)))" "$(one 491 'tick spare' waiting $((13 * MIN)))"
run revive
check "頼んだ物" "$ASKED" ""
check "終わり方" "$RC" 0

scene "revive: main だけ居ない → main と build"
runs "$(one $SELF 'tick revive' in_progress 10)" "$(one 491 'tick spare' waiting $((13 * MIN)))"
run revive
check "頼んだ物" "$ASKED" "tick main,build"

scene "revive: spare だけ居ない → spare だけ（build は main が頼む）"
runs "$(one $SELF 'tick revive' in_progress 10)" "$(one 490 'tick main' waiting $((14 * MIN)))"
run revive
check "頼んだ物" "$ASKED" "tick spare"

# ---- 通信の失敗 ----
scene "一覧が 2 回失敗して 3 回目で読めた: ふだんどおり"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
echo 2 > "$CTL/fail.list"
run main
check "頼んだ物" "$ASKED" "tick main,build"
check "一覧を読んだ回数" "$(calls list)" 3
check "終わり方" "$RC" 0

scene "一覧が読めないまま: 10 回・合わせて約 85 分やり直してから、何も頼まずに失敗"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
echo 99 > "$CTL/fail.list"
run main
check "頼んだ物" "$ASKED" ""
check "一覧を読んだ回数" "$(calls list)" 10
check "待った秒の合計" "$(slept)" 5110
check "終わり方" "$RC" 1

scene "一覧の形が違う: やり直さずに、何も頼まず失敗"
echo '{"message": "Server Error"}' > "$CTL/runs.json"
run main
check "頼んだ物" "$ASKED" ""
check "一覧を読んだ回数" "$(calls list)" 1
check "終わり方" "$RC" 1

scene "自分が一覧に居ない: 待ったかを確かめられないので、やり直さずに頼まない"
runs "$(one 490 'tick spare' waiting $((14 * MIN)))"
run main
check "頼んだ物" "$ASKED" ""
check "一覧を読んだ回数" "$(calls list)" 1
check "終わり方" "$RC" 1

scene "次の main も spare も頼めないまま: build は待たずに頼み、合わせて約 85 分で失敗にする"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
echo 99 > "$CTL/fail.tick"
run main
check "頼んだ物" "$ASKED" "build"
check "build を頼むまでに待った回数" "$(cat "$CTL/waits")" 0
check "時計を頼んだ回数（2 つ × 10 回）" "$(calls tick)" 20
check "build を頼んだ回数" "$(calls build)" 1
check "待った秒の合計" "$(slept)" 5110
check "終わり方" "$RC" 1

scene "3 つのうち 1 つだけ 1 回断られた: その 1 つだけを頼み直す"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
echo 1 > "$CTL/fail.tick"
run main
check "頼んだ物" "$ASKED" "tick spare,build,tick main"
check "待った秒の合計" "$(slept)" 10
check "終わり方" "$RC" 0

scene "時計が無効にされている: やり直さずに、build だけ頼んで終わる"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
touch "$CTL/disabled"
run main
check "頼んだ物" "$ASKED" "build"
check "時計を頼んだ回数" "$(calls tick)" 1
check "待った秒の合計" "$(slept)" 0
check "終わり方" "$RC" 1

scene "時計が無効にされていて、spare が先に起きた: build は、まだ待っている main に任せて終わる"
runs "$(one $SELF 'tick spare' in_progress $((29 * MIN)))" "$(one 490 'tick main' waiting $((14 * MIN)))"
touch "$CTL/disabled"
run spare
check "頼んだ物" "$ASKED" ""
check "時計を頼んだ回数" "$(calls tick)" 1
check "待った秒の合計" "$(slept)" 0
check "終わり方" "$RC" 1

scene "build を 1 回断られて 2 回目で入った"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
echo 1 > "$CTL/fail.build"
run main
check "頼んだ物" "$ASKED" "tick main,build"
check "頼んだ回数" "$(calls build)" 2
check "終わり方" "$RC" 0

# ---- 試しの期限（TICK_UNTIL）: 過ぎたら、だれも止めなくても時計が終わる ----
scene "期限の 1 分前に起きた main: ふだんどおり"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
UNTIL="$(utc $((NOW + MIN)))"
run main
check "頼んだ物" "$ASKED" "tick main,build"
check "終わり方" "$RC" 0

scene "始めた直後の revive（期限は 48 時間 10 分先）: ふだんどおり"
runs "$(one $SELF 'tick revive' in_progress 20)"
UNTIL="$(utc $((NOW + (48 * 60 + 10) * MIN)))"
run revive
check "頼んだ物" "$ASKED" "tick main,tick spare,build"
check "終わり方" "$RC" 0

for lane in main spare revive; do
  scene "期限を過ぎて起きた $lane: 一覧も読まず、何も頼まず、成功で終わる"
  runs "$(one $SELF "tick $lane" in_progress $((29 * MIN)))"
  UNTIL="$(utc $((NOW - 1)))"
  run "$lane"
  check "頼んだ物" "$ASKED" ""
  check "一覧を読んだ回数" "$(calls list)" 0
  check "終わり方" "$RC" 0
done

for bad in "" 未定 "2026-12-27 08:00" 2026-12-27T08:00:00+09:00 "$(utc $((NOW + 50 * 60 * MIN)))"; do
  scene "期限が無い・書き方が違う・49 時間より先（${bad}）: 何も頼まずに失敗"
  runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
  UNTIL="$bad"
  run main
  check "頼んだ物" "$ASKED" ""
  check "一覧を読んだ回数" "$(calls list)" 0
  check "終わり方" "$RC" 1
done

scene "期限の 100 秒前に起きて、断られ続けた: 期限を過ぎたら、もう頼まない"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
UNTIL="$(utc $((NOW + 100)))"
echo 4 > "$CTL/fail.tick"
echo 4 > "$CTL/fail.build"
run main
check "頼んだ物" "$ASKED" ""
check "build を頼んだ回数（0・10・30・70 秒）" "$(calls build)" 4
check "終わり方" "$RC" 0

scene "期限の 100 秒前に起きて、一覧が読めた時には期限を過ぎていた: 何も頼まない"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))" "$(one 490 'tick spare' waiting $((14 * MIN)))"
UNTIL="$(utc $((NOW + 100)))"
echo 4 > "$CTL/fail.list"
run main
check "頼んだ物" "$ASKED" ""
check "一覧を読んだ回数" "$(calls list)" 5
check "終わり方" "$RC" 0
UNTIL="$DAY"

# ---- 使い方の誤り ----
scene "組の名前が違う・無い: 一度も呼ばずに終了 2"
runs "$(one $SELF 'tick main' in_progress $((29 * MIN)))"
run other
check "終わり方（違う名前）" "$RC" 2
run
check "終わり方（名前なし）" "$RC" 2
check "一覧を読んだ回数" "$(calls list)" 0
check "頼んだ物" "$ASKED" ""

echo
if [ "$FAILS" -eq 0 ]; then echo "全部の場面が合格（${CASES}）"; else echo "NG が ${FAILS} 件"; exit 1; fi
