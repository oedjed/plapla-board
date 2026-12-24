import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ATLAS_SIZE, MAX_IMAGE_BYTES, MAX_INPUT_SIDE, SLOT_COUNT } from "./config";
import { atlasMatches, blankPoster, composeAtlas, inspectJpeg, inspectPng, rejectByMetadata, toPoster } from "./images";

// 画像は全部ここで作る（ファイルを置かない）
type RGB = [number, number, number];
const BG_RGB: RGB = [0x14, 0x17, 0x24];

async function solid(width: number, height: number, rgb: RGB, format: "jpeg" | "png" = "jpeg"): Promise<Uint8Array> {
  const img = sharp({ create: { width, height, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } });
  return new Uint8Array(await (format === "jpeg" ? img.jpeg({ quality: 95 }) : img.png()).toBuffer());
}

async function pixel(img: Uint8Array, x: number, y: number): Promise<RGB> {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}

function near(a: RGB, b: RGB, tol: number): boolean {
  return a.every((v, i) => Math.abs(v - b[i]) <= tol);
}

function expectNear(a: RGB, b: RGB, tol: number, label = ""): void {
  expect(near(a, b, tol), `${label} ${JSON.stringify(a)} vs ${JSON.stringify(b)} (±${tol})`).toBe(true);
}

// 種を決めた乱数（mulberry32）
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOISE_SEED = 20261215;

// grain 画素の升ごとに色の違う雑音（RGB の生のバイト）
function noiseRaw(width: number, height: number, grain: number, seed: number): Buffer {
  const r = rng(seed);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += grain) {
    for (let x = 0; x < width; x += grain) {
      const c = [Math.floor(r() * 256), Math.floor(r() * 256), Math.floor(r() * 256)];
      for (let dy = 0; dy < grain && y + dy < height; dy++) {
        for (let dx = 0; dx < grain && x + dx < width; dx++) {
          const i = ((y + dy) * width + x + dx) * 3;
          raw[i] = c[0]; raw[i + 1] = c[1]; raw[i + 2] = c[2];
        }
      }
    }
  }
  return raw;
}

async function noisePoster(size: number, grain: number, seed: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp(noiseRaw(size, size, grain, seed), { raw: { width: size, height: size, channels: 3 } }).png().toBuffer());
}

async function svgPoster(svg: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(svg)).flatten({ background: "#000000" }).jpeg({ quality: 95 }).toBuffer());
}

// 濃い色の細かい文字（赤い文字を青の上に）
function denseTextSvg(): string {
  const lines: string[] = [];
  for (let i = 0; i < 40; i++) {
    lines.push(`<text x="4" y="${18 + i * 19}" font-size="16" font-family="sans-serif" fill="#ff0000">DJ NIGHT 2026-12-20 LINEUP ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768"><rect width="768" height="768" fill="#0000ff"/>${lines.join("")}</svg>`;
}

// 同じ地で日付の文字だけ違うチラシ
function flyerSvg(date: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="543" height="768"><rect width="543" height="768" fill="#2a2f45"/>`
    + `<rect x="40" y="60" width="463" height="300" fill="#c08040"/>`
    + `<text x="60" y="480" font-size="56" font-family="sans-serif" fill="#ffffff">PARTY</text>`
    + `<text x="60" y="600" font-size="48" font-family="sans-serif" fill="#ffffff">${date}</text></svg>`;
}

function emptySlots(): (Uint8Array | null)[] {
  return Array.from({ length: SLOT_COUNT }, () => null);
}

describe("toPoster", () => {
  it("1600×900 は 768×432 の JPEG", async () => {
    const out = await toPoster(await solid(1600, 900, [200, 100, 50]));
    expect(out).not.toBeNull();
    expect(out!.w).toBe(768);
    expect(out!.h).toBe(432);
    const meta = await sharp(out!.jpeg).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([768, 432]);
  });

  it("900×1600 は 432×768", async () => {
    const out = await toPoster(await solid(900, 1600, [200, 100, 50]));
    expect([out!.w, out!.h]).toEqual([432, 768]);
  });

  it("300×200 は引き伸ばさない", async () => {
    const out = await toPoster(await solid(300, 200, [200, 100, 50], "png"));
    expect([out!.w, out!.h]).toEqual([300, 200]);
  });

  it("透けた PNG は、透けた所が地の色になる", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer());
    const out = await toPoster(png);
    expect(out).not.toBeNull();
    expectNear(await pixel(out!.jpeg, 32, 32), BG_RGB, 3);
  });

  it("画像でないバイト・途中で切れた JPEG は null", async () => {
    expect(await toPoster(new TextEncoder().encode("<html></html>"))).toBeNull();
    expect(await toPoster(new Uint8Array(0))).toBeNull();
    const jpeg = await solid(400, 300, [10, 200, 30]);
    expect(await toPoster(jpeg.subarray(0, Math.floor(jpeg.length / 2)))).toBeNull();
  });

  it("極端に細長い（6000×100）は null", async () => {
    expect(await toPoster(await solid(6000, 100, [10, 200, 30], "png"))).toBeNull();
  });

  it("コマが 2 つある WebP は null", async () => {
    const a = await solid(64, 64, [255, 0, 0], "png");
    const b = await solid(64, 64, [0, 0, 255], "png");
    const anim = new Uint8Array(await sharp([Buffer.from(a), Buffer.from(b)], { join: { animated: true } }).webp().toBuffer());
    expect((await sharp(anim).metadata()).pages).toBe(2);   // 入力が本当に 2 コマである事
    expect(await toPoster(anim)).toBeNull();
  });

  it("1 辺が 20,000 を超える・コマが 2 つ以上・大きさが読めない時は、metadata の所で断る", () => {
    expect(rejectByMetadata({ width: MAX_INPUT_SIDE + 1, height: 10 })).toBe(true);
    expect(rejectByMetadata({ width: 10, height: MAX_INPUT_SIDE + 1 })).toBe(true);
    expect(rejectByMetadata({ width: MAX_INPUT_SIDE, height: MAX_INPUT_SIDE })).toBe(false);
    expect(rejectByMetadata({ width: 100, height: 100, pages: 1 })).toBe(false);
    expect(rejectByMetadata({ width: 100, height: 100, pages: 2 })).toBe(true);
    expect(rejectByMetadata({ width: 100 })).toBe(true);
    expect(rejectByMetadata({})).toBe(true);
  });

  it("向きの情報つき（Exif の 6）は幅と高さが入れ替わり、出た JPEG に Exif が無い", async () => {
    const src = new Uint8Array(await sharp({ create: { width: 200, height: 100, channels: 3, background: "#00ff00" } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer());
    expect((await sharp(src).metadata()).orientation).toBe(6);
    const out = await toPoster(src);
    expect([out!.w, out!.h]).toEqual([100, 200]);
    const meta = await sharp(out!.jpeg).metadata();
    expect([meta.width, meta.height]).toEqual([100, 200]);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it("大きい雑音の絵でも 400KB 以下に収める", async () => {
    const big = new Uint8Array(await sharp(noiseRaw(768, 768, 1, NOISE_SEED), { raw: { width: 768, height: 768, channels: 3 } }).png().toBuffer());
    const out = await toPoster(big);
    expect(out).not.toBeNull();
    expect(out!.jpeg.length).toBeLessThanOrEqual(MAX_IMAGE_BYTES);
  });
});

describe("blankPoster", () => {
  it("8×8・地の色・1KB より小さい JPEG。2 回作ると同じバイト", async () => {
    const a = await blankPoster();
    const b = await blankPoster();
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(a.length).toBeLessThan(1024);
    expect(await inspectJpeg(a)).toEqual({ w: 8, h: 8 });
    expectNear(await pixel(a, 4, 4), BG_RGB, 3);
  });
});

describe("inspectJpeg", () => {
  it("正しい JPEG は幅と高さ・PNG や壊れた物は null", async () => {
    expect(await inspectJpeg(await solid(120, 90, [1, 2, 3]))).toEqual({ w: 120, h: 90 });
    expect(await inspectJpeg(await solid(120, 90, [1, 2, 3], "png"))).toBeNull();
    const jpeg = await solid(120, 90, [1, 2, 3]);
    expect(await inspectJpeg(jpeg.subarray(0, Math.floor(jpeg.length / 2)))).toBeNull();
    expect(await inspectJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02, 0x03]))).toBeNull();
    expect(await inspectJpeg(new Uint8Array(0))).toBeNull();
  });
});

describe("inspectPng", () => {
  it("正しい PNG は幅と高さ・JPEG や途中で切れた物は null", async () => {
    const png = await solid(120, 90, [1, 2, 3], "png");
    expect(await inspectPng(png)).toEqual({ w: 120, h: 90 });
    expect(await inspectPng(await solid(120, 90, [1, 2, 3]))).toBeNull();
    expect(await inspectPng(png.subarray(0, png.length - 20))).toBeNull();
    expect(await inspectPng(png.subarray(0, 40))).toBeNull();   // 大きさの書いてある頭だけ
    expect(await inspectPng(new Uint8Array(0))).toBeNull();
  });
});

describe("composeAtlas", () => {
  it("席 0 が赤・席 9 が青・ほかは地の色", async () => {
    const posters = emptySlots();
    posters[0] = await solid(300, 500, [255, 0, 0]);
    posters[9] = await solid(500, 300, [0, 0, 255]);
    const atlas = await composeAtlas(posters);
    const meta = await sharp(atlas).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([ATLAS_SIZE, ATLAS_SIZE]);
    expect(atlas.length).toBeLessThanOrEqual(MAX_IMAGE_BYTES);
    expectNear(await pixel(atlas, 64, 64), [255, 0, 0], 12, "席 0");
    expectNear(await pixel(atlas, 192, 192), [0, 0, 255], 12, "席 9");
    expectNear(await pixel(atlas, 300, 300), BG_RGB, 12, "地");
  });

  it("2 回作ると同じバイト", async () => {
    const posters = emptySlots();
    posters[0] = await solid(300, 500, [255, 0, 0]);
    posters[17] = await noisePoster(200, 2, NOISE_SEED);
    posters[63] = await svgPoster(denseTextSvg());
    const a = await composeAtlas(posters);
    const b = await composeAtlas(posters);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it("長さが 64 でない時は例外", async () => {
    await expect(composeAtlas(Array.from({ length: 63 }, () => null))).rejects.toThrow();
    await expect(composeAtlas(Array.from({ length: 65 }, () => null))).rejects.toThrow();
    await expect(composeAtlas([])).rejects.toThrow();
  });

  it("64 席の位置", async () => {
    // 席ごとに違う色（はっきり分かれるように、4 段 × 4 段 × 4 段の色）
    const colors: RGB[] = [];
    const levels = [0, 85, 170, 255];
    for (let n = 0; n < SLOT_COUNT; n++) colors.push([levels[n % 4], levels[Math.floor(n / 4) % 4], levels[Math.floor(n / 16)]]);
    const posters: (Uint8Array | null)[] = [];
    for (let n = 0; n < SLOT_COUNT; n++) posters.push(await solid(160, 240, colors[n]));
    const atlas = await composeAtlas(posters);

    // 期待する位置は試験の中に書く（台本の式を呼ばない）
    const fixed: [number, number, number][] = [
      [0, 64, 64], [7, 960, 64], [8, 64, 192], [56, 64, 960], [63, 960, 960],
    ];
    const points = new Map<number, [number, number]>();
    for (const [n, x, y] of fixed) points.set(n, [x, y]);
    for (let n = 0; n < SLOT_COUNT; n++) {
      if (points.has(n)) continue;
      const col = n % 8;                // 左から何番目の升か
      const row = Math.floor(n / 8);    // 上から何番目の升か
      points.set(n, [col * 128 + 64, row * 128 + 64]);
    }
    const { data, info } = await sharp(atlas).raw().toBuffer({ resolveWithObject: true });
    for (const [n, [x, y]] of points) {
      const i = (y * info.width + x) * info.channels;
      expectNear([data[i], data[i + 1], data[i + 2]], colors[n], 16, `席 ${n}`);
    }
  });
});

describe("atlasMatches", () => {
  it("正しく組んだ絵は true（細かい柄や濃い色の細かい文字が混ざっても）", async () => {
    const text = await svgPoster(denseTextSvg());
    const posters = emptySlots();
    posters[0] = await noisePoster(768, 1, NOISE_SEED);
    posters[1] = text;
    posters[10] = await solid(543, 768, [255, 255, 255]);
    posters[33] = await noisePoster(300, 3, NOISE_SEED + 1);
    posters[62] = text;
    const atlas = await composeAtlas(posters);
    expect(await atlasMatches(atlas, posters)).toBe(true);
  });

  it("取り違え・残り・長さの違いは false", async () => {
    const a = await svgPoster(flyerSvg("2026-12-20"));
    const b = await svgPoster(flyerSvg("2026-12-27"));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);   // 入力が本当に違う事
    const red = await solid(400, 600, [220, 30, 30]);
    const posters = emptySlots();
    posters[3] = a;
    posters[4] = red;
    const atlas = await composeAtlas(posters);
    expect(await atlasMatches(atlas, posters)).toBe(true);

    // 2 つの席を入れ替えた
    const swapped = [...posters];
    swapped[3] = red;
    swapped[4] = a;
    expect(await atlasMatches(atlas, swapped)).toBe(false);

    // 1 つの席を、同じ地で日付の文字だけ違う絵に替えた
    const dateChanged = [...posters];
    dateChanged[3] = b;
    expect(await atlasMatches(atlas, dateChanged)).toBe(false);

    // 空の席の 1 つに、升の中で 8×8 になる白い四角だけの絵を置いて作ったまとめた絵
    const whiteDot = new Uint8Array(await sharp({ create: { width: 768, height: 768, channels: 3, background: { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2] } } })
      .composite([{
        input: await sharp({ create: { width: 48, height: 48, channels: 3, background: "#ffffff" } }).png().toBuffer(),
        left: 360, top: 360,
      }])
      .jpeg({ quality: 95 }).toBuffer());
    const leftover = [...posters];
    leftover[20] = whiteDot;
    const atlasWithLeftover = await composeAtlas(leftover);
    expect(await atlasMatches(atlasWithLeftover, posters)).toBe(false);

    // 長さが違う
    expect(await atlasMatches(atlas, posters.slice(0, 63))).toBe(false);
    expect(await atlasMatches(atlas, [...posters, null])).toBe(false);
  });

  it("品質を下げて 400KB に収めた絵も true", async () => {
    // 雑音の粗さを 1・2・4 画素の升の順に試し、品質 82 では 400KB を超え、60 なら収まる物を使う
    let chosen: Buffer | null = null;
    for (const grain of [1, 2, 4]) {
      const raw = noiseRaw(ATLAS_SIZE, ATLAS_SIZE, grain, NOISE_SEED);
      const enc = (q: number) => sharp(raw, { raw: { width: ATLAS_SIZE, height: ATLAS_SIZE, channels: 3 } }).jpeg({ quality: q }).toBuffer();
      const q82 = (await enc(82)).length;
      const q60 = (await enc(60)).length;
      if (q82 > MAX_IMAGE_BYTES && q60 <= MAX_IMAGE_BYTES) {
        chosen = raw;
        break;
      }
    }
    if (chosen === null) throw new Error("試験の入力を作れなかった");

    // 64 席の全部に、その雑音を 128 角に切った絵を置く
    const posters: (Uint8Array | null)[] = [];
    for (let n = 0; n < SLOT_COUNT; n++) {
      const tile = await sharp(chosen, { raw: { width: ATLAS_SIZE, height: ATLAS_SIZE, channels: 3 } })
        .extract({ left: (n % 8) * 128, top: Math.floor(n / 8) * 128, width: 128, height: 128 })
        .png().toBuffer();
      posters.push(new Uint8Array(tile));
    }
    const atlas = await composeAtlas(posters);
    expect(atlas.length).toBeLessThanOrEqual(MAX_IMAGE_BYTES);
    expect(await atlasMatches(atlas, posters)).toBe(true);
  });

  it("席 63 だけに絵がある時も true", async () => {
    const posters = emptySlots();
    posters[63] = await solid(500, 700, [30, 200, 120]);
    const atlas = await composeAtlas(posters);
    expect(await atlasMatches(atlas, posters)).toBe(true);
    expect(await atlasMatches(atlas, emptySlots())).toBe(false);
  });

  it("壊れた絵が混ざる時は例外を投げずに false", async () => {
    const posters = emptySlots();
    const atlas = await composeAtlas(posters);
    const broken = emptySlots();
    broken[5] = new Uint8Array([1, 2, 3]);
    expect(await atlasMatches(atlas, broken)).toBe(false);
  });
});
