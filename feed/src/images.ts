import sharp, { type OverlayOptions } from "sharp";
import {
  ATLAS_SIZE,
  BG,
  MAX_IMAGE_BYTES,
  MAX_INPUT_PIXELS,
  MAX_INPUT_SIDE,
  POSTER_MAX_SIDE,
  POSTER_MIN_SIDE,
  SLOT_COUNT,
  THUMB_SIZE,
} from "./config";

const INPUT_OPTIONS = { failOn: "warning", limitInputPixels: MAX_INPUT_PIXELS, animated: false } as const;
const POSTER_QUALITIES = [80, 70, 60];
const ATLAS_QUALITIES = [82, 70, 60];
const BLANK_SIZE = 8;
const ATLAS_COLUMNS = ATLAS_SIZE / THUMB_SIZE;   // 8

// metadata の値だけで断る（幅か高さが読めない・MAX_INPUT_SIDE を超える・コマが 2 つ以上）
export function rejectByMetadata(meta: { width?: number; height?: number; pages?: number }): boolean {
  const { width, height, pages } = meta;
  if (typeof width !== "number" || typeof height !== "number") return true;
  if (width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE) return true;
  if (typeof pages === "number" && pages >= 2) return true;
  return false;
}

// 縮めた絵（最初の版は、これがそのまま完成のファイル）。読めない物・警告の出る物・条件に合わない物は null
export async function toPoster(input: Uint8Array): Promise<{ jpeg: Uint8Array; w: number; h: number } | null> {
  try {
    const meta = await sharp(input, INPUT_OPTIONS).metadata();
    if (rejectByMetadata(meta)) return null;
    for (const quality of POSTER_QUALITIES) {
      // 付帯情報（Exif など）は残さない（sharp の既定）
      const { data, info } = await sharp(input, INPUT_OPTIONS)
        .rotate()
        .resize({ width: POSTER_MAX_SIDE, height: POSTER_MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .flatten({ background: BG })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (Math.min(info.width, info.height) < POSTER_MIN_SIDE) return null;
      if (data.length <= MAX_IMAGE_BYTES) return { jpeg: new Uint8Array(data), w: info.width, h: info.height };
    }
    return null;
  } catch {
    return null;
  }
}

// 8×8・地の色の JPEG。使うのは make-stopped だけ（ふだんの生成は stopped/blank.jpg を読む）
export async function blankPoster(): Promise<Uint8Array> {
  const data = await sharp({ create: { width: BLANK_SIZE, height: BLANK_SIZE, channels: 3, background: BG } })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(data);
}

// 長さ SLOT_COUNT。番号 n の席は 列 = n % 8・行 = floor(n / 8)（行は上から）。null の席は地のまま。同じ入力から同じバイトが出る
export async function composeAtlas(posters: (Uint8Array | null)[]): Promise<Uint8Array> {
  if (posters.length !== SLOT_COUNT) throw new Error(`images: composeAtlas needs ${SLOT_COUNT} slots, got ${posters.length}`);
  const composites: OverlayOptions[] = [];
  for (let n = 0; n < SLOT_COUNT; n++) {
    const p = posters[n];
    if (p === null) continue;
    // 升の絵は生のバイトで重ねる（JPEG に一度戻して画質を落とさない）
    const { data, info } = await sharp(p)
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: "cover", position: "centre" })
      .flatten({ background: BG })
      .raw()
      .toBuffer({ resolveWithObject: true });
    composites.push({
      input: data,
      raw: { width: info.width, height: info.height, channels: info.channels },
      left: (n % ATLAS_COLUMNS) * THUMB_SIZE,
      top: Math.floor(n / ATLAS_COLUMNS) * THUMB_SIZE,
    });
  }
  for (const quality of ATLAS_QUALITIES) {
    const data = await sharp({ create: { width: ATLAS_SIZE, height: ATLAS_SIZE, channels: 3, background: BG } })
      .composite(composites)
      .jpeg({ quality })
      .toBuffer();
    if (data.length <= MAX_IMAGE_BYTES) return new Uint8Array(data);
  }
  throw new Error(`images: atlas is larger than ${MAX_IMAGE_BYTES} bytes even at the lowest quality`);
}

// その形式の絵として最後まで読めれば幅と高さ。読めなければ null
async function inspect(bytes: Uint8Array, format: "jpeg" | "png", head: number[]): Promise<{ w: number; h: number } | null> {
  if (!head.every((b, i) => bytes[i] === b)) return null;
  try {
    const meta = await sharp(bytes, { failOn: "warning" }).metadata();
    if (meta.format !== format || typeof meta.width !== "number" || typeof meta.height !== "number") return null;
    // 頭だけでなく、中身も最後まで読めるか
    const { info } = await sharp(bytes, { failOn: "warning" }).raw().toBuffer({ resolveWithObject: true });
    if (info.width !== meta.width || info.height !== meta.height) return null;
    return { w: meta.width, h: meta.height };
  } catch {
    return null;
  }
}

export async function inspectJpeg(bytes: Uint8Array): Promise<{ w: number; h: number } | null> {
  return inspect(bytes, "jpeg", [0xff, 0xd8, 0xff]);
}

export async function inspectPng(bytes: Uint8Array): Promise<{ w: number; h: number } | null> {
  return inspect(bytes, "png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

// composeAtlas(posters) をもう一度作り、atlas と 1 バイトも違わなければ true（色の差の大きさでは見ない）
export async function atlasMatches(atlas: Uint8Array, posters: (Uint8Array | null)[]): Promise<boolean> {
  if (posters.length !== SLOT_COUNT) return false;
  let again: Uint8Array;
  try {
    again = await composeAtlas(posters);
  } catch {
    return false;
  }
  return Buffer.from(again.buffer, again.byteOffset, again.byteLength)
    .equals(Buffer.from(atlas.buffer, atlas.byteOffset, atlas.byteLength));
}
