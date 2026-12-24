// 壁のポスターの SVG を組む（今日のイベント・お休み中）。通信も機械の時計も使わない
import { WALL_H as H, WALL_W as W } from "./config";
import { JA_FAMILY, textWidth } from "./wall-font";
import { clockText, dateParts, endText, type WallDay, type WallGenre, type WallModel, type WallRow } from "./wall-model";
import { DIGIT_EM, DIGITS, LOGO } from "./wall-shapes";
import { cutText, wrapTitle, type Wrapped } from "./wall-text";

// ---- 大きさ・色（本家のサイトと同じ色） ----
const M = 44;                 // 左右の余白
const INNER = W - M * 2;      // 936
const INK0 = "#07080D";
const INK1 = "#0D0F17";
const INK2 = "#141724";
const INK3 = "#1B1F2E";
const RULE = "#222636";
const RULE2 = "#30364A";
const FG = "#F2F3F8";
const FG2 = "#B1B6C8";
const FG3 = "#868CA2";
const PINK = "#FF3E9A";
const YELLOW = "#FFE066";
const SUNDAY = "#FF8F8A";
const SATURDAY = "#8FC7FF";
const GENRE: Record<number, string> = {
  1: "#FF8A3D", 2: "#3DF5B0", 3: "#FF5A52", 4: "#FFB547", 5: "#4CC9F0",
  6: "#FF3E9A", 7: "#A77BFF", 8: "#FFE066", 9: "#93A5C2", 10: "#EEF0FF",
};
const NO_GENRE = 9;           // ジャンルの無い回の帯の色（その他）
const BOLD = 0.036;           // 太く見せる時の輪郭の太さ（字の大きさに対する割合）

// ---- 描く部品 ----
type Align = "end" | "middle";
type Weight = keyof typeof DIGITS;

const esc = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// a を p の割合で b に混ぜた色
function mix(a: string, b: string, p: number): string {
  const part = (i: number): string => {
    const v = parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p);
    return Math.round(v).toString(16).padStart(2, "0");
  };
  return `#${part(1)}${part(3)}${part(5)}`;
}

// 日本語の字。書体は 400 だけなので、bold は同じ色の輪郭で太く見せる
function ja(x: number, y: number, size: number, fill: string, s: string, o: { bold?: number; align?: Align } = {}): string {
  const { bold = 0, align } = o;
  const outline = bold > 0 ? ` stroke="${fill}" stroke-width="${(size * bold).toFixed(2)}" stroke-linejoin="round"` : "";
  const anchor = align === undefined ? "" : ` text-anchor="${align}"`;
  return `<text x="${x}" y="${y}" font-family="${JA_FAMILY}" font-size="${size}" fill="${fill}"${outline}${anchor} xml:space="preserve">${esc(s)}</text>`;
}

// 数字と / : は線の形で、ほかの字（「〜」「翌」）は日本語の書体で描く
const numRuns = (s: string): string[] => s.match(/[\d/:]+|[^\d/:]+/g) ?? [];
const isDigits = (run: string): boolean => /^[\d/:]/.test(run);
function digitsWidth(run: string, size: number, weight: Weight): number {
  return [...run].reduce((sum, ch) => sum + DIGITS[weight][ch].w, 0) * (size / DIGIT_EM);
}
function numWidth(s: string, size: number, weight: Weight = 800): number {
  return numRuns(s).reduce((sum, run) => sum + (isDigits(run) ? digitsWidth(run, size, weight) : textWidth(run, size)), 0);
}
function digitsPath(x: number, y: number, size: number, run: string, weight: Weight): string {
  const k = size / DIGIT_EM;
  let left = x;
  let d = "";
  for (const ch of run) {
    const from = left;
    d += DIGITS[weight][ch].d.replace(/(-?\d+) (-?\d+)/g, (_, px, py) => `${(from + Number(px) * k).toFixed(2)} ${(y + Number(py) * k).toFixed(2)}`);
    left += DIGITS[weight][ch].w * k;
  }
  return d;
}
function num(x: number, y: number, size: number, fill: string, s: string, o: { weight?: Weight; align?: "end" } = {}): string {
  const { weight = 800, align } = o;
  let left = align === "end" ? x - numWidth(s, size, weight) : x;
  let out = "";
  for (const run of numRuns(s)) {
    out += isDigits(run) ? `<path d="${digitsPath(left, y, size, run, weight)}" fill="${fill}"/>` : ja(left, y, size, fill, run);
    left += numWidth(run, size, weight);
  }
  return out;
}

const rule = (x1: number, x2: number, y: number, color: string): string => `<path d="M${x1} ${y.toFixed(1)}H${x2}" stroke="${color}" stroke-width="2"/>`;
const card = (y: number, h: number, fill: string): string =>
  `<rect x="${M}" y="${y}" width="${INNER}" height="${h}" rx="18" fill="${fill}" stroke="${RULE2}" stroke-width="2.5"/>`;
const logo = (x: number, y: number, size: number, fill: string): string =>
  `<path transform="translate(${x} ${y}) scale(${(size / LOGO.em).toFixed(5)})" d="${LOGO.d}" fill="${fill}"/>`;

// 光る日付
function neonDate(x: number, y: number, size: number, s: string): string {
  const path = `<path d="${digitsPath(x, y, size, s, 900)}"`;
  const line = size * 0.022;
  return `<g>${path} fill="${PINK}" fill-opacity=".20" stroke="${PINK}" stroke-width="${line * 2.4}" filter="url(#glow-wide)" opacity=".85"/>`
    + `${path} fill="none" stroke="${PINK}" stroke-width="${line * 1.6}" filter="url(#glow)"/>`
    + `${path} fill="${mix(PINK, INK0, 0.16)}" stroke="${mix(PINK, "#ffffff", 0.42)}" stroke-width="${line}" stroke-linejoin="round"/></g>`;
}

// ジャンルの札
const chipWidth = (h: number, name: string): number => textWidth(name, h * 0.66) + h * 0.62;
function chip(x: number, y: number, h: number, genre: WallGenre): string {
  const color = GENRE[genre.id];
  return `<rect x="${x}" y="${y}" width="${chipWidth(h, genre.name)}" height="${h}" rx="${h * 0.2}" fill="${mix(color, INK1, 0.24)}" stroke="${mix(color, INK1, 0.55)}" stroke-width="1.5"/>`
    + ja(x + h * 0.31, y + h * 0.735, h * 0.66, mix(color, "#ffffff", 0.38), genre.name, { bold: 0.03 });
}
function chipRow(x: number, y: number, h: number, genres: WallGenre[], max: number): string {
  let at = x;
  let out = "";
  for (const g of genres) {
    const w = chipWidth(h, g.name);
    if (at + w - x > max) break;
    out += chip(at, y, h, g);
    at += w + 8;
  }
  return out;
}

// 背景の光の筋
function rays(color: string): string {
  let out = "";
  const cx = 840;
  const cy = -30;
  const r = 1900;
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI + 0.02;
    const b = a + 0.05;
    const p = (t: number): string => `${(cx + r * Math.cos(t)).toFixed(1)} ${(cy + r * Math.sin(t)).toFixed(1)}`;
    out += `<path d="M${cx} ${cy}L${p(a)}L${p(b)}Z" fill="${color}" fill-opacity="${i % 2 ? 0.05 : 0.12}"/>`;
  }
  return out;
}

const DEFS = `<defs>
<filter id="glow" x="-30%" y="-40%" width="160%" height="180%"><feGaussianBlur stdDeviation="5"/></filter>
<filter id="glow-wide" x="-40%" y="-60%" width="180%" height="220%"><feGaussianBlur stdDeviation="22"/></filter>
<radialGradient id="top" cx="24%" cy="13%" r="70%"><stop offset="0" stop-color="${PINK}" stop-opacity=".30"/><stop offset=".45" stop-color="#A77BFF" stop-opacity=".10"/><stop offset="1" stop-color="${INK0}" stop-opacity="0"/></radialGradient>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<mask id="ray-mask"><rect width="${W}" height="620" fill="url(#fade)"/></mask>
<pattern id="dots" width="8" height="8" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="#fff" fill-opacity=".05"/></pattern>
${Object.entries(GENRE).map(([id, c]) => `<linearGradient id="row${id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${c}" stop-opacity=".10"/><stop offset=".6" stop-color="${c}" stop-opacity=".02"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient>`).join("")}
</defs>`;
const wrapSvg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${DEFS}${body}</svg>`;
const topLine = (): string => logo(M, 80, 46, "#fff") + ja(W - M, 76, 26, FG2, "VRChat のダンス・クラブイベント予定表", { align: "end" });

// ---- 今日の行（高さで 3 段: 140 以上は大きく・74 以上は 2 段・それより低ければ 1 行） ----
const MIN_ROW = 44;           // これより低くなる件数の時は、入らない分を「ほか N 件」にまとめる
const MAX_ROW = 250;
const BIG_ROW = 140;
const MID_ROW = 74;
const titleX = (h: number): number => (h >= BIG_ROW ? 290 : h >= MID_ROW ? 200 : 150);   // 表の左の端から題名の頭まで（見出しの「イベント」も同じ所）

function bigRow(r: WallRow, day: number, y: number, h: number): string {
  const middle = y + h / 2;
  const x = M + 28;
  const size = Math.min(100, h * 0.48);
  const up = r.end !== null ? -h * 0.085 : 0;
  let out = num(x, middle + size * 0.37 + up, size, FG, clockText(r.start, day));
  if (r.end !== null) {
    out += num(x + 3, middle + size * 0.37 + up + Math.min(46, h * 0.24), Math.min(38, h * 0.2), FG2, "〜" + endText(r.end, day), { weight: 700 });
  }
  const tx = M + titleX(h);
  const max = INNER - 28 - 262 - 26;
  const chipH = Math.min(42, h * 0.2);
  // 2 行までで一番大きい字を選ぶ。悪い切れ目は、字が 7% ずつ小さいのと同じに数える
  let title: Wrapped | null = null;
  let titleSize = 33;
  let best = -1;
  for (let s = Math.round(Math.min(56, h * 0.3)); s >= 33; s -= 1) {
    const t = wrapTitle(r.title, s, max);
    if (!t.fits || t.lines.length * s * 1.22 + 10 + chipH > h - 14) continue;
    const value = s * (1 - 0.07 * t.rank);
    if (value > best) {
      best = value;
      titleSize = s;
      title = t;
    }
  }
  if (title === null) title = wrapTitle(r.title, 33, max);
  const total = title.lines.length * titleSize * 1.22 + 10 + chipH;
  let ty = middle - total / 2 + titleSize * 0.95;
  for (const line of title.lines) {
    out += ja(tx, ty, titleSize, FG, line, { bold: BOLD });
    ty += titleSize * 1.22;
  }
  return out + chipRow(tx, ty - titleSize * 0.95 + 10, chipH, r.genres, max);
}

// 題名を 1 行に収める。from から 0.5 ずつ to まで小さくし、それでも入らなければ「…」で切る
function oneLine(title: string, from: number, to: number, max: number): { size: number; text: string } {
  let size = from;
  while (textWidth(title, size) > max && size > to) size -= 0.5;
  return { size, text: cutText(title, size, max) };
}

function midRow(r: WallRow, day: number, y: number, h: number): string {
  const x = M + 28;
  const size = Math.min(66, h * 0.6);
  let out = num(x, y + (r.end !== null ? h * 0.572 : h * 0.5 + size * 0.37), size, FG, clockText(r.start, day));
  if (r.end !== null) out += num(x + 2, y + h * 0.9, Math.min(32, h * 0.3), FG2, "〜" + endText(r.end, day), { weight: 700 });
  const tx = M + titleX(h);
  const max = INNER - 28 - 172 - 24;
  const t = oneLine(r.title, Math.min(46, h * 0.43), 30, max);
  return out + ja(tx, y + h * 0.48, t.size, FG, t.text, { bold: BOLD }) + chipRow(tx, y + h * 0.59, Math.min(36, h * 0.33), r.genres, max);
}

function smallRow(r: WallRow, day: number, y: number, h: number): string {
  const size = Math.min(50, h * 0.82);
  const chipH = Math.min(34, h * 0.66);
  const genre = r.genres.at(0);
  const cw = genre !== undefined ? chipWidth(chipH, genre.name) : 0;
  const t = oneLine(r.title, Math.min(36, h * 0.66), 26, INNER - 28 - 122 - 20 - cw - 14);
  return num(M + 28, y + h / 2 + size * 0.37, size, FG, clockText(r.start, day))
    + ja(M + titleX(h), y + h / 2 + t.size * 0.36, t.size, FG, t.text, { bold: BOLD })
    + (genre !== undefined ? chip(M + INNER - 18 - cw, y + (h - chipH) / 2, chipH, genre) : "");
}

const HEAD_H = 46;
// 時刻が 1 つでも出る日は、必ず書く（今日が 0 件で先の日だけの時も）
const jstNote = (top: number): string => ja(W - M - 24, top + 33, 25, YELLOW, "時刻は日本時間", { bold: 0.02, align: "end" });
function todayTable(today: WallDay, top: number, height: number): { svg: string; height: number } {
  const area = height - HEAD_H;
  const fit = Math.floor(area / MIN_ROW);
  const shown = today.rows.length > fit ? today.rows.slice(0, fit - 1) : today.rows;
  const rest = today.rows.length - shown.length;
  const slots = shown.length + (rest > 0 ? 1 : 0);
  const h = Math.min(MAX_ROW, area / slots);
  const y0 = top + HEAD_H;
  const total = HEAD_H + h * slots;
  const row = h >= BIG_ROW ? bigRow : h >= MID_ROW ? midRow : smallRow;
  let body = "";
  shown.forEach((r, i) => {
    const y = y0 + i * h;
    const id = r.genres.at(0)?.id ?? NO_GENRE;
    if (i > 0) body += rule(M, M + INNER, y, RULE);
    body += `<rect x="${M}" y="${(y + 1).toFixed(1)}" width="${INNER}" height="${(h - 2).toFixed(1)}" fill="url(#row${id})"/>`;
    body += `<rect x="${M}" y="${(y + 1).toFixed(1)}" width="9" height="${(h - 2).toFixed(1)}" fill="${GENRE[id]}"/>`;
    body += row(r, today.day, y, h);
  });
  if (rest > 0) {
    const y = y0 + shown.length * h;
    body += rule(M, M + INNER, y, RULE) + ja(M + INNER / 2, y + h / 2 + 10, 28, FG2, `ほか ${rest} 件は vrc-plapla.com へ`, { bold: 0.02, align: "middle" });
  }
  const box = (attrs: string): string => `<rect x="${M}" y="${top}" width="${INNER}" height="${total}"${attrs}/>`;
  const svg = `<clipPath id="table">${box(' rx="18"')}</clipPath><g clip-path="url(#table)">${box(` fill="${INK1}"`)}${box(' fill="url(#dots)"')}`
    + `<rect x="${M}" y="${top}" width="${INNER}" height="${HEAD_H}" fill="${INK3}"/>`
    + ja(M + 28, top + 33, 25, FG2, "開始", { bold: 0.02 })
    + ja(M + titleX(h), top + 33, 25, FG2, "イベント", { bold: 0.02 })
    + jstNote(top)
    + `${body}</g>${box(` rx="18" fill="none" stroke="${RULE2}" stroke-width="2.5"`)}`;
  return { svg, height: total };
}

// ---- 先の日の札（件数と先頭の 2 件） ----
const cardHeight = (g: WallDay): number => 78 + 57 * Math.min(2, g.rows.length);
function laterCard(g: WallDay, y: number, isTomorrow: boolean): string {
  const d = dateParts(g.day);
  let out = card(y, cardHeight(g), INK2);
  let x = M + 26;
  if (isTomorrow) {
    const w = textWidth("明日", 32);
    out += `<rect x="${M + 22}" y="${y + 16}" width="${w + 28}" height="46" rx="9" fill="${FG}"/>` + ja(M + 36, y + 51, 32, INK0, "明日", { bold: BOLD });
    x = M + 22 + w + 28 + 18;
  }
  out += num(x, y + 58, 52, FG, d.md);
  out += ja(x + numWidth(d.md, 52) - 4, y + 53, 34, d.dow === 0 ? SUNDAY : d.dow === 6 ? SATURDAY : FG, `（${d.weekday}）`, { bold: BOLD });
  out += num(W - M - 58, y + 58, 56, FG, String(g.rows.length), { weight: 900, align: "end" }) + ja(W - M - 24, y + 54, 30, FG2, "件", { bold: BOLD, align: "end" });
  g.rows.slice(0, 2).forEach((r, i) => {
    const top = y + 76 + i * 57;
    const genre = r.genres.at(0);
    const cw = genre !== undefined ? chipWidth(34, genre.name) : 0;
    const t = oneLine(r.title, 35, 27, INNER - 148 - 22 - cw - 18);
    out += rule(M + 22, W - M - 22, top, RULE2) + num(M + 26, top + 46, 48, FG, clockText(r.start, g.day)) + ja(M + 148, top + 41, t.size, FG, t.text, { bold: BOLD });
    if (genre !== undefined) out += chip(W - M - 22 - cw, top + 12, 34, genre);
  });
  return out;
}

// ---- 全体 ----
const TOP = 318;              // 今日の表の上
const BOTTOM = 1342;          // 札の下の端
const GAP = 18;
const FOOT_Y = 1404;
const EMPTY_H = 250;          // 今日が 0 件の時の札
const JST_SEC = 9 * 3600;

export function wallSvg(m: WallModel): string {
  const t = dateParts(m.today.day);
  const n = m.today.rows.length;
  let s = `<rect width="${W}" height="${H}" fill="${INK0}"/><g mask="url(#ray-mask)">${rays(PINK)}</g><rect width="${W}" height="${H}" fill="url(#top)"/>`;
  s += topLine() + neonDate(M - 4, 270, 192, t.md);
  const x = M + numWidth(t.md, 192, 900) + 14;
  s += `<rect x="${x}" y="122" width="72" height="72" rx="12" fill="${mix(PINK, INK0, 0.22)}" stroke="${mix(PINK, "#ffffff", 0.6)}" stroke-width="3"/>`;
  s += ja(x + 36, 176, 50, "#fff", t.weekday, { bold: BOLD, align: "middle" }) + ja(x, 264, 48, "#fff", "本日のイベント", { bold: 0.045 });
  if (n > 0) s += num(W - M - 42, 268, 92, YELLOW, String(n), { weight: 900, align: "end" }) + ja(W - M, 264, 36, YELLOW, "件", { bold: BOLD, align: "end" });

  // 先の日の札: 1 枚は必ず。今日が 3 件までの日は、空いた所に入るだけ足す
  const need = n > 0 ? HEAD_H + n * 200 : EMPTY_H;
  const cards: WallDay[] = [];
  let used = 0;
  for (const g of m.later) {
    const h = cardHeight(g) + GAP;
    if (cards.length > 0 && (n > 3 || need + used + h > BOTTOM - TOP)) break;
    cards.push(g);
    used += h;
  }
  let y = TOP;
  if (n > 0) {
    const table = todayTable(m.today, TOP, BOTTOM - TOP - used);
    s += table.svg;
    y += table.height + GAP;
  } else {
    s += card(TOP, EMPTY_H, INK1) + (cards.length > 0 ? jstNote(TOP) : "")
      + ja(W / 2, TOP + 122, 46, FG, "本日の予定はありません", { bold: BOLD, align: "middle" })
      + ja(W / 2, TOP + 180, 28, FG2, "新しい予定は vrc-plapla.com に載ります", { bold: 0.02, align: "middle" });
    y += EMPTY_H + GAP;
  }
  for (const g of cards) {
    s += laterCard(g, y, g.day === m.today.day + 1);
    y += cardHeight(g) + GAP;
  }

  const at = new Date((m.now + JST_SEC) * 1000);
  const updated = `${at.getUTCMonth() + 1}/${at.getUTCDate()} ${at.getUTCHours()}:${String(at.getUTCMinutes()).padStart(2, "0")} 更新`;
  const lead = "くわしい予定・参加方法は";
  s += ja(M, FOOT_Y, 28, FG2, lead, { bold: 0.02 }) + ja(M + textWidth(lead, 28) + 16, FOOT_Y + 4, 52, "#fff", "vrc-plapla.com", { bold: 0.05 });
  return wrapSvg(s + ja(W - M, FOOT_Y, 24, FG3, updated, { align: "end" }));
}

// 止めた時（stopped/poster-ja.png）
export function stoppedWallSvg(): string {
  const big = (attrs: string): string => `<text x="${W / 2}" y="700" text-anchor="middle" font-family="${JA_FAMILY}" font-size="190" ${attrs}>お休み中</text>`;
  return wrapSvg(`<rect width="${W}" height="${H}" fill="${INK0}"/><g mask="url(#ray-mask)" opacity=".45">${rays("#93A5C2")}</g>${topLine()}`
    + `<g>${big('fill="none" stroke="#7A819B" stroke-width="13" stroke-linejoin="round"')}${big('fill="#1B1F2E" stroke="#1B1F2E" stroke-width="5"')}</g>`
    + ja(W / 2, 830, 40, FG, "いま、更新をお休みしています。", { bold: 0.03, align: "middle" })
    + ja(W / 2, 1180, 32, FG2, "イベントの予定は", { bold: 0.02, align: "middle" })
    + ja(W / 2, 1262, 78, "#fff", "vrc-plapla.com", { bold: 0.05, align: "middle" }));
}
