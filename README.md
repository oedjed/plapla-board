# plapla-board

VRChat のワールドに置く「プラプラ掲示板」に配るデータの置き場です。VRC PLAPLA（https://www.vrc-plapla.com）で公開中のイベントの一覧を、決まった形の JSON と絵にして GitHub Pages で配ります。

- 画像（チラシ）は、出してよいと同意をいただいた物だけを載せます。
- 壁に貼るポスター（`v1/poster-ja.png`・1024×1448）は、今日のイベントの一覧です。公開のデータ（`feed.json`）だけから、毎回描き直します。
- 連絡・取り下げの申し出は、本家のお問い合わせ（https://www.vrc-plapla.com/contact）へお願いします。
- 動かし方と止め方: 下の「動かし方・止め方」を見てください。
- 使い方の決まり（LICENSE）は、まだ置いていません。
- 書体のファイル（`feed/fonts/`）と、数字・ロゴの線の形の元の書体は、SIL Open Font License 1.1 です（`feed/fonts/OFL-*.txt`）。

## 動かし方・止め方

ふだんは `build.yml` が動き、main の `mode.txt` のとおりの物を Pages に出します。定期の実行は 30 分ごとの設定ですが、GitHub の都合で 1 日 4〜5 回しか来ません。約 30 分おきに `build.yml` を動かす時計 `tick.yml` を試しています（下）。`mode.txt` が `normal` ならふだんのデータ、`stopped` なら止めた時の物（回が空・`disabled: true`）です。

- **手で 1 回動かす**: Actions → build → Run workflow（`first_run` は false のまま）。
- **時計（`tick.yml`・試し）**: `tick.yml` の `TICK_UNTIL` に書いた時刻（UTC）まで動き、過ぎると自分で終わります。環境 `tick` の待ち時間（30 分）を待って起きた実行が、`build.yml` と次の自分を頼んで続きます。待つ間は機械を使いません。`main` と、`main` が止まったら起こす `spare` の 2 つが回ります。
  - 始める: `TICK_UNTIL` を、これから 49 時間以内の時刻にして main に入れ、Actions → tick → Run workflow（`lane` は `revive` のまま）。main に入れた後は、押さなくても、次の定期の実行が始めます。
  - 時計だけを止める: Actions → tick → Disable workflow。待っている 2 つの実行は、起きた時に次の自分を頼めないので、赤（失敗）で終わります。その間に `build.yml` が 1 回か 2 回だけ動きます（すぐ止めたい時は、その 2 つを Cancel workflow）。もう一度使う時は Enable workflow の後、「始める」と同じ。
  - 両方とも止まった時は、定期の実行（`revive`）が起こします（数時間かかる事があります）。
  - 環境 `tick` の待ち時間を消さない。消えると、時計は「待ち時間が効いていない」と出して、何も頼まずに止まります。
- **止める**: Actions → set-mode → Run workflow で `mode` に `stopped` を選ぶ（GitHub のスマホの画面からもできます）。`set-mode.yml` が main の `mode.txt` を書き換え、`stop.yml` を動かし、Pages に止めた物が出たのを確かめるまでが 1 回の切り替えです。
- **再開する**: 同じく `set-mode.yml` で `normal` を選ぶ。`build.yml` が「控えがありません」で失敗した時は、下の「初回の控え」を見る。一度も初回が成功していなければ `build.yml` を `first_run=true` で動かす。前に初回が成功しているのに `state` の枝が無い時は、作り直さずに止めて調べる。
- **初回の控え**: 初回（`first_run=true`）が成功した日は **2026-12-15**。
- **main と `state` を守る決まり（ruleset `protect-branches`）を外さない**。外すと、`ep` が戻ったり、席の控えが前の版に戻って、空けた席の 48 時間の守りを失ったりします。決まりは、前の版の `state.json` を新しい commit として書き戻す事までは止めません。手で直す時も前の版を書き戻さず、`gen` は上げるだけにする。
- **`set-mode.yml` が赤い時は、出た文で分ける**:
  - 「後の依頼に置き換えられた」「後の依頼が先に入った」: やり直さない（後の依頼が効いている）。
  - 「異常」（名札が違う時も）・「前の `set-mode.yml` の依頼」: やり直さずに調べる（運営に報告）。
  - ほかの赤（入っていない・入ったか分からない・途中で止まった・切り替えは入った・公開の実行が失敗した・公開を確かめられない）: **新しく依頼せず、その実行をやり直す**（画面の「Re-run all jobs」か `gh run rerun <実行の id>`。依頼の番号〔run number〕ではない）。理由が分かれば先に直す。やり直しでは依頼の番号と mode が変わらないので、その時の main の番号で決め直し、後に頼まれた依頼を上書きしない。新しく依頼し直すと新しい番号が付き、まだ待っている後の止める依頼より大きくなって、止めるを上書きしうる。
  - やり直せるのは、最初の実行から 30 日まで・50 回まで。30 日を過ぎた時は、今の main の `mode.txt` を見て、新しい判断として新しく依頼する。定期の実行も `mode.txt` のとおりの物を出す。
- **`set-mode.yml` の名前を変えない・消して足し直さない**（直す時は同じファイルを書き換える。書き換えでは workflow の id も依頼の番号も変わらない）。作り直しの手順は決めていません。誤って名前を変えた・消して足し直した時は、新しい workflow の依頼は名札の違いで「異常」と出して止まり、何も書きません（止める依頼も自動では効かない）。すぐ運営に報告し、直し方はその時に手順を設計してレビューを受けてから行う。
- **`stop.yml` が失敗した時**: もう一度流す（新しい実行。作ってから 20 分を超えた物は、やり直しでは出ない）。
- **止めた時のポスター（「お休み中」の絵）を作り直す**: `npm run make-stopped -- poster`。`stopped/poster-ja.png` と、`stopped/SHA256SUMS` のその行だけが替わる。
- **知らせを出す**: `feed/control.json` の `notice` に文を書いて main に入れる。
- **古い板を使えなくする**: `feed/control.json` の `stop_below` を上げる。
- **公開の workflow（`build.yml`・`stop.yml`）は、やり直し（re-run）では出しません**（門番が止める）。`set-mode.yml` は、赤い時にやり直して直す（上）。
- **定期が自動で止まった時**（しばらく動きが無いと GitHub が止める事があります）: Actions → build → Enable workflow。tick も同じように有効にして、「始める」をする。

---

This repository holds the data for the "PLAPLA board", a board placed in VRChat worlds. It turns the public event list of VRC PLAPLA (https://www.vrc-plapla.com) into fixed-format JSON and images served from GitHub Pages.

- Flyer images are shown only with the permission of their owners.
- The wall poster (`v1/poster-ja.png`, 1024×1448, in Japanese) lists today's events. It is redrawn from the public data (`feed.json`) on every update.
- For contact or removal requests, please use the contact form of VRC PLAPLA (https://www.vrc-plapla.com/contact).
- How to run and stop: see "動かし方・止め方" above (in Japanese). In short, use the `set-mode` workflow with `stopped` to stop and `normal` to resume; re-run a failed `set-mode` run instead of starting a new one.
- To redraw the poster shown while the board is stopped, run `npm run make-stopped -- poster`.
- No LICENSE file has been added yet.
- The font files in `feed/fonts/`, and the typefaces behind the digit and logo outlines, are licensed under the SIL Open Font License 1.1 (`feed/fonts/OFL-*.txt`).
