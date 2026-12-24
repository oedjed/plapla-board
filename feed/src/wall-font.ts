// 壁のポスターの書体。字の有無と幅は、置き場の書体のファイル（feed/fonts/）から読む。描く時も同じ書体だけを使う
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FONT_DIR = fileURLToPath(new URL("../fonts/", import.meta.url));
// SVG に書く書体の名前。前の書体に無い字だけ、後ろの書体で描かれる
export const JA_FAMILY = "Zen Kaku Gothic New, NanumGothic";
// 韓国語の書体から使うのはハングルだけ（記号や漢字は使わない）
const HANGUL_RE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u;

// 置き場の書体だけで描く（機械の書体は見せない）。最初に字を描く時に 1 回だけ読まれるので、その前に呼ぶ
export function useBoardFonts(): void {
  process.env.FONTCONFIG_FILE = join(FONT_DIR, "fonts.conf");
  process.env.PANGOCAIRO_BACKEND = "fc";   // Mac でも上のファイルで書体を探す
}

function tablesOf(b: Buffer): Record<string, number> {
  const tables: Record<string, number> = {};
  for (let i = 0; i < b.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables[b.toString("latin1", at, at + 4)] = b.readUInt32BE(at + 8);
  }
  return tables;
}

// 字の番号（コードポイント）→ 字形の番号。cmap の形 4 と 12 を読む
function glyphIds(b: Buffer, cmap: number): Map<number, number> {
  const ids = new Map<number, number>();
  for (let i = 0; i < b.readUInt16BE(cmap + 2); i++) {
    const platform = b.readUInt16BE(cmap + 4 + i * 8);
    const encoding = b.readUInt16BE(cmap + 6 + i * 8);
    if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) continue;
    const sub = cmap + b.readUInt32BE(cmap + 8 + i * 8);
    const format = b.readUInt16BE(sub);
    if (format === 4) {
      const segCount = b.readUInt16BE(sub + 6) / 2;
      const ends = sub + 14;
      const starts = ends + segCount * 2 + 2;
      const deltas = starts + segCount * 2;
      const ranges = deltas + segCount * 2;
      for (let s = 0; s < segCount; s++) {
        const start = b.readUInt16BE(starts + s * 2);
        const end = b.readUInt16BE(ends + s * 2);
        const delta = b.readInt16BE(deltas + s * 2);
        const range = b.readUInt16BE(ranges + s * 2);
        for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
          let glyph = cp;
          if (range !== 0) {
            const at = ranges + s * 2 + range + (cp - start) * 2;
            glyph = at + 2 <= b.length ? b.readUInt16BE(at) : 0;
            if (glyph === 0) continue;
          }
          glyph = (glyph + delta) & 0xffff;
          if (glyph !== 0) ids.set(cp, glyph);
        }
      }
    }
    if (format === 12) {
      for (let k = 0; k < b.readUInt32BE(sub + 12); k++) {
        const start = b.readUInt32BE(sub + 16 + k * 12);
        const end = b.readUInt32BE(sub + 20 + k * 12);
        const first = b.readUInt32BE(sub + 24 + k * 12);
        for (let cp = start; cp <= end; cp++) ids.set(cp, first + cp - start);
      }
    }
  }
  return ids;
}

// 字の番号 → 幅（字の大きさを 1 とした時）。書体に無い字は入らない
export function readAdvances(file: string): Map<number, number> {
  try {
    const b = readFileSync(file);
    const tables = tablesOf(b);
    const unitsPerEm = b.readUInt16BE(tables.head + 18);
    const metrics = b.readUInt16BE(tables.hhea + 34);
    const out = new Map<number, number>();
    for (const [cp, glyph] of glyphIds(b, tables.cmap)) {
      out.set(cp, b.readUInt16BE(tables.hmtx + Math.min(glyph, metrics - 1) * 4) / unitsPerEm);
    }
    return out;
  } catch {
    throw new Error("wall: could not read the fonts");
  }
}

let advances: Map<number, number> | null = null;
function boardAdvances(): Map<number, number> {
  if (advances === null) {
    const korean = [...readAdvances(join(FONT_DIR, "NanumGothic-Regular.ttf"))].filter(([cp]) => HANGUL_RE.test(String.fromCodePoint(cp)));
    advances = new Map([...korean, ...readAdvances(join(FONT_DIR, "ZenKakuGothicNew-Regular.ttf"))]);
  }
  return advances;
}

export function hasGlyph(ch: string): boolean {
  return boardAdvances().has(ch.codePointAt(0) ?? -1);
}

// 書体に無い字は 1 字分（size）と数える
export function textWidth(s: string, size: number): number {
  let sum = 0;
  for (const ch of s) sum += boardAdvances().get(ch.codePointAt(0) ?? -1) ?? 1;
  return sum * size;
}
