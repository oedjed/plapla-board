import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ATLAS_SIZE, BG, POSTER_REV, SLOT_COUNT, THUMB_PREFIX, THUMB_SIZE, WALL_H, WALL_W } from "./config";
import { buildFeed, type Control } from "./feed";
import { blankPoster, composeAtlas } from "./images";
import type { Source, SourceEvent } from "./source";
import {
  atlasVersion,
  eventKey,
  posterVersion,
  serializeState,
  slotVersions,
  sourceKey,
  type HeldSlot,
  type Slot,
  type State,
} from "./state";
import { verifyOutput, verifyStateText } from "./verify";

// 試験用のにせの値だけを使う（本物の回の ID・画像の元の住所・鍵は書かない）
const NOW = 1797251520;
const EP = 37;
const GEN = 5;
const FORBIDDEN = "zzTESTFORBIDDENzz";
const CONTROL: Control = { min_board: 1, stop_below: 0, notice: "" };
const CATS = [{ id: 6, name: "DJ", slug: "dj" }];

type Fx = {
  feed: any; status: any; state: any; built: any;
  p: Uint8Array[]; atlas: Uint8Array; poster: Uint8Array; index: string;
  feedText?: string; stateText?: string; eventsText?: string;
  extraFiles?: Record<string, string>; removeFiles?: string[];
};

const roots: string[] = [];
let BLANK: Uint8Array;
let RED: Uint8Array;
let BLUE: Uint8Array;
let BASE: Fx;

function uuid(n: number): string {
  return `22222222-2222-4222-8222-${n.toString(16).padStart(12, "0")}`;
}

function srcOf(n: number): string {
  return `${THUMB_PREFIX}${uuid(n)}/${uuid(n + 500)}.jpg`;
}

function sha256(b: Uint8Array | string): string {
  return createHash("sha256").update(b).digest("hex");
}

async function solidJpeg(w: number, h: number, rgb: [number, number, number]): Promise<Uint8Array> {
  const img = sharp({ create: { width: w, height: h, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } });
  return new Uint8Array(await img.jpeg({ quality: 90 }).toBuffer());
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

// 青の上に、赤い細い線で字のような形を並べた絵
async function fineTextJpeg(): Promise<Uint8Array> {
  const w = 600;
  const h = 400;
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    raw[i * 3] = 0x10; raw[i * 3 + 1] = 0x20; raw[i * 3 + 2] = 0xd0;
  }
  const r = rng(7);
  for (let y = 8; y + 10 < h; y += 14) {
    for (let x = 6; x + 8 < w; x += 10) {
      for (let k = 0; k < 4; k++) {
        const x0 = x + Math.floor(r() * 8);
        const y0 = y + Math.floor(r() * 10);
        const len = 2 + Math.floor(r() * 6);
        const vertical = r() < 0.5;
        for (let j = 0; j < len; j++) {
          const px = vertical ? x0 : Math.min(x0 + j, w - 1);
          const py = vertical ? Math.min(y0 + j, h - 1) : y0;
          const o = (py * w + px) * 3;
          raw[o] = 0xe0; raw[o + 1] = 0x10; raw[o + 2] = 0x10;
        }
      }
    }
  }
  return new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer());
}

// 1 画素ごとに色の違う細かい柄
async function finePatternJpeg(): Promise<Uint8Array> {
  const w = 500;
  const h = 700;
  const raw = Buffer.alloc(w * h * 3);
  const r = rng(11);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(r() * 256);
  return new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 85 }).toBuffer());
}

async function dims(b: Uint8Array): Promise<{ w: number; h: number }> {
  const m = await sharp(b).metadata();
  return { w: m.width as number, h: m.height as number };
}

function heldFor(n: number, poster: Uint8Array, d: { w: number; h: number }): HeldSlot {
  const sha = sha256(poster);
  return { ev: eventKey(uuid(n)), k: sourceKey(srcOf(n)), iv: posterVersion(sha), sha, w: d.w, h: d.h, fails: 0 };
}

// 回 A（席 0）・回 B（席 5）・回 C（画像なし）。席 9 は空けた・席 10 は確かめた後の待ち
async function makeFixture(posterA: Uint8Array, posterB: Uint8Array): Promise<Fx> {
  const slots: Slot[] = Array<Slot>(SLOT_COUNT).fill(null);
  slots[0] = heldFor(1, posterA, await dims(posterA));
  slots[5] = heldFor(2, posterB, await dims(posterB));
  slots[9] = { released_at: NOW - 100, released_gen: GEN };
  slots[10] = { free_at: NOW + 1000 };
  const state: State = { v: 1, gen: GEN, ep: EP, committed_at: NOW, poster_rev: POSTER_REV, slots };
  const events: SourceEvent[] = [1, 2, 3].map((n) => ({
    id: uuid(n), t: `題名${n}`, s: NOW + n * 3600, e: NOW + n * 3600 + 7200, c: [6],
    it: null, pf: ["pc"], acc: null, d: "説明", sid: null, img_src: n < 3 ? srcOf(n) : null,
  }));
  const source: Source = { now: NOW, total: 3, categories: CATS, events, dropped: 0 };
  const av = atlasVersion(slotVersions(state));
  const feed = buildFeed(source, { events, shortened: 0, cut: 0 }, state, CONTROL, av, EP, NOW);
  const posters: (Uint8Array | null)[] = Array<Uint8Array | null>(SLOT_COUNT).fill(null);
  posters[0] = posterA;
  posters[5] = posterB;
  const atlas = await composeAtlas(posters);
  const poster = new Uint8Array(await sharp({ create: { width: WALL_W, height: WALL_H, channels: 3, background: BG } }).png().toBuffer());
  const p = Array.from({ length: SLOT_COUNT }, (_, n) => (n === 0 ? posterA : n === 5 ? posterB : BLANK));
  const status = {
    v: 1, ts: NOW, gen: GEN, disabled: false, events: 3, total: 3, truncated: false, shortened: 0, cut: 0,
    dropped: 0, candidates: 2, with_image: 2, image_failed: 0, image_skipped: 0, released_oldest: 100,
  };
  const built = { v: 1, ts: NOW, keys: events.map((e) => eventKey(e.id)) };
  return {
    feed: structuredClone(feed), status, state: structuredClone(state), built, p, atlas, poster,
    index: "<!doctype html><html lang=\"ja\"><body><p>テスト</p></body></html>\n",
  };
}

function clone(fx: Fx): Fx {
  return {
    ...fx,
    feed: structuredClone(fx.feed), status: structuredClone(fx.status),
    state: structuredClone(fx.state), built: structuredClone(fx.built), p: [...fx.p],
  };
}

async function write(fx: Fx): Promise<{ out: string; stateFile: string; eventsFile: string }> {
  const root = await mkdtemp(join(tmpdir(), "verify-"));
  roots.push(root);
  const out = join(root, "out");
  await mkdir(join(out, "v1", "p"), { recursive: true });
  await writeFile(join(out, "index.html"), fx.index);
  await writeFile(join(out, "v1", "feed.json"), fx.feedText ?? JSON.stringify(fx.feed));
  await writeFile(join(out, "v1", "status.json"), JSON.stringify(fx.status));
  await writeFile(join(out, "v1", "atlas.jpg"), fx.atlas);
  await writeFile(join(out, "v1", "poster-ja.png"), fx.poster);
  for (let n = 0; n < SLOT_COUNT; n++) {
    await writeFile(join(out, "v1", "p", `${String(n).padStart(2, "0")}.jpg`), fx.p[n]);
  }
  for (const [name, text] of Object.entries(fx.extraFiles ?? {})) await writeFile(join(out, name), text);
  for (const name of fx.removeFiles ?? []) await rm(join(out, name));
  const stateFile = join(root, "state.json");
  const eventsFile = join(root, "events.json");
  await writeFile(stateFile, fx.stateText ?? serializeState(fx.state as State));
  await writeFile(eventsFile, fx.eventsText ?? JSON.stringify(fx.built) + "\n");
  return { out, stateFile, eventsFile };
}

async function verifyFx(fx: Fx, ep: unknown = EP, forbidden: string[] = [FORBIDDEN]): Promise<{ stateSha: string; eventsSha: string }> {
  const w = await write(fx);
  return verifyOutput(w.out, w.stateFile, w.eventsFile, ep as number, BLANK, forbidden);
}

async function expectBad(fx: Fx, re?: RegExp): Promise<void> {
  await expect(verifyFx(fx)).rejects.toThrow(re ?? /./);
}

// atlas の作り方（composeAtlas）をまねて、升 9 に 8×8 の白だけを足した物
async function atlasWithWhiteSpeck(posterA: Uint8Array, posterB: Uint8Array): Promise<Uint8Array> {
  const cell = async (p: Uint8Array, n: number): Promise<OverlayOptions> => {
    const { data, info } = await sharp(p)
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: "cover", position: "centre" })
      .flatten({ background: BG })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { input: data, raw: { width: info.width, height: info.height, channels: info.channels }, left: (n % 8) * THUMB_SIZE, top: Math.floor(n / 8) * THUMB_SIZE };
  };
  const white = Buffer.alloc(8 * 8 * 3, 255);
  const comps = [
    await cell(posterA, 0),
    await cell(posterB, 5),
    { input: white, raw: { width: 8, height: 8, channels: 3 as const }, left: (9 % 8) * THUMB_SIZE + 60, top: Math.floor(9 / 8) * THUMB_SIZE + 60 },
  ];
  const data = await sharp({ create: { width: ATLAS_SIZE, height: ATLAS_SIZE, channels: 3, background: BG } })
    .composite(comps)
    .jpeg({ quality: 82 })
    .toBuffer();
  return new Uint8Array(data);
}

beforeAll(async () => {
  BLANK = await blankPoster();
  RED = await solidJpeg(256, 256, [200, 30, 30]);
  BLUE = await solidJpeg(256, 256, [30, 30, 200]);
  BASE = await makeFixture(RED, BLUE);
}, 60_000);

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

describe("verifyOutput", { timeout: 60_000 }, () => {
  it("正しい出力は通る", async () => {
    await expect(verifyFx(clone(BASE))).resolves.toBeDefined();
  });

  it("ファイルが 1 つ足りない・余計なファイルがある", async () => {
    await expectBad({ ...clone(BASE), removeFiles: ["v1/p/63.jpg"] });
    await expectBad({ ...clone(BASE), extraFiles: { "v1/extra.txt": "x" } });
  });

  it("feed.json が 300,000 バイトを超える・一番上に知らない鍵・回に知らない鍵（img_src）", async () => {
    const big = clone(BASE);
    big.feedText = JSON.stringify(big.feed) + " ".repeat(300_001);
    await expectBad(big, /bytes/);
    const top = clone(BASE);
    top.feed.extra = 1;
    await expectBad(top);
    const evKey = clone(BASE);
    evKey.feed.events[0].img_src = srcOf(1);
    await expectBad(evKey);
  });

  it("値の型が違う", async () => {
    const cases: ((f: any) => void)[] = [
      (f) => { f.disabled = "false"; },
      (f) => { f.disabled = true; },
      (f) => { f.events[2].grp = "x"; },
      (f) => { f.notice = "あ".repeat(121); },
      (f) => { f.notice = "お\u{9}知らせ"; },
      (f) => { f.generated_at = "2026-12-14T12:32:01Z"; },
      (f) => { f.events[2].t = ""; },
      (f) => { f.events[2].pf = ["vr"]; },
      (f) => { f.events[2].sid = "not-a-uuid"; },
      (f) => { f.events[2].it = "a".repeat(51); },
      (f) => { f.categories[0].id = "6"; },
      (f) => { f.events[2].c = [0]; },
    ];
    for (const change of cases) {
      const fx = clone(BASE);
      change(fx.feed);
      await expectBad(fx);
    }
  });

  it("img が 64・同じ img が 2 回・img があるのに iv が null・iw が 769", async () => {
    const a = clone(BASE);
    a.feed.events[0].img = 64;
    await expectBad(a);
    const b = clone(BASE);
    Object.assign(b.feed.events[2], { img: 0, iv: b.feed.events[0].iv, iw: 256, ih: 256 });
    await expectBad(b);
    const c = clone(BASE);
    c.feed.events[0].iv = null;
    await expectBad(c);
    const d = clone(BASE);
    d.feed.events[0].iw = 769;
    await expectBad(d);
  });

  it("使っている席の絵が iw と違う幅・控えの w と違う幅", async () => {
    const a = clone(BASE);
    a.feed.events[0].iw = 255;
    await expectBad(a);
    const b = clone(BASE);
    b.state.slots[0].w = 255;
    await expectBad(b);
  });

  it("同じ大きさの絵を 2 つの席で入れ替える（控えの sha と合わない）", async () => {
    const fx = clone(BASE);
    [fx.p[0], fx.p[5]] = [fx.p[5], fx.p[0]];
    await expectBad(fx, /sha|SHA/);
  });

  it("iv・av の食い違い・iv をそろえて間違える・poster_rev が違う", async () => {
    const a = clone(BASE);
    a.feed.events[0].iv = "deadbeef";
    await expectBad(a);
    const b = clone(BASE);
    b.feed.av = b.feed.av === "00000000" ? "00000001" : "00000000";
    await expectBad(b);
    const c = clone(BASE);
    c.feed.events[0].iv = "deadbeef";
    c.state.slots[0].iv = "deadbeef";
    c.feed.av = atlasVersion(slotVersions(c.state as State));
    await expectBad(c, /posterVersion|iv/);
    const d = clone(BASE);
    d.state.poster_rev = POSTER_REV + 1;
    await expectBad(d);
  });

  it("まとめた絵の中で 2 つの席を入れ替える", async () => {
    const fx = clone(BASE);
    const posters: (Uint8Array | null)[] = Array<Uint8Array | null>(SLOT_COUNT).fill(null);
    posters[0] = BLUE;
    posters[5] = RED;
    fx.atlas = await composeAtlas(posters);
    await expectBad(fx, /atlas/);
  });

  it("使っていない席の所に絵が残っている（丸ごと・8×8 の白だけ）", async () => {
    const whole = clone(BASE);
    const posters: (Uint8Array | null)[] = Array<Uint8Array | null>(SLOT_COUNT).fill(null);
    posters[0] = RED;
    posters[5] = BLUE;
    posters[9] = RED;
    whole.atlas = await composeAtlas(posters);
    await expectBad(whole, /atlas/);
    const speck = clone(BASE);
    speck.atlas = await atlasWithWhiteSpeck(RED, BLUE);
    await expectBad(speck, /atlas/);
  });

  it("濃い色の細かい文字の絵と、細かい柄の絵を、正しく組んだ出力は通る", async () => {
    const fx = await makeFixture(await fineTextJpeg(), await finePatternJpeg());
    await expect(verifyFx(fx)).resolves.toBeDefined();
  });

  it("使っていない席が空の絵でない・atlas.jpg が 512×512・p/00.jpg が PNG", async () => {
    const a = clone(BASE);
    a.p[9] = RED;
    await expectBad(a);
    const b = clone(BASE);
    b.atlas = new Uint8Array(await sharp(BASE.atlas).resize(512, 512).jpeg().toBuffer());
    await expectBad(b);
    const c = clone(BASE);
    c.p[0] = new Uint8Array(await sharp(RED).png().toBuffer());
    await expectBad(c);
  });

  it("壁のポスターが、途中で切れた PNG・違う大きさ・JPEG・重すぎる", async () => {
    await expectBad({ ...clone(BASE), poster: BASE.poster.subarray(0, Math.floor(BASE.poster.length / 2)) }, /^verify: poster-ja\.png is not a 1024x1448 PNG$/);
    const small = new Uint8Array(await sharp({ create: { width: WALL_W, height: WALL_W, channels: 3, background: BG } }).png().toBuffer());
    await expectBad({ ...clone(BASE), poster: small }, /^verify: poster-ja\.png is not a 1024x1448 PNG$/);
    await expectBad({ ...clone(BASE), poster: await solidJpeg(WALL_W, WALL_H, [1, 2, 3]) }, /^verify: poster-ja\.png is not a 1024x1448 PNG$/);
    const r = rng(13);
    const raw = Buffer.alloc(WALL_W * WALL_H * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(r() * 256);
    const heavy = new Uint8Array(await sharp(raw, { raw: { width: WALL_W, height: WALL_H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer());
    await expectBad({ ...clone(BASE), poster: heavy }, /^verify: poster-ja\.png is larger than 1000000 bytes$/);
  });

  it("控えの sha が絵と違う・控えで絵を持つ席を feed.json が使っていない・gen が違う", async () => {
    const a = clone(BASE);
    const otherSha = sha256("other");
    a.state.slots[0].sha = otherSha;
    a.state.slots[0].iv = posterVersion(otherSha);
    a.feed.events[0].iv = posterVersion(otherSha);
    a.feed.av = atlasVersion(slotVersions(a.state as State));
    await expectBad(a);
    const b = clone(BASE);
    Object.assign(b.feed.events[1], { img: null, iv: null, iw: null, ih: null });
    b.status.with_image = 1;
    await expectBad(b);
    const c = clone(BASE);
    c.state.gen = GEN + 1;
    await expectBad(c);
  });

  it("status.json の数が合わない", async () => {
    const cases: ((s: any) => void)[] = [
      (s) => { s.events = 2; },
      (s) => { s.ts = NOW - 1; },
      (s) => { s.v = 0; },
      (s) => { s.cut = 1; },
      (s) => { s.truncated = true; },
    ];
    for (const change of cases) {
      const fx = clone(BASE);
      change(fx.status);
      await expectBad(fx);
    }
  });

  it("status.json に supabase.co・index.html に /storage/v1/", async () => {
    const a = clone(BASE);
    a.status.note = "supabase.co";
    await expectBad(a, /forbidden/);
    const b = clone(BASE);
    b.index = "<!doctype html><p>/storage/v1/</p>\n";
    await expectBad(b, /forbidden/);
  });

  it("img_ttl が 12 時間を超える", async () => {
    const fx = clone(BASE);
    fx.feed.img_ttl = 12 * 3600 + 1;
    await expectBad(fx);
  });

  it("回の説明・題名・参加の形に住所や鍵の形の文字があっても通る（利用者の文字では止めない）", async () => {
    const fx = clone(BASE);
    const s = "https://pbs.twimg.com/media/x.jpg supabase.co eyJhbGci";
    fx.feed.events[2].d = s;
    fx.feed.events[2].t = s;
    fx.feed.events[2].it = "https://pbs.twimg.com/media/x.jpg";
    fx.feed.events[1].d = `チラシ ${srcOf(2)}`;
    await expect(verifyFx(fx)).resolves.toBeDefined();
  });

  it("forbidden の値が回の説明・題名の中にあっても通る", async () => {
    const fx = clone(BASE);
    fx.feed.events[0].t = `題名 ${FORBIDDEN}`;
    fx.feed.events[1].d = `説明 ${FORBIDDEN}`;
    await expect(verifyFx(fx)).resolves.toBeDefined();
  });

  it("forbidden の値が index.html・status.json の中にある時は例外。例外の文にその値が無い", async () => {
    const a = clone(BASE);
    a.index = `<!doctype html><p>${FORBIDDEN}</p>\n`;
    const b = clone(BASE);
    b.status.note = FORBIDDEN;
    for (const fx of [a, b]) {
      const err = await verifyFx(fx).then(() => null, (e: unknown) => e as Error);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/forbidden/);
      expect((err as Error).message).not.toContain(FORBIDDEN);
    }
  });

  it("配る回の一覧が feed.json と合わない", async () => {
    const cases: ((b: any) => void)[] = [
      (b) => { b.keys.splice(2, 1); },
      (b) => { b.keys[2] = eventKey(uuid(99)); },
      (b) => { [b.keys[0], b.keys[1]] = [b.keys[1], b.keys[0]]; },
      (b) => { b.ts = NOW - 1; },
      (b) => { b.keys = []; },
    ];
    for (const change of cases) {
      const fx = clone(BASE);
      change(fx.built);
      await expectBad(fx);
    }
  });

  it("書いたファイルだけが違う（verifyOutput はファイルを読む）", async () => {
    const a = clone(BASE);
    a.eventsText = JSON.stringify({ ...BASE.built, keys: BASE.built.keys.slice(0, 2) }) + "\n";
    await expectBad(a);
    const b = clone(BASE);
    const st = structuredClone(BASE.state);
    st.slots[0].sha = sha256("changed");
    b.stateText = serializeState(st as State);
    await expectBad(b);
  });

  it("返す印が 2 つのファイルの shasum -a 256 と同じ", async () => {
    const w = await write(clone(BASE));
    const r = await verifyOutput(w.out, w.stateFile, w.eventsFile, EP, BLANK, [FORBIDDEN]);
    const shasum = (f: string): string => execFileSync("shasum", ["-a", "256", f], { encoding: "utf8" }).split(" ")[0];
    expect(r.stateSha).toBe(shasum(w.stateFile));
    expect(r.eventsSha).toBe(shasum(w.eventsFile));
    expect(r.stateSha).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ep が渡した値と違う・0・文字", async () => {
    await expect(verifyFx(clone(BASE), EP + 1)).rejects.toThrow();
    const zero = clone(BASE);
    zero.feed.ep = 0;
    zero.state.ep = 0;
    await expect(verifyFx(zero, 0)).rejects.toThrow();
    const str = clone(BASE);
    str.feed.ep = String(EP);
    await expectBad(str);
  });

  it("運営の文字（notice・カテゴリ）は確かめる", async () => {
    const a = clone(BASE);
    a.feed.notice = "supabase.co";
    await expectBad(a, /forbidden/);
    const b = clone(BASE);
    b.feed.categories[0].ja = "sb_publishable_x";
    await expectBad(b, /forbidden/);
    const c = clone(BASE);
    c.feed.notice = `お知らせ ${FORBIDDEN}`;
    const err = await verifyFx(c).then(() => null, (e: unknown) => e as Error);
    expect((err as Error).message).toMatch(/forbidden/);
    expect((err as Error).message).not.toContain(FORBIDDEN);
  });

  it("題名が空白だけ・説明にタブの文字", async () => {
    const a = clone(BASE);
    a.feed.events[2].t = " \n ";
    await expectBad(a);
    const b = clone(BASE);
    b.feed.events[2].d = "説\u{9}明";
    await expectBad(b);
  });
});

describe("verifyStateText", () => {
  it("正しい控えは通る", () => {
    expect(() => verifyStateText(serializeState(BASE.state as State))).not.toThrow();
  });

  it("https://… 入り・supabase.co 入り・知らない鍵は例外", () => {
    const text = serializeState(BASE.state as State);
    const withHttps = text.replace("{\n", "{\n \"note\": \"https://example.invalid/a\",\n");
    const withSupabase = text.replace("{\n", "{\n \"note\": \"supabase.co\",\n");
    const unknown = text.replace("{\n", "{\n \"extra\": 1,\n");
    for (const t of [withHttps, withSupabase, unknown]) expect(() => verifyStateText(t)).toThrow();
  });
});
