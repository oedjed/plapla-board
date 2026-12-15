import { IMAGE_FETCH_TIMEOUT_MS, MAX_SOURCE_IMAGE_BYTES, THUMB_PREFIX } from "./config";

// 本家と同じ厳しさで、元の文字列のまま確かめる（new URL に任せない）
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// 利用者の申請の画像（本家の lib/images/variants.ts の USER_TARGET と同じ）
const USER_TARGET = new RegExp(`^${UUID}/(?:${UUID}/)?${UUID}\\.jpg$`);
// 取り込みの画像（本家の lib/intake/intake-image-storage.ts の intakeImagePath の形。GIF は通さない）
const INTAKE_TARGET = new RegExp(`^${UUID}/${UUID}-[0-9a-f]{64}\\.(?:jpg|jpeg|png|webp)$`);
const BAD_CHARS = /[?#\s\x00-\x1f\x7f]/;
// 本家の lib/images/x-image.ts の X_MEDIA_URL_PATTERN と同じ
const X_MEDIA_URL = /^https:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_-]+\.(jpg|png)$/;

export type ImageKind = "jpeg" | "png" | "webp";
export type ImageFetch = {
  bytes: Uint8Array | null;            // 取れた時だけ
  status: number | null;               // HTTP の番号。関所で断った・通信の失敗は null
  kind: ImageKind | null;
  reason: "ok" | "blocked" | "http" | "too_large" | "not_image" | "network";
};

// 取りに行ってよい住所なら、取りに行く住所を返す。ほかは null
export function fetchUrlFor(src: string): string | null {
  if (typeof src !== "string") return null;
  const x = X_MEDIA_URL.exec(src);
  if (x !== null) {
    // 本家の xMediaSizedUrl(url, "m") と同じ（元が PNG なら PNG のまま）
    const dot = src.lastIndexOf(".");
    return `${src.slice(0, dot)}?format=${x[1]}&name=medium`;
  }
  if (BAD_CHARS.test(src)) return null;
  if (!src.startsWith(THUMB_PREFIX)) return null;
  const rest = src.slice(THUMB_PREFIX.length);
  if (USER_TARGET.test(rest) || INTAKE_TARGET.test(rest)) return src;
  return null;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);
}

// 本家の lib/intake/image-sniff.ts と同じ印（GIF は通さない）
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}

function fail(reason: ImageFetch["reason"], status: number | null): ImageFetch {
  return { bytes: null, status, kind: null, reason };
}

async function cancelBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // 捨てるだけなので、失敗しても構わない
  }
}

// 例外を投げない。住所は返り値にも文にも入れない
export async function fetchImageDetailed(src: string, fetchImpl: typeof fetch = fetch): Promise<ImageFetch> {
  const url = fetchUrlFor(src);
  if (url === null) return fail("blocked", null);
  try {
    const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
    const status = res.status;
    if (status !== 200) {
      await cancelBody(res);
      return fail("http", status);
    }
    const len = res.headers.get("content-length");
    if (len !== null && /^\d+$/.test(len.trim()) && Number(len.trim()) > MAX_SOURCE_IMAGE_BYTES) {
      await cancelBody(res);
      return fail("too_large", status);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body !== null) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_SOURCE_IMAGE_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // 打ち切るだけ
          }
          return fail("too_large", status);
        }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    const kind = sniffImage(bytes);
    if (kind === null) return fail("not_image", status);
    return { bytes, status, kind, reason: "ok" };
  } catch {
    return fail("network", null);
  }
}

export async function fetchImage(src: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array | null> {
  return (await fetchImageDetailed(src, fetchImpl)).bytes;
}
