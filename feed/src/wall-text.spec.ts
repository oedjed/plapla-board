import { expect, it } from "vitest";
import { hasGlyph, textWidth } from "./wall-font";
import { cleanTitle, cutText, wrapTitle } from "./wall-text";

// 題名は全部作り物（本物の回の題名は書かない）
it.each([
  ["SNOWFALL ～Winter Groove～", "SNOWFALL 〜Winter Groove〜"],
  ["🎵 Moon Bus 4周年🎉", "Moon Bus 4周年"],
  ["VOICES of LĒMON Ⅳ", "VOICES of LEMON Ⅳ"],
  ["𝐃𝐉 Night™ ㊗5周年", "DJ NightTM 祝5周年"],
  ["か\u3099", "が"], ["\u1e16", "E"], ["E🎉\u0301", "E"], ["  A\u3000 B  ", "A B"], ["👨‍👩‍👧 family", "family"], ["🎉", ""],
  ["첫걸음 (VR 댄스 교실)", "첫걸음 (VR 댄스 교실)"], ["音链Night", "音Night"],
])("整える: %s", (from, to) => expect(cleanTitle(from)).toBe(to));

it.each([
  ["月夜花宴（SAKURA Project 年末年始和演舞ショーケース）", ["月夜花宴（SAKURA Project", "年末年始和演舞ショーケース）"], 0],
  ["第103回「ORBIT」〜SNOW BIRTHDAY BASH〜", ["第103回「ORBIT」〜SNOW", "BIRTHDAY BASH〜"], 0],
  ["ツキアカリ祭 〜もちもちクリームドーナツパーティー〜", ["ツキアカリ祭 〜もちもち", "クリームドーナツパーティー〜"], 2],
  ["ABCD年末紅白DJ合戦スペシャルナイト2026開幕戦", ["ABCD年末紅白DJ合戦", "スペシャルナイト2026開幕戦"], 2],
])("割る: %s", (t, lines, rank) => expect(wrapTitle(t, 40, 620)).toEqual({ lines, fits: true, rank }));

it("1 行に入る題名は割らない", () => {
  expect(wrapTitle("短い題名", 40, 620)).toEqual({ lines: ["短い題名"], fits: true, rank: 0 });
});

it("2 行に入らない題名は、2 行目を「…」で切る", () => {
  const w = wrapTitle("あ".repeat(60), 40, 200);
  expect(w).toEqual({ lines: ["あ".repeat(5), "あ".repeat(4) + "…"], fits: false, rank: 3 });
  // 切れ目の無い 1 つの続きは、1 行だけにして切る
  expect(wrapTitle("A".repeat(300), 40, 620).lines).toEqual([expect.stringMatching(/^A+…$/)]);
});

it("切る", () => {
  expect(cutText("あいうえおかきくけこ", 40, 200)).toBe("あいうえ…");
  expect(cutText("AB CD EF GH IJ KL", 40, 150)).toBe("AB C…");
  expect(cutText("短い", 40, 200)).toBe("短い");
});

// 決まった種の乱数（毎回同じ並び）
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it("でたらめな 3,000 題でも、書ける字だけになり、幅に収まり、字が消えない", () => {
  const rand = rng(20261224);
  const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));
  const from = (a: number, b: number) => (): string => String.fromCodePoint(int(a, b));
  const pick = (...s: string[]) => (): string => s[int(0, s.length - 1)];
  const kinds: (() => string)[] = [
    from(0x3041, 0x3096), from(0x4e00, 0x9fa5), from(0x30a1, 0x30fc), from(0x21, 0x7e),
    pick("「", "」", "（", "）", "【", "】", "〜", "～", "・", "…", "、", "。", "！", "ー"),
    pick(" ", " ", "\u3000", "\t", "\n", "\u00a0"),
    pick("🎉", "👨‍👩‍👧", "❤️", "🇯🇵", "\u3099", "\u0301", "Ē", "Ⅳ", "㊗", "𝐃", "™", "链"),
    from(0xac00, 0xd7a3), from(0x3131, 0x318e), from(0x1100, 0x11ff),
    pick("\u0000", "\u0007", "\u007f", "\u200b", "\u200d", "\u202e", "\ufeff", "\ud800", "\udc00"),
  ];
  const noSpace = (s: string): string => s.replaceAll(" ", "");
  const bad: string[] = [];
  let checked = 0;
  for (let i = 0; i < 3000; i++) {
    // 1 つの題に、2〜4 種類の字を混ぜる（1 種類の字が続く所も作る）
    const mine = Array.from({ length: int(2, 4) }, () => kinds[int(0, kinds.length - 1)]);
    let raw = "";
    for (let n = int(1, 120); n > 0;) {
      const kind = mine[int(0, mine.length - 1)];
      for (let run = Math.min(n, int(1, 12)); run > 0; run--, n--) raw += kind();
    }
    const check = (ok: boolean, what: string): void => {
      if (!ok) bad.push(`${what}: ${JSON.stringify(raw)}`);
    };
    const t = cleanTitle(raw);
    check([...t].every(hasGlyph), "書体に無い字が残った");
    check(cleanTitle(t) === t, "2 回かけると変わる");
    if (t === "") continue;
    checked++;
    const size = int(26, 56);
    const max = int(120, 712);
    const w = wrapTitle(t, size, max);
    check(w.lines.length === 1 || w.lines.length === 2, "1〜2 行でない");
    check(w.lines.every((line) => line.trim() !== ""), "空の行がある");
    check(w.lines.every((line) => textWidth(line, size) <= max), "幅を超えた");
    check(!w.fits || noSpace(w.lines.join("")) === noSpace(t), "字が消えた");
    check(textWidth(cutText(t, size, max), size) <= max, "切っても幅を超えた");
  }
  expect(bad).toEqual([]);
  expect(checked).toBeGreaterThan(2500);
}, 60_000);   // 計算だけの試験。機械が混んでいる時に、時間切れで落とさない
