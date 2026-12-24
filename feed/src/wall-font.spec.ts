import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { hasGlyph, JA_FAMILY, readAdvances, textWidth, useBoardFonts } from "./wall-font";

useBoardFonts();   // 最初に字を描く前に

const W = 1000;
const H = 120;

// 黒い地に白で字を描き、明るい点の左の端から右の端までの幅を返す（何も描けていなければ負の数）
async function inkWidth(s: string): Promise<number> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#000"/>`
    + `<text x="100" y="80" font-family="${JA_FAMILY}" font-size="40" fill="#fff">${s}</text></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
  let left = W;
  let right = -1;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] <= 100) continue;
    const x = (i / info.channels) % info.width;
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return right - left + 1;
}

describe("この機械で、置き場の書体で描けている", () => {
  it.each(["W", "i", "8", "永", "ア", "한"])("「%s」10 個の描いた幅が、書体の幅と合う", async (ch) => {
    const gap = textWidth(ch.repeat(10), 40) - await inkWidth(ch.repeat(10));
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(12);
  });
});

it("字の有無", () => {
  for (const ch of ["あ", "é", "♡", "Ⅳ", "한"]) expect(hasGlyph(ch)).toBe(true);
  for (const ch of ["🎉", "链", "～", "™", "\u200d"]) expect(hasGlyph(ch)).toBe(false);   // ～ と ™ は韓国語の書体にあるが、使わない
});

it("書体に無い字は 1 字分と数える", () => {
  expect(textWidth("🎉", 40)).toBe(40);
  expect(textWidth("🎉永", 40)).toBe(textWidth("永", 40) + 40);
  expect(textWidth("", 40)).toBe(0);
});

it("書体のファイルが読めない時は例外", () => {
  const dir = mkdtempSync(join(tmpdir(), "wall-font-"));
  const broken = join(dir, "broken.ttf");
  writeFileSync(broken, "not a font");
  expect(() => readAdvances(join(dir, "none.ttf"))).toThrow("wall: could not read the fonts");
  expect(() => readAdvances(broken)).toThrow("wall: could not read the fonts");
});
