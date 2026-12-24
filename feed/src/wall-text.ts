// 壁のポスターの題名: 整える・切る・2 行に割る（通信も機械の時計も使わない）
import { hasGlyph, textWidth } from "./wall-font";

// 書体に無い字は、似た普通の字に替えるか落とす（「□」の絵を出さない）
export function cleanTitle(title: string): string {
  let out = "";
  for (const ch of title.normalize("NFC")) {
    const c = ch === "～" ? "〜" : /\s/u.test(ch) ? " " : ch;
    if (hasGlyph(c)) {
      out += c;
      continue;
    }
    const plain = c.normalize("NFKC");   // 𝐃 → D
    if ([...plain].every(hasGlyph)) out += plain;
    else out += [...c.normalize("NFD")].filter(hasGlyph).join("");   // Ē → E。残る字が無ければ落とす（絵文字）
  }
  return out.replace(/\p{M}/gu, "").replace(/ +/g, " ").trim();   // 前の字と 1 字にまとまらなかった記号（アクセントなど）は落とす
}

// max に入らなければ「…」で切る
export function cutText(s: string, size: number, max: number): string {
  if (textWidth(s, size) <= max) return s;
  const chars = [...s];
  const cut = (): string => chars.join("").trimEnd() + "…";
  while (chars.length > 0 && textWidth(cut(), size) > max) chars.pop();
  return cut();
}

// 途中で切らないまとまり: かたかなの続き・英数字の続き。始めの括弧は後ろの字へ、終わりの括弧と句読点は前の字へ付ける
const PIECE_RE = /[\u30a0-\u30ff]+|[^\s\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]+|\s+|./gu;
const OPENING_RE = /[「『【（(［]$/u;
const CLOSING_RE = /^[」』】）)］、。・！？!?〜ー…]/u;
function pieces(s: string): string[] {
  const out: string[] = [];
  for (const p of s.match(PIECE_RE) ?? []) {
    const last = out[out.length - 1];
    if (last !== undefined && !/\s$/u.test(last) && (OPENING_RE.test(last) || CLOSING_RE.test(p))) out[out.length - 1] += p;
    else out.push(p);
  }
  return out;
}

function kindOf(ch: string): "カ" | "あ" | "漢" | "A" {
  if (/[\u30a0-\u30ff]/u.test(ch)) return "カ";
  if (/[\u3040-\u309f]/u.test(ch)) return "あ";
  if (/[\u4e00-\u9fff]/u.test(ch)) return "漢";
  return "A";
}

// 切れ目の良さ: 0 空白・1 括弧の境・2 字の種類の境（ひらがなの前は除く）・3 そのほか
type Rank = 0 | 1 | 2 | 3;
function rankOf(before: string, after: string): Rank {
  if (/\s$/u.test(before) || /^\s/u.test(after)) return 0;
  const last = [...before].at(-1) ?? "";
  const first = [...after][0] ?? "";
  if (CLOSING_RE.test(last) || OPENING_RE.test(first)) return 1;
  return kindOf(last) !== kindOf(first) && kindOf(first) !== "あ" ? 2 : 3;
}

export type Wrapped = { lines: string[]; fits: boolean; rank: Rank };

// 2 行までに割る。切れ目の良い所を選び、同じ良さなら 2 行の長さが近い方。どこで割っても入らなければ 2 行目を「…」で切る（fits が偽）
export function wrapTitle(s: string, size: number, max: number): Wrapped {
  if (textWidth(s, size) <= max) return { lines: [s], fits: true, rank: 0 };
  const ps = pieces(s);
  let best: { score: number; rank: Rank; lines: string[] } | null = null;
  for (let i = 1; i < ps.length; i++) {
    const a = ps.slice(0, i).join("").trimEnd();
    const b = ps.slice(i).join("").trimStart();
    if (a === "" || b === "") continue;
    const wa = textWidth(a, size);
    const wb = textWidth(b, size);
    if (wa > max || wb > max) continue;
    const rank = rankOf(ps[i - 1], ps[i]);
    const score = rank * max + Math.abs(wa - wb);
    if (best === null || score < best.score) best = { score, rank, lines: [a, b] };
  }
  if (best !== null) return { lines: best.lines, fits: true, rank: best.rank };
  let first = "";
  let i = 0;
  while (i < ps.length && textWidth((first + ps[i]).trimEnd(), size) <= max) first += ps[i++];
  if (first === "") return { lines: [cutText(s, size, max)], fits: false, rank: 3 };
  return { lines: [first.trimEnd(), cutText(ps.slice(i).join("").trim(), size, max)], fits: false, rank: 3 };
}
