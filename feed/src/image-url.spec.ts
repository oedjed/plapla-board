import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_IMAGE_BYTES, THUMB_PREFIX } from "./config";
import { fetchImage, fetchImageDetailed, fetchUrlFor, sniffImage } from "./image-url";

// 試験用のにせの名前だけを使う（本物の画像の住所・回の ID は書かない）
const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const U2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const HEX64 = "0".repeat(64);
const USER_NEW = `${THUMB_PREFIX}${U1}/${U2}/${U3}.jpg`;
const USER_OLD = `${THUMB_PREFIX}${U1}/${U2}.jpg`;
const X_JPG = "https://pbs.twimg.com/media/AAAAAAAA.jpg";
const X_PNG = "https://pbs.twimg.com/media/AAAAAAAA.png";

const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
const WEBP_HEAD = [0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56];
const GIF_HEAD = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00];

function bytes(a: number[]): Uint8Array {
  return new Uint8Array(a);
}

describe("fetchUrlFor", () => {
  it("利用者の申請の画像（今の形・古い形）はそのまま", () => {
    expect(fetchUrlFor(USER_NEW)).toBe(USER_NEW);
    expect(fetchUrlFor(USER_OLD)).toBe(USER_OLD);
  });

  it("取り込みの画像（.jpg・.jpeg・.png・.webp）はそのまま。.gif は null", () => {
    for (const ext of ["jpg", "jpeg", "png", "webp"]) {
      const u = `${THUMB_PREFIX}${U1}/${U2}-${HEX64}.${ext}`;
      expect(fetchUrlFor(u)).toBe(u);
    }
    expect(fetchUrlFor(`${THUMB_PREFIX}${U1}/${U2}-${HEX64}.gif`)).toBeNull();
  });

  it("置き場の中の別の形は null", () => {
    const cases = [
      `${THUMB_PREFIX}street/a/b.jpg`,
      `${THUMB_PREFIX}variants/v1/${U1}/${U2}.s.webp`,
      `${THUMB_PREFIX}${U1}/x.jpg`,
      `${THUMB_PREFIX}${U1.toUpperCase()}/${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/${U2}.png`,                       // 利用者の申請の画像は .jpg だけ
      `${THUMB_PREFIX}${U1}/${U2}-${"0".repeat(63)}.jpg`,     // 指紋が 64 字でない
      `${THUMB_PREFIX}${U1}/${U2}-${"A".repeat(64)}.jpg`,     // 指紋が大文字
      `${THUMB_PREFIX}${U1}/${U2}/${U3}/${U1}.jpg`,           // 深すぎる
    ];
    for (const u of cases) expect(fetchUrlFor(u), u).toBeNull();
  });

  it("X の .jpg・.png は大きさの指定つきに替える（元の拡張子のまま）", () => {
    expect(fetchUrlFor(X_JPG)).toBe("https://pbs.twimg.com/media/AAAAAAAA?format=jpg&name=medium");
    expect(fetchUrlFor(X_PNG)).toBe("https://pbs.twimg.com/media/AAAAAAAA?format=png&name=medium");
    expect(fetchUrlFor("https://pbs.twimg.com/media/Aa0_-z.jpg")).toBe("https://pbs.twimg.com/media/Aa0_-z?format=jpg&name=medium");
  });

  it("本家が断る形は null", () => {
    const host = "axtuksowhxtnlqsylyrb.supabase.co";
    const cases = [
      `${USER_OLD}?x=1`,
      `${USER_OLD}#a`,
      `${THUMB_PREFIX}${U1}/ ${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/${U2}.jpg `,
      `${THUMB_PREFIX}${U1}/${U2}.jpg\n`,
      `${THUMB_PREFIX}${U1}/\t${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/\u0000${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/\u007f${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/../${U2}.jpg`,
      `${THUMB_PREFIX}../event-thumbnails/${U1}/${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/%2e%2e/${U2}.jpg`,
      `${THUMB_PREFIX}${U1}/%2E%2E/${U2}.jpg`,
      THUMB_PREFIX,
      THUMB_PREFIX.replace(host, host.toUpperCase()) + `${U1}/${U2}.jpg`,
      THUMB_PREFIX.replace(host, host + ":443") + `${U1}/${U2}.jpg`,
      `${THUMB_PREFIX}${U1}\\${U2}.jpg`,
      `https://${host}/storage/v1/object/public/other-bucket/${U1}/${U2}.jpg`,
      `https://${host}/storage/v1/object/public/event-thumbnails-x/${U1}/${U2}.jpg`,
      THUMB_PREFIX.replace("https:", "http:") + `${U1}/${U2}.jpg`,
      THUMB_PREFIX.replace("https://", "https://user@") + `${U1}/${U2}.jpg`,
    ];
    for (const u of cases) expect(fetchUrlFor(u), JSON.stringify(u)).toBeNull();
  });

  it("X が断る形は null", () => {
    const cases = [
      "https://pbs.twimg.com/profile_images/AAAAAAAA.jpg",
      `${X_JPG}?format=jpg`,
      "https://pbs.twimg.com/media/AAAAAAAA?format=jpg&name=medium",
      "https://pbs.twimg.com/media/AAAAAAAA.gif",
      "https://pbs.twimg.com/media/AAAAAAAA.webp",
      "https://pbs.twimg.com/media/AAAAAAAA.JPG",
      "https://example.com/media/AAAAAAAA.jpg",
      "https://pbs.twimg.com.example.com/media/AAAAAAAA.jpg",
      "http://pbs.twimg.com/media/AAAAAAAA.jpg",
      "https://PBS.twimg.com/media/AAAAAAAA.jpg",
      "https://pbs.twimg.com/media/AAA.AAAA.jpg",
    ];
    for (const u of cases) expect(fetchUrlFor(u), u).toBeNull();
  });

  it("ほか（data:・空文字・URL でない文字）は null", () => {
    expect(fetchUrlFor("data:image/jpeg;base64,AAAA")).toBeNull();
    expect(fetchUrlFor("")).toBeNull();
    expect(fetchUrlFor("not a url")).toBeNull();
    expect(fetchUrlFor(`${U1}/${U2}.jpg`)).toBeNull();
  });
});

describe("sniffImage", () => {
  it("JPEG・PNG・WebP の頭はそれぞれ", () => {
    expect(sniffImage(bytes(JPEG_HEAD))).toBe("jpeg");
    expect(sniffImage(bytes(PNG_HEAD))).toBe("png");
    expect(sniffImage(bytes(WEBP_HEAD))).toBe("webp");
  });

  it("GIF の頭・<html・空・短すぎる物は null", () => {
    expect(sniffImage(bytes(GIF_HEAD))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("<html><body></body></html>"))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
    expect(sniffImage(bytes([0xff, 0xd8]))).toBeNull();
    expect(sniffImage(bytes([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]))).toBeNull();   // RIFF でも WEBP でない
  });
});

// 流れる本文。highWaterMark 0 にして、読まれた時だけ中身を出す
function streamOf(chunks: Uint8Array[], counter: { pulls: number }): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      counter.pulls++;
      if (i < chunks.length) controller.enqueue(chunks[i++]);
      else controller.close();
    },
  }, { highWaterMark: 0 });
}

describe("fetchImageDetailed", () => {
  it("関所で null の住所は、取りに行かずに blocked", async () => {
    const f = vi.fn();
    const out = await fetchImageDetailed(`${THUMB_PREFIX}street/a/b.jpg`, f as unknown as typeof fetch);
    expect(f).not.toHaveBeenCalled();
    expect(out).toEqual({ bytes: null, status: null, kind: null, reason: "blocked" });
  });

  it("404 は http", async () => {
    const f = vi.fn(async () => new Response("not found", { status: 404 }));
    const out = await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch);
    expect(out).toEqual({ bytes: null, status: 404, kind: null, reason: "http" });
  });

  it("転送の例外・時間切れの例外は network", async () => {
    const redirect = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await fetchImageDetailed(USER_OLD, redirect as unknown as typeof fetch))
      .toEqual({ bytes: null, status: null, kind: null, reason: "network" });
    const timeout = vi.fn(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    expect(await fetchImageDetailed(X_JPG, timeout as unknown as typeof fetch))
      .toEqual({ bytes: null, status: null, kind: null, reason: "network" });
  });

  it("本文を読む途中の例外も network", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new TypeError("terminated")); },
    }, { highWaterMark: 0 });
    const f = vi.fn(async () => new Response(body, { status: 200 }));
    expect((await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch)).reason).toBe("network");
  });

  it("content-length が 10MB より大きい時は、本文を読まずに too_large", async () => {
    const counter = { pulls: 0 };
    const body = streamOf([bytes(JPEG_HEAD)], counter);
    const f = vi.fn(async () => new Response(body, {
      status: 200,
      headers: { "content-length": String(MAX_SOURCE_IMAGE_BYTES + 1) },
    }));
    const out = await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch);
    expect(out).toEqual({ bytes: null, status: 200, kind: null, reason: "too_large" });
    expect(counter.pulls).toBe(0);
  });

  it("本文が流れながら 10MB を超えたら too_large（そこで打ち切る）", async () => {
    const counter = { pulls: 0 };
    const chunk = new Uint8Array(1_000_000);
    chunk.set(JPEG_HEAD);
    const chunks = Array.from({ length: 20 }, () => chunk);
    const f = vi.fn(async () => new Response(streamOf(chunks, counter), { status: 200 }));
    const out = await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch);
    expect(out).toEqual({ bytes: null, status: 200, kind: null, reason: "too_large" });
    expect(counter.pulls).toBeLessThanOrEqual(12);
  });

  it("ちょうど 10MB は通す", async () => {
    const counter = { pulls: 0 };
    const chunk = new Uint8Array(1_000_000);
    chunk.set(JPEG_HEAD);
    const chunks = Array.from({ length: 10 }, () => chunk);
    const f = vi.fn(async () => new Response(streamOf(chunks, counter), { status: 200 }));
    const out = await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch);
    expect(out.reason).toBe("ok");
    expect(out.bytes?.length).toBe(MAX_SOURCE_IMAGE_BYTES);
  });

  it("200 だが本文が <html> なら not_image", async () => {
    const f = vi.fn(async () => new Response("<html><body>hi</body></html>", { status: 200 }));
    const out = await fetchImageDetailed(USER_OLD, f as unknown as typeof fetch);
    expect(out).toEqual({ bytes: null, status: 200, kind: null, reason: "not_image" });
  });

  it("正しい 200 は ok・本文のバイト・kind。取りに行くのは関所が返した住所・転送は追わない・時間切れつき", async () => {
    const png = bytes(PNG_HEAD);
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(png, { status: 200 }));
    const out = await fetchImageDetailed(X_PNG, f as unknown as typeof fetch);
    expect(out.reason).toBe("ok");
    expect(out.status).toBe(200);
    expect(out.kind).toBe("png");
    expect(Array.from(out.bytes!)).toEqual(PNG_HEAD);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://pbs.twimg.com/media/AAAAAAAA?format=png&name=medium");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("fetchImage は bytes だけを返す", async () => {
    const f = vi.fn(async () => new Response(bytes(JPEG_HEAD), { status: 200 }));
    expect(Array.from((await fetchImage(USER_OLD, f as unknown as typeof fetch))!)).toEqual(JPEG_HEAD);
    const g = vi.fn(async () => new Response("x", { status: 500 }));
    expect(await fetchImage(USER_OLD, g as unknown as typeof fetch)).toBeNull();
  });
});
