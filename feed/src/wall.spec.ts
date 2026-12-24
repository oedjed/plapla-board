import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_WALL_BYTES, WALL_H, WALL_W } from "./config";
import type { FeedEvent } from "./feed";
import { drawWall, renderWall } from "./wall";
import { wallModel } from "./wall-model";
import { stoppedWallSvg, wallSvg } from "./wall-svg";

const NOW = Date.parse("2026-12-24T18:00:00+09:00") / 1000;
const CATEGORIES = [
  { id: 1, ja: "サイファー", en: "Cypher" }, { id: 6, ja: "DJ", en: "DJ" }, { id: 7, ja: "ダンスミュージック", en: "Dance Music" },
];

type Wall = Parameters<typeof drawWall>[0];
// 今日 n 件（20:00 から 5 分おき）・先の日 later 日（1 日 3 件）
function feedOf(n: number, later: number, title: (i: number) => string = (i) => `夜の回${i}`): Wall {
  const events: FeedEvent[] = [];
  const add = (s: number): void => {
    const i = events.length;
    events.push({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, t: title(i), s, e: i % 3 === 0 ? null : s + 7200, c: [[6, 7], [1], [], [7, 1, 6]][i % 4],
      it: null, pf: [], acc: null, d: "", sid: null, img: null, iv: null, iw: null, ih: null, grp: null, wld: null,
    });
  };
  for (let i = 0; i < n; i++) add(NOW + 7200 + i * 300);
  for (let day = 1; day <= later; day++) for (let i = 0; i < 3; i++) add(NOW + day * 86400 + i * 3600);
  return { ts: NOW, categories: CATEGORIES, events };
}
const svgOf = (feed: Wall): string => wallSvg(wallModel(feed));
const count = (s: string, part: string): number => s.split(part).length - 1;

describe("wallSvg", () => {
  it("今日 0〜60 件 × 先の日 × 題名の長さのどれでも、枠の外へはみ出さず、おかしな値が無い", () => {
    const names = ["DJ", "第103回「ORBIT」〜SNOW BIRTHDAY BASH〜 年末スペシャル", "A".repeat(60), "あ".repeat(80)];
    const bad: string[] = [];
    let rects = 0;
    for (const n of [...Array(25).keys(), 40, 60]) {   // 表に入るのは 22 件まで。その先は「ほか N 件」の数が変わるだけ
      for (const later of [0, 1, 2, 9]) {
        for (const name of names) {
          const at = `今日 ${n} 件・先 ${later} 日・${name.slice(0, 6)}`;
          const svg = svgOf(feedOf(n, later, () => name));
          if (/NaN|undefined|null|Infinity/.test(svg)) bad.push(`${at}: おかしな値`);
          const body = svg.slice(svg.indexOf("</defs>"));   // <defs> の中の幅 1024 の物は、背景をぼかすための面
          for (const [, attrs] of body.matchAll(/<rect ([^>]*)>/g)) {
            const num = (key: string): number => Number(new RegExp(`(?:^| )${key}="([^"]*)"`).exec(attrs)?.[1] ?? 0);
            const [x, y, w, h] = [num("x"), num("y"), num("width"), num("height")];
            if (h > 1200) continue;   // 背景
            rects++;
            if (!(w > 0 && h > 0 && x >= 43 && x + w <= 981 && y + h <= 1342.6)) bad.push(`${at}: 枠の外 ${x} ${y} ${w} ${h}`);
          }
          for (const [, y] of body.matchAll(/<text [^>]*? y="([^"]*)"/g)) {
            if (!(Number(y) <= 1409)) bad.push(`${at}: 字が下にはみ出す ${y}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(rects).toBeGreaterThan(10_000);
  }, 60_000);   // 計算だけの試験。機械が混んでいる時に、時間切れで落とさない

  it("入らない分は「ほか N 件」にまとめる", () => {
    expect(svgOf(feedOf(19, 1))).toContain("ほか 3 件は vrc-plapla.com へ");
    expect(svgOf(feedOf(12, 1))).not.toContain("ほか");
  });

  it("今日が 0 件の日", () => {
    const none = svgOf(feedOf(0, 0));
    expect(count(none, "本日の予定はありません")).toBe(1);
    expect(none).not.toContain("時刻は日本時間");
    const tomorrow = svgOf(feedOf(0, 1));   // 先の日の札に時刻が出る
    expect(count(tomorrow, "本日の予定はありません")).toBe(1);
    expect(count(tomorrow, "時刻は日本時間")).toBe(1);
  });

  it("今日の回がある日も「時刻は日本時間」は 1 つだけ", () => {
    expect(count(svgOf(feedOf(2, 2)), "時刻は日本時間")).toBe(1);
  });

  it("題名の記号を逃がす", () => {
    expect(svgOf(feedOf(1, 0, () => `<b>&"'`))).toContain(`&lt;b&gt;&amp;&quot;'`);
  });
});

describe("絵", () => {
  it("今日のポスターとお休み中は、決まった大きさの PNG で、2 回描いても同じバイト", async () => {
    for (const draw of [() => drawWall(feedOf(8, 2)), () => renderWall(stoppedWallSvg())]) {
      const png = await draw();
      const meta = await sharp(png).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", WALL_W, WALL_H]);
      expect(png.length).toBeLessThanOrEqual(MAX_WALL_BYTES);
      expect(Buffer.from(await draw()).equals(Buffer.from(png))).toBe(true);
    }
  });

  it("題名が絵に出ている", async () => {
    const [a, b] = [await drawWall(feedOf(1, 0, () => "夜の回")), await drawWall(feedOf(1, 0, () => "朝の回"))];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("大きすぎる絵・描けない絵は例外", async () => {
    const noise = `<svg xmlns="http://www.w3.org/2000/svg" width="${WALL_W}" height="${WALL_H}"><filter id="n"><feTurbulence baseFrequency="0.9"/></filter>`
      + `<rect width="${WALL_W}" height="${WALL_H}" filter="url(#n)"/></svg>`;
    await expect(renderWall(noise)).rejects.toThrow("wall: the poster is too large");
    await expect(renderWall("<svg")).rejects.toThrow("wall: could not draw the poster");
  });
});
