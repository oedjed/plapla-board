#!/usr/bin/env bash
# 30 分ごとの時計の 1 回分（tick.yml から動く）: tick.sh <main|spare|revive>
#   どれも、居ない組（main・spare）を頼む。自分の組は、自分より新しい物が居なければ頼む（＝次の自分）
#   build.yml を頼むのは、main の時と、main が居なかった時
# 終了: 0=頼めた／1=頼めない物があった・待ち時間が効いていない・増えすぎている／2=使い方の誤り
# 必要な物: GITHUB_REPOSITORY・GITHUB_RUN_ID・GH_TOKEN（actions: write）
# TICK_UNTIL: 試しの期限（UTC・例 2026-12-27T08:00:00Z）。過ぎたら何も頼まずに 0 で終わる＝だれも止めなくても時計が止まる
#   無い・書き方が違う・49 時間より先（書き間違い）の時は、何も頼まずに 1 で終わる
set -uo pipefail

LANE="${1:-}"
case "$LANE" in
  main | spare | revive) ;;
  *) echo "使い方: tick.sh <main|spare|revive>"; exit 2 ;;
esac

LONGEST=176400 # 49 時間。試しは 48 時間なので、これより先の期限は書き間違いとみなす
if ! END="$(jq -rn --arg until "${TICK_UNTIL:-}" '$until | fromdateiso8601')"; then
  echo "期限（TICK_UNTIL）が無いか、書き方が違う。何も頼まない"
  exit 1
fi
over() { [ "$(date +%s)" -ge "$END" ]; }
if over; then echo "期限（${TICK_UNTIL}）を過ぎたので、時計を終える"; exit 0; fi
if [ $((END - $(date +%s))) -gt "$LONGEST" ]; then echo "期限（${TICK_UNTIL}）が 49 時間より先。何も頼まない"; exit 1; fi

EARLY=1500 # 25 分より早く起きたら、待ち時間が効いていない（休みなく回り続けないように止める）
STALE=2400 # 40 分たっても終わらない実行は、固まったとみなす
LIMIT=10   # 40 分の間に生まれた時計の実行がこれより多ければ、増え続けているとみなす（ふだんは 5 本まで）

try() { # 10 回まで。あける時間は 10・20・40…と倍にする（合わせて約 85 分。GitHub の受け口が 1 時間ほど止まっても、続きを頼めるように）
  local n=1 gap=10
  until "$@"; do
    if [ "$n" -ge 10 ]; then return 1; fi
    sleep "$gap"
    n=$((n + 1))
    gap=$((gap * 2))
  done
}

fetch() {
  LIST="$(gh api -H 'X-GitHub-Api-Version: 2022-11-28' "repos/$GITHUB_REPOSITORY/actions/workflows/tick.yml/runs?per_page=50")"
}

ask() { # ask <仕事のファイル> [<組>]  0=頼めた／1=断られた／2=その仕事が無効にされている（やり直しても通らない）
  local in=() err
  if [ -n "${2:-}" ]; then in=(-f "inputs[lane]=$2"); fi
  if err="$(gh api -X POST -H 'X-GitHub-Api-Version: 2022-11-28' \
    "repos/$GITHUB_REPOSITORY/actions/workflows/$1/dispatches" -f ref=main ${in[@]+"${in[@]}"} 2>&1 > /dev/null)"; then return 0; fi
  echo "$err"
  case "$err" in *"disabled workflow"*) return 2 ;; *) return 1 ;; esac
}

BAD=0
TODO=() # これから頼む物（「仕事のファイル 組」）
need() {
  if [ "$1" = tick.yml ] && [ "$BORN" -gt "$LIMIT" ]; then echo "増えすぎているので頼まない: $*"; BAD=1; return; fi
  TODO+=("$*")
}

# 残っている物を 1 回ずつ頼み、断られた物だけを残す。残りが無ければ 0
# （1 つずつ最後までやり直すと、時計を頼めない間、build が 85 分も後回しになる）
send() {
  local one left=()
  # 頼み直しを待つ間に期限を過ぎる事がある
  if over; then echo "期限（${TICK_UNTIL}）を過ぎたので頼まない: ${TODO[*]-}"; TODO=(); return 0; fi
  for one in ${TODO[@]+"${TODO[@]}"}; do
    # shellcheck disable=SC2086  # 「仕事のファイル」と「組」の 2 つの語に分けて渡す
    ask $one
    case $? in
      0) echo "頼んだ: $one" ;;
      2) echo "無効にされているので頼まない: $one"; BAD=1 ;;
      *) left+=("$one") ;;
    esac
  done
  TODO=(${left[@]+"${left[@]}"})
  [ "${#TODO[@]}" -eq 0 ]
}

if ! try fetch; then echo "実行の一覧を読めない。何も頼まない"; exit 1; fi

# 一覧から「自分が待った秒・居る main の数・居る spare の数・40 分の間に生まれた数」を読む
# 自分が居ない・自分の名前が「tick <組>」でない時は失敗にする（組を数えられないため）
if ! STATE="$(jq -r --argjson self "$GITHUB_RUN_ID" --argjson stale "$STALE" --arg lane "$LANE" '
  def age: now - (.created_at | fromdateiso8601);
  .workflow_runs as $r
  | ([$r[] | select(.id == $self and .display_title == "tick " + $lane)] | first | age | floor) as $waited
  | def alive($l): [$r[] | select(.display_title == "tick " + $l and .status != "completed" and age < $stale)
      | select($l != $lane or .id > $self)] | length;
  [$waited, alive("main"), alive("spare"), ([$r[] | select(age < $stale)] | length)] | join(" ")' <<< "$LIST")"; then
  echo "一覧に自分が居ない（か、形が違う）。何も頼まない"
  exit 1
fi
read -r WAITED MAIN SPARE BORN <<< "$STATE"
echo "tick: lane=$LANE waited=${WAITED}s main=$MAIN spare=$SPARE born=$BORN"
if [ "$LANE" != revive ] && [ "$WAITED" -lt "$EARLY" ]; then
  echo "待ち時間が効いていない（環境 tick の設定を見る）。何も頼まない"
  exit 1
fi

if [ "$MAIN" -eq 0 ]; then need tick.yml main; fi
if [ "$SPARE" -eq 0 ]; then need tick.yml spare; fi
if [ "$LANE" = main ] || [ "$MAIN" -eq 0 ]; then need build.yml; fi
if ! try send; then echo "頼めなかった: ${TODO[*]}"; BAD=1; fi
exit "$BAD"
