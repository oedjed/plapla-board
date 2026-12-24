import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BG, PUBLISHED_BUDGET_MS, POSTER_REV, SLOT_COUNT, THUMB_PREFIX, WALL_H, WALL_W } from "./config";
import { parsePublishedFeed, runBuild, type BuildDeps, type BuildReport, type PublishedFeed, type PublishedImage } from "./build";
import type { Control } from "./feed";
import { blankPoster, composeAtlas, toPoster } from "./images";
import type { BuiltEvents } from "./recheck";
import type { Source, SourceEvent } from "./source";
import { emptyState, eventKey, posterVersion, sourceKey, type HeldSlot, type Slot, type State } from "./state";
import { verifyOutput } from "./verify";

// 試験用のにせの値だけを使う（本物の回の ID・画像の元の住所・鍵は書かない）。外とのやり取りは全部にせ物
const NOW = 1797251520;
const HOUR = 3600;
const DAY = 86400;
const EP = 37;
const KEY = "sb_publishable_TESTONLY0000";
const CONTROL: Control = { min_board: 1, stop_below: 0, notice: "" };
const CATS = [{ id: 6, name: "DJ", slug: "dj" }];
const COOLDOWN = 48 * HOUR;

const roots: string[] = [];
let BLANK: Uint8Array;
let SITE_DIR: string;
let WALL: Uint8Array;   // 壁のポスターのにせ物（地の色だけ）
const pictures = new Map<number, Uint8Array>();

function uuid(n: number): string {
  return `33333333-3333-4333-8333-${n.toString(16).padStart(12, "0")}`;
}

function srcOf(n: number, variant = 0): string {
  return `${THUMB_PREFIX}${uuid(n)}/${uuid(100000 + n + variant * 1000)}.jpg`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function sha256(b: Uint8Array | string): string {
  return createHash("sha256").update(b).digest("hex");
}

function ev(n: number, over: Partial<SourceEvent> = {}): SourceEvent {
  return {
    id: uuid(n), t: `題名${n}`, s: NOW + HOUR + n * 60, e: NOW + 3 * HOUR + n * 60, c: [6],
    it: null, pf: ["pc"], acc: null, d: "説明", sid: null, img_src: srcOf(n), ...over,
  };
}

// 始まりが遠い回（何日たっても候補のまま）
function farEv(n: number, over: Partial<SourceEvent> = {}): SourceEvent {
  return ev(n, { s: NOW + 5 * DAY + n * 60, e: NOW + 5 * DAY + n * 60 + 2 * HOUR, ...over });
}

function source(events: SourceEvent[], over: Partial<Source> = {}): Source {
  return { now: NOW, total: events.length, categories: CATS, events, dropped: 0, ...over };
}

// 64×64 の、番号ごとに色の違う絵
async function picture(seed: number): Promise<Uint8Array> {
  const hit = pictures.get(seed);
  if (hit !== undefined) return hit;
  const rgb = { r: (seed * 53) % 200 + 30, g: (seed * 97) % 200 + 30, b: (seed * 31) % 200 + 30 };
  const b = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: rgb } }).jpeg({ quality: 90 }).toBuffer());
  pictures.set(seed, b);
  return b;
}

async function wallPng(background: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: WALL_W, height: WALL_H, channels: 3, background } }).png().toBuffer());
}

function loader(reg: Map<string, Uint8Array | null>): ReturnType<typeof vi.fn> & ((src: string) => Promise<Uint8Array | null>) {
  return vi.fn(async (src: string) => reg.get(src) ?? null) as never;
}

async function registry(pairs: [string, number][]): Promise<Map<string, Uint8Array | null>> {
  const m = new Map<string, Uint8Array | null>();
  for (const [s, seed] of pairs) m.set(s, await picture(seed));
  return m;
}

type Paths = { root: string; outDir: string; stateOutFile: string; eventsOutFile: string };
type RunOpts = {
  source: Source; prev?: State; ep?: number; nowSec?: number; nowMs?: () => number;
  loadImage?: (src: string) => Promise<Uint8Array | null>;
  loadPublished?: (slot: number) => Promise<PublishedImage>;
  loadPublishedFeed?: (nowSec: number) => Promise<PublishedFeed>;
  images?: BuildDeps["images"];
  drawWall?: BuildDeps["drawWall"];
  prepare?: (p: Paths) => Promise<void>;
};
type Run = { report: BuildReport; paths: Paths; feed: any; feedText: string; state: State; stateText: string; built: BuiltEvents; eventsText: string };

async function newPaths(): Promise<Paths> {
  const root = await mkdtemp(join(tmpdir(), "build-"));
  roots.push(root);
  return { root, outDir: join(root, "dist"), stateOutFile: join(root, "state-out", "state.json"), eventsOutFile: join(root, "state-out", "events.json") };
}

function makeDeps(o: RunOpts, p: Paths): BuildDeps {
  return {
    loadSource: async () => o.source,
    prevState: o.prev ?? emptyState(),
    loadPublished: o.loadPublished ?? (async () => ({ status: "missing" })),
    loadPublishedFeed: o.loadPublishedFeed ?? (async () => ({ status: "missing" })),
    loadImage: o.loadImage ?? (async () => null),
    images: o.images ?? { toPoster, composeAtlas },
    drawWall: o.drawWall ?? (async () => WALL),
    blank: BLANK,
    forbidden: [KEY],
    control: CONTROL,
    ep: o.ep ?? EP,
    outDir: p.outDir,
    stateOutFile: p.stateOutFile,
    eventsOutFile: p.eventsOutFile,
    siteDir: SITE_DIR,
    nowSec: o.nowSec ?? o.source.now,
    nowMs: o.nowMs ?? (() => 0),
  };
}

async function run(o: RunOpts): Promise<Run> {
  const p = await newPaths();
  await o.prepare?.(p);
  const report = await runBuild(makeDeps(o, p));
  const feedText = await readFile(join(p.outDir, "v1", "feed.json"), "utf8");
  const stateText = await readFile(p.stateOutFile, "utf8");
  const eventsText = await readFile(p.eventsOutFile, "utf8");
  return {
    report, paths: p, feed: JSON.parse(feedText), feedText,
    state: JSON.parse(stateText) as State, stateText, built: JSON.parse(eventsText) as BuiltEvents, eventsText,
  };
}

function expectNothing(p: Paths): void {
  expect(existsSync(p.outDir)).toBe(false);
  expect(existsSync(p.stateOutFile)).toBe(false);
  expect(existsSync(p.eventsOutFile)).toBe(false);
}

async function runFails(o: RunOpts, re?: RegExp): Promise<Paths> {
  const p = await newPaths();
  await o.prepare?.(p);
  await expect(runBuild(makeDeps(o, p))).rejects.toThrow(re ?? /./);
  return p;
}

async function slotFile(r: Run, n: number): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(r.paths.outDir, "v1", "p", `${pad(n)}.jpg`)));
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

// 前の実行の出力を、自分の Pages として返すにせ物
function publishedFrom(r: Run): Pick<RunOpts, "loadPublished" | "loadPublishedFeed"> {
  return {
    loadPublished: async (n) => ({ status: "ok", bytes: await slotFile(r, n) }),
    loadPublishedFeed: async (now) => ({ status: "ok", ...parsePublishedFeed(r.feedText, now) }),
  };
}

function feedText(o: { ep: number; ts: number; gen: number; disabled?: boolean; used?: number[] }): string {
  return JSON.stringify({ v: 1, ep: o.ep, ts: o.ts, gen: o.gen, disabled: o.disabled ?? false, events: (o.used ?? []).map((img) => ({ img })) });
}

function fixedFeed(text: string): (now: number) => Promise<PublishedFeed> {
  return async (now) => ({ status: "ok", ...parsePublishedFeed(text, now) });
}

function heldOf(s: Slot): HeldSlot {
  if (s === null || !("ev" in s)) throw new Error("not a held slot");
  return s;
}

function fakeHeld(n: number, over: Partial<HeldSlot> = {}): HeldSlot {
  const sha = sha256(`file-${n}`);
  return { ev: eventKey(uuid(n)), k: sourceKey(srcOf(n)), iv: posterVersion(sha), sha, w: 64, h: 64, fails: 0, ...over };
}

function stateWith(gen: number, slots: Record<number, Slot>, over: Partial<State> = {}): State {
  const s = Array<Slot>(SLOT_COUNT).fill(null);
  for (const [k, v] of Object.entries(slots)) s[Number(k)] = v;
  return { v: 1, gen, ep: EP - 1, committed_at: NOW - 1800, poster_rev: POSTER_REV, slots: s, ...over };
}

beforeAll(async () => {
  BLANK = await blankPoster();
  const root = await mkdtemp(join(tmpdir(), "build-fixed-"));
  roots.push(root);
  SITE_DIR = join(root, "site");
  await mkdir(SITE_DIR);
  await writeFile(join(SITE_DIR, "index.html"), "<!doctype html><html lang=\"ja\"><body><p>テスト</p></body></html>\n");
  WALL = await wallPng(BG);
}, 60_000);

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

describe("parsePublishedFeed", () => {
  const ok = { v: 1, ep: 3, gen: 2, disabled: false, ts: NOW, events: [{ img: 4 }, { img: null }] };

  it("正しい物を読む", () => {
    const r = parsePublishedFeed(JSON.stringify(ok), NOW);
    expect(r.ts).toBe(NOW);
    expect(r.ep).toBe(3);
    expect(r.gen).toBe(2);
    expect(r.disabled).toBe(false);
    expect([...r.usedSlots]).toEqual([4]);
  });

  it("10 分ちょうど先は通る", () => {
    expect(() => parsePublishedFeed(JSON.stringify({ ...ok, ts: NOW + 600 }), NOW)).not.toThrow();
  });

  it("読めない形は例外", () => {
    const bad: string[] = [
      "not json",
      JSON.stringify({ ...ok, v: 2 }),
      JSON.stringify({ ...ok, ep: 0 }),
      JSON.stringify({ ...ok, ep: "3" }),
      JSON.stringify({ ...ok, gen: -1 }),
      JSON.stringify({ ...ok, gen: 1.5 }),
      JSON.stringify({ ...ok, disabled: "false" }),
      JSON.stringify({ ...ok, ts: NOW + 0.5 }),
      JSON.stringify({ ...ok, ts: NOW + 601 }),
      JSON.stringify({ ...ok, events: {} }),
      JSON.stringify({ ...ok, events: [{ img: 64 }] }),
      JSON.stringify({ ...ok, events: [{ img: "1" }] }),
      JSON.stringify({ ...ok, events: [{ img: 4 }, { img: 4 }] }),
      JSON.stringify({ ...ok, events: [3] }),
    ];
    for (const t of bad) expect(() => parsePublishedFeed(t, NOW)).toThrow();
  });
});

describe("runBuild", { timeout: 120_000 }, () => {
  it("通しの 1 回", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const r = await run({ source: source([ev(1), ev(2), ev(3, { img_src: null })]), loadImage: loader(reg) });
    const files = (await readdir(r.paths.outDir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile());
    expect(files.length).toBe(69);
    await expect(verifyOutput(r.paths.outDir, r.paths.stateOutFile, r.paths.eventsOutFile, EP, BLANK, [KEY])).resolves.toBeDefined();
    expect(r.report).toMatchObject({
      v: 1, ts: NOW, gen: 1, disabled: false, events: 3, total: 3, truncated: false, shortened: 0, cut: 0,
      dropped: 0, candidates: 2, with_image: 2, image_failed: 0, image_skipped: 0, released_oldest: 0,
    });
    expect(r.report.stateSha).toBe(sha256(new Uint8Array(await readFile(r.paths.stateOutFile))));
    expect(r.report.eventsSha).toBe(sha256(new Uint8Array(await readFile(r.paths.eventsOutFile))));
    expect(r.built.keys).toEqual(r.feed.events.map((e: { id: string }) => eventKey(e.id)));
    expect(r.built.ts).toBe(r.feed.ts);
    for (const n of [1, 2, 3]) expect(r.eventsText).not.toContain(uuid(n));
  });

  it("最初の実行（台帳が空）", async () => {
    const r = await run({ source: source([ev(1, { img_src: null })]) });
    expect(r.state.ep).toBe(EP);
    expect(r.state.committed_at).toBe(NOW);
    expect(r.state.gen).toBe(0);
    expect(r.report.candidates).toBe(0);
  });

  it("画像のある回", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const fe = r.feed.events[0];
    expect(fe.img).toBe(0);
    expect(fe.iv).toMatch(/^[0-9a-f]{8}$/);
    expect([fe.iw, fe.ih]).toEqual([64, 64]);
    const s = heldOf(r.state.slots[0]);
    expect(s.ev).toBe(eventKey(uuid(1)));
    expect(s.k).toBe(sourceKey(srcOf(1)));
    expect(s.iv).toBe(fe.iv);
    expect(s.sha).toBe(sha256(await slotFile(r, 0)));
    expect(r.stateText).not.toContain(uuid(1));
    expect(r.stateText).not.toContain(srcOf(1));
    expect(r.stateText).not.toContain("http");
  });

  it("画像を出せない回", async () => {
    const r = await run({ source: source([ev(1)]), loadImage: async () => null });
    expect(r.feed.events[0].img).toBeNull();
    expect(r.state.slots.every((s) => s === null)).toBe(true);
  });

  it("正しい 0 件", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    expect(r2.feed.events).toEqual([]);
    for (let n = 0; n < SLOT_COUNT; n++) expect(same(await slotFile(r2, n), BLANK)).toBe(true);
    expect(r2.state.slots[0]).toEqual({ released_at: NOW + 1800, released_gen: r1.state.gen + 1 });
  });

  it("loadSource が例外", async () => {
    const p = await newPaths();
    const deps = makeDeps({ source: source([]) }, p);
    deps.loadSource = async () => { throw new Error("source: boom"); };
    await expect(runBuild(deps)).rejects.toThrow();
    expectNothing(p);
  });

  it("2 回目は元へ取りに行かない", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const r1 = await run({ source: source([ev(1), ev(2)]), loadImage: loader(reg) });
    const load = loader(reg);
    const r2 = await run({ source: source([ev(1), ev(2)], { now: NOW + 1800 }), prev: r1.state, loadImage: load, ...publishedFrom(r1) });
    expect(load).toHaveBeenCalledTimes(0);
    expect(r2.feed.gen).toBe(r1.feed.gen);
    expect(r2.feed.av).toBe(r1.feed.av);
    expect(r2.feed.events.map((e: { iv: string }) => e.iv)).toEqual(r1.feed.events.map((e: { iv: string }) => e.iv));
    expect(r2.feed.ts).toBe(NOW + 1800);
    expect(r2.state.committed_at).toBe(NOW + 1800);
  });

  it("出ている絵の印が合わない・出ている絵が無い（404）時は作り直す", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const pub = publishedFrom(r1);
    const loadA = loader(reg);
    const a = await run({
      source: source([ev(1)], { now: NOW + 1800 }), prev: r1.state, loadImage: loadA,
      loadPublishedFeed: pub.loadPublishedFeed, loadPublished: async () => ({ status: "ok", bytes: BLANK }),
    });
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(a.feed.events[0].iv).toBe(r1.feed.events[0].iv);
    const loadB = loader(reg);
    await run({
      source: source([ev(1)], { now: NOW + 1800 }), prev: r1.state, loadImage: loadB,
      loadPublishedFeed: pub.loadPublishedFeed, loadPublished: async () => ({ status: "missing" }),
    });
    expect(loadB).toHaveBeenCalledTimes(1);
  });

  it("自分の Pages が読めない時は例外。何も出ない", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const p = await runFails({
      source: source([ev(1)], { now: NOW + 1800 }), prev: r1.state, loadImage: loader(reg),
      loadPublishedFeed: publishedFrom(r1).loadPublishedFeed,
      loadPublished: async () => { throw new Error("network"); },
    });
    expectNothing(p);
  });

  it("自分の Pages を読む時間の上限", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    let t = 0;
    const p = await runFails({
      source: source([ev(1)], { now: NOW + 1800 }), prev: r1.state, loadImage: loader(reg), ...publishedFrom(r1),
      nowMs: () => (t += PUBLISHED_BUDGET_MS / 2 + 1),
    });
    expectNothing(p);
  });

  it("画像が差し替わった（中身が別の絵・住所だけが変わった）", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(1, 1), 99]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const a = await run({ source: source([ev(1, { img_src: srcOf(1, 1) })], { now: NOW + 1800 }), prev: r1.state, loadImage: loader(reg), ...publishedFrom(r1) });
    expect(a.feed.events[0].img).toBe(0);
    expect(a.feed.events[0].iv).not.toBe(r1.feed.events[0].iv);
    expect(a.feed.av).not.toBe(r1.feed.av);
    expect(a.state.gen).toBe(r1.state.gen + 1);

    const sameReg = new Map(reg);
    sameReg.set(srcOf(1, 2), await picture(1));
    const b = await run({ source: source([ev(1, { img_src: srcOf(1, 2) })], { now: NOW + 1800 }), prev: r1.state, loadImage: loader(sameReg), ...publishedFrom(r1) });
    const s1 = heldOf(r1.state.slots[0]);
    const s2 = heldOf(b.state.slots[0]);
    expect(s2.k).toBe(sourceKey(srcOf(1, 2)));
    expect(s2.k).not.toBe(s1.k);
    expect([s2.iv, s2.sha]).toEqual([s1.iv, s1.sha]);
    expect(b.feed.av).toBe(r1.feed.av);
    expect(b.state.gen).toBe(r1.state.gen + 1);
  });

  it("絵の作り方の版を上げた時は、Pages にある前の絵を使い回さない", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const r1 = await run({ source: source([ev(1), ev(2)]), loadImage: loader(reg) });
    const load = loader(reg);
    const prev = { ...r1.state, poster_rev: POSTER_REV + 1 };
    const r2 = await run({ source: source([ev(1), ev(2)], { now: NOW + 1800 }), prev, loadImage: load, ...publishedFrom(r1) });
    expect(load).toHaveBeenCalledTimes(2);
    expect(r2.state.poster_rev).toBe(POSTER_REV);
    expect(r2.state.gen).toBe(prev.gen + 1);
  });

  it("版を上げた時に、作り直せない回は前の作り方の絵を出さない", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const r1 = await run({ source: source([ev(1), ev(2)]), loadImage: loader(reg) });
    const n2 = r1.feed.events[1].img as number;
    const partial = new Map(reg);
    partial.set(srcOf(2), null);
    const r2 = await run({
      source: source([ev(1), ev(2)], { now: NOW + 1800 }), prev: { ...r1.state, poster_rev: POSTER_REV + 1 },
      loadImage: loader(partial), ...publishedFrom(r1),
    });
    expect(r2.feed.events[1].img).toBeNull();
    expect(heldOf(r2.state.slots[n2]).fails).toBe(1);
    expect(same(await slotFile(r2, n2), BLANK)).toBe(true);
  });

  it("画像 0 枚のまま版を上げた", async () => {
    const r = await run({ source: source([ev(1, { img_src: null })]), prev: { ...emptyState(), poster_rev: POSTER_REV + 1 } });
    expect(r.state.gen).toBe(1);
    expect(r.state.poster_rev).toBe(POSTER_REV);
  });

  it("差し替えた先が取れない時は、席を持ったまま前の絵を出さない", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([ev(1, { img_src: srcOf(1, 1) })], { now: NOW + 1800 }), prev: r1.state, loadImage: loader(reg), ...publishedFrom(r1) });
    expect(r2.feed.events[0].img).toBeNull();
    const s = heldOf(r2.state.slots[0]);
    expect([s.iv, s.sha, s.w, s.h, s.fails]).toEqual([null, null, null, null, 1]);
    expect(same(await slotFile(r2, 0), BLANK)).toBe(true);
    expect(r2.report.image_failed).toBe(1);
  });

  it("6 回続けて取れない時は席を空け、その実行の中でもう取りに行かない", async () => {
    const prev = stateWith(3, { 0: fakeHeld(1, { iv: null, sha: null, w: null, h: null, fails: 5 }) });
    const load = vi.fn(async () => null);
    const r = await run({ source: source([ev(1)]), prev, loadImage: load });
    expect(r.state.slots[0]).toEqual({ released_at: NOW, released_gen: 4 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("新しい候補の絵が取れない", async () => {
    const r = await run({ source: source([ev(1)]), loadImage: async () => null });
    expect(r.report.image_failed).toBe(1);
    expect(r.state.slots.every((s) => s === null)).toBe(true);
  });

  it("画像を出せなくなった次の回", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([ev(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    expect(same(await slotFile(r2, 0), BLANK)).toBe(true);
    expect(r2.state.slots[0]).toEqual({ released_at: NOW + 1800, released_gen: r1.state.gen + 1 });
    expect(r2.state.gen).toBe(r1.state.gen + 1);
  });

  it("大きさのために落とした回が席を持っていた", async () => {
    const events = Array.from({ length: 400 }, (_, n) =>
      ev(n, { t: "あ".repeat(300), s: NOW + HOUR + n * 60, e: NOW + 3 * HOUR + n * 60, img_src: null }));
    events[399] = { ...events[399], img_src: srcOf(399) };
    const prev = stateWith(2, { 7: fakeHeld(399) });
    const load = vi.fn(async () => null);
    const r = await run({ source: source(events), prev, loadImage: load });
    expect(r.feed.events.some((e: { id: string }) => e.id === uuid(399))).toBe(false);
    expect(r.state.slots[7]).toEqual({ released_at: NOW, released_gen: 3 });
    expect(same(await slotFile(r, 7), BLANK)).toBe(true);
    expect(r.report.cut).toBeGreaterThanOrEqual(1);
    expect(r.report.events + r.report.cut + r.report.dropped).toBe(400);
    expect(load).toHaveBeenCalledTimes(0);
  });

  it("大きさのために落とした回は、新しい候補にもならない", async () => {
    const events = Array.from({ length: 400 }, (_, n) =>
      ev(n, { t: "あ".repeat(300), s: NOW + HOUR + n * 60, e: NOW + 3 * HOUR + n * 60, img_src: null }));
    events[399] = { ...events[399], img_src: srcOf(399) };
    const load = vi.fn(async () => picture(1));
    const r = await run({ source: source(events), loadImage: load });
    expect(r.report.cut).toBeGreaterThanOrEqual(1);
    expect(load).toHaveBeenCalledTimes(0);
    expect(r.state.slots.every((s) => s === null)).toBe(true);
  });

  it("公開できないまま 100 時間たっても、空けた席は渡らない", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const r1 = await run({ source: source([farEv(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([farEv(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    const released = r2.state.slots[0];
    expect(released).toEqual({ released_at: NOW + 1800, released_gen: r2.state.gen });
    const old = await picture(1);
    let prev = r2.state;
    let lastAge = -1;
    for (let i = 1; i <= 10; i++) {
      const now = NOW + 1800 + i * 10 * HOUR;
      const r = await run({
        source: source([farEv(1, { img_src: null }), farEv(2)], { now }), prev, loadImage: loader(reg),
        loadPublished: async () => ({ status: "ok", bytes: old }),
        loadPublishedFeed: fixedFeed(feedText({ ep: EP, ts: now - 60, gen: prev.gen, used: [] })),
      });
      expect(r.state.slots[0]).toEqual(released);
      expect(r.feed.events[1].img).not.toBe(0);
      expect(r.report.released_oldest).toBeGreaterThan(lastAge);
      lastAge = r.report.released_oldest;
      prev = r.state;
    }
    expect(lastAge).toBe(100 * HOUR);
  });

  it("公開を確かめた後は 48 時間待ってから渡る", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(3), 3]]);
    const r1 = await run({ source: source([farEv(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([farEv(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    const r3 = await run({ source: source([farEv(1, { img_src: null })], { now: NOW + 3600 }), prev: r2.state, ...publishedFrom(r2) });
    expect(r3.state.slots[0]).toEqual({ free_at: NOW + 3600 + COOLDOWN });
    const r4 = await run({
      source: source([farEv(1, { img_src: null }), farEv(3)], { now: NOW + 3600 + COOLDOWN }), prev: r3.state,
      loadImage: loader(reg), ...publishedFrom(r3),
    });
    expect(r4.feed.events[1].img).toBe(0);
    expect(heldOf(r4.state.slots[0]).ev).toBe(eventKey(uuid(3)));
  });

  it("確かめた事にしない場合（まだ席を使っている・時刻が前・gen が小さい・止めた物・404）", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([farEv(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([farEv(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    const released = r2.state.slots[0] as { released_at: number; released_gen: number };
    const R = released.released_at;
    const G = released.released_gen;
    const feeds: ((now: number) => Promise<PublishedFeed>)[] = [
      fixedFeed(feedText({ ep: EP, ts: R, gen: G, used: [0] })),
      fixedFeed(feedText({ ep: EP, ts: R - 1, gen: G })),
      fixedFeed(feedText({ ep: EP, ts: R, gen: G - 1 })),
      fixedFeed(feedText({ ep: EP - 1, ts: R + 60, gen: 0, disabled: true })),
      // disabled の確かめだけが止める形（gen と時刻は足りている）
      fixedFeed(feedText({ ep: EP, ts: R, gen: G, disabled: true })),
      async () => ({ status: "missing" }),
    ];
    for (const f of feeds) {
      const r = await run({
        source: source([farEv(1, { img_src: null })], { now: NOW + 3600 }), prev: r2.state,
        loadPublished: async () => ({ status: "ok", bytes: BLANK }), loadPublishedFeed: f,
      });
      expect(r.state.slots[0]).toEqual(released);
    }
  });

  it("止めた時の空の絵で確かめない（8 回目のレビューの例）", async () => {
    const prev = stateWith(5, { 3: fakeHeld(10) });
    const x = await run({
      source: source([farEv(10, { img_src: null })]), prev, ep: EP,
      loadPublished: async () => ({ status: "ok", bytes: BLANK }),
      loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW - 1800, gen: 5, used: [] })),
    });
    expect(x.state.slots[3]).toEqual({ released_at: NOW, released_gen: 6 });
    const y = (f: string): Promise<Run> => run({
      source: source([farEv(10, { img_src: null })], { now: NOW + 1800 }), prev: x.state, ep: EP,
      loadPublished: async () => ({ status: "ok", bytes: BLANK }), loadPublishedFeed: fixedFeed(f),
    });
    const stopped = await y(feedText({ ep: EP - 1, ts: NOW + 300, gen: 0, disabled: true }));
    expect(stopped.state.slots[3]).toEqual({ released_at: NOW, released_gen: 6 });
    const older = await y(feedText({ ep: EP - 1, ts: NOW + 300, gen: 5, used: [] }));
    expect(older.state.slots[3]).toEqual({ released_at: NOW, released_gen: 6 });
    const after = await y(feedText({ ep: EP, ts: NOW + 300, gen: 6, used: [] }));
    expect(after.state.slots[3]).toEqual({ free_at: NOW + 1800 + COOLDOWN });
  });

  it("公開のデータが読めない形の時は例外。何も出ない", async () => {
    const p = await runFails({ source: source([ev(1, { img_src: null })]), loadPublishedFeed: fixedFeed("not json") });
    expectNothing(p);
    const q = await runFails({ source: source([ev(1, { img_src: null })]), loadPublishedFeed: fixedFeed(JSON.stringify({ v: 2, ep: 1, gen: 0, disabled: false, ts: NOW - 10, events: [] })) });
    expectNothing(q);
  });

  it("控えの時刻が先すぎる", async () => {
    const prev = stateWith(2, { 4: { released_at: NOW + HOUR, released_gen: 2 } });
    const p = await runFails({ source: source([]), prev });
    expectNothing(p);
  });

  it("ep が戻った時は出さない", async () => {
    const base = { source: source([ev(1, { img_src: null })]) };
    expectNothing(await runFails({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP + 1, ts: NOW - 100, gen: 0 })) }));
    await expect(run({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW - 100, gen: 0 })) })).resolves.toBeDefined();
    await expect(run({ ...base, loadPublishedFeed: async () => ({ status: "missing" }) })).resolves.toBeDefined();
  });

  it("同じ ep で時刻が戻る時は出さない", async () => {
    const base = { source: source([ev(1, { img_src: null })]) };
    expectNothing(await runFails({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP, ts: NOW, gen: 0 })) }));
    expectNothing(await runFails({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP, ts: NOW + 1, gen: 0 })) }));
    await expect(run({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP, ts: NOW - 1, gen: 0 })) })).resolves.toBeDefined();
  });

  it("DB の時計が戻り、Pages は古い物を返す", async () => {
    const base = { source: source([ev(1, { img_src: null })]) };
    const st = (ep: number, committed: number): State => ({ ...emptyState(), ep, committed_at: committed });
    expectNothing(await runFails({ ...base, prev: st(EP, NOW) }));
    expectNothing(await runFails({ ...base, prev: st(EP, NOW + 1) }));
    await expect(run({ ...base, prev: st(EP, NOW - 1) })).resolves.toBeDefined();
    expectNothing(await runFails({ ...base, prev: st(EP + 1, NOW - 100) }));
    await expect(run({ ...base, prev: st(EP - 1, NOW + 500) })).resolves.toBeDefined();
    expectNothing(await runFails({ ...base, prev: st(EP - 1, NOW + 601) }));
  });

  it("控えの枝が前の版に戻った時は出さない", async () => {
    const base = { source: source([ev(1, { img_src: null })]), prev: { ...emptyState(), gen: 5 } };
    expectNothing(await runFails({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW - 100, gen: 7 })) }));
    await expect(run({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW - 100, gen: 5 })) })).resolves.toBeDefined();
    await expect(run({ ...base, loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW - 100, gen: 0, disabled: true })) })).resolves.toBeDefined();
  });

  it("機械と DB の時計のずれ", async () => {
    const events = [ev(1, { img_src: null })];
    expectNothing(await runFails({ source: source(events), nowSec: NOW + 61 }));
    expectNothing(await runFails({ source: source(events), nowSec: NOW - 61 }));
    const prev = stateWith(2, { 0: fakeHeld(9) });
    const seen: number[] = [];
    const r = await run({
      source: source(events), nowSec: NOW + 60, prev,
      loadPublishedFeed: async (now) => { seen.push(now); return { status: "missing" }; },
    });
    expect(r.feed.ts).toBe(NOW);
    expect(r.state.committed_at).toBe(NOW);
    expect(r.state.slots[0]).toEqual({ released_at: NOW, released_gen: 3 });
    expect(seen).toEqual([NOW]);
    await expect(run({ source: source(events), nowSec: NOW - 60 })).resolves.toBeDefined();
    expectNothing(await runFails({
      source: source(events), nowSec: NOW + 60,
      loadPublishedFeed: fixedFeed(feedText({ ep: EP - 1, ts: NOW + 601, gen: 0 })),
    }));
  });

  it("止めた物が出ている時の再開", async () => {
    const r = await run({
      source: source([ev(1, { img_src: null })]),
      loadPublishedFeed: fixedFeed(feedText({ ep: EP - 3, ts: NOW - 100, gen: 0, disabled: true })),
    });
    expect(r.feed.disabled).toBe(false);
  });

  it("空けたばかりの席は渡さない（空きが無ければ席なし）", async () => {
    const slots: Record<number, Slot> = {};
    for (let n = 0; n < SLOT_COUNT; n++) slots[n] = { released_at: NOW - 10, released_gen: 1 };
    const load = vi.fn(async () => picture(1));
    const r = await run({ source: source([ev(1)]), prev: stateWith(1, slots), loadImage: load });
    expect(r.feed.events[0].img).toBeNull();
    expect(load).toHaveBeenCalledTimes(0);
  });

  it("満席の時の近い回は、席が空いてから近い順に渡る", async () => {
    const seats = Array.from({ length: 64 }, (_, i) => i + 10);
    const reg = await registry([...seats.map((n): [string, number] => [srcOf(n), n]), [srcOf(0), 200], [srcOf(1), 201], [srcOf(2), 202]]);
    const r1 = await run({ source: source(seats.map((n) => farEv(n))), loadImage: loader(reg) });
    expect(r1.report.with_image).toBe(64);
    const near = [0, 1, 2].map((n) => farEv(n));
    const load2 = loader(reg);
    const r2 = await run({ source: source([...near, ...seats.map((n) => farEv(n))], { now: NOW + 1800 }), prev: r1.state, loadImage: load2, ...publishedFrom(r1) });
    expect(load2).toHaveBeenCalledTimes(0);
    expect(r2.feed.events.slice(0, 3).map((e: { img: number | null }) => e.img)).toEqual([null, null, null]);
    expect(r2.state.slots).toEqual(r1.state.slots);
    const rest = seats.filter((n) => n !== 10 && n !== 11).map((n) => farEv(n));
    const r3 = await run({ source: source([...near, ...rest], { now: NOW + 3600 }), prev: r2.state, loadImage: loader(reg), ...publishedFrom(r2) });
    const r4 = await run({ source: source([...near, ...rest], { now: NOW + 5400 }), prev: r3.state, loadImage: loader(reg), ...publishedFrom(r3) });
    expect(r4.state.slots[0]).toEqual({ free_at: NOW + 5400 + COOLDOWN });
    expect(r4.state.slots[1]).toEqual({ free_at: NOW + 5400 + COOLDOWN });
    const load5 = loader(reg);
    const r5 = await run({ source: source([...near, ...rest], { now: NOW + 5400 + COOLDOWN }), prev: r4.state, loadImage: load5, ...publishedFrom(r4) });
    expect(r5.feed.events.slice(0, 3).map((e: { img: number | null }) => e.img)).toEqual([0, 1, null]);
    expect(load5.mock.calls.map((c) => c[0])).not.toContain(srcOf(2));
  });

  it("回が終わった", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const r2 = await run({ source: source([ev(1)], { now: NOW + 4 * HOUR }), prev: r1.state, ...publishedFrom(r1) });
    expect(r2.state.slots[0]).toEqual({ released_at: NOW + 4 * HOUR, released_gen: r1.state.gen + 1 });
    expect(same(await slotFile(r2, 0), BLANK)).toBe(true);
  });

  it("元を取りに行く時間の上限", async () => {
    const prev = stateWith(1, { 0: fakeHeld(1, { iv: null, sha: null, w: null, h: null, fails: 2 }) });
    const load = vi.fn(async () => picture(1));
    let t = 0;
    const r = await run({ source: source([ev(1), ev(2)]), prev, loadImage: load, nowMs: () => (t += 300_000) });
    expect(load).toHaveBeenCalledTimes(0);
    expect(r.report.image_skipped).toBe(2);
    const s = heldOf(r.state.slots[0]);
    expect([s.iv, s.sha, s.fails]).toEqual([null, null, 2]);
    expect(r.feed.events.length).toBe(2);
    expect(r.feed.events.every((e: { img: number | null }) => e.img === null)).toBe(true);
  });

  it("控えは毎回書く", async () => {
    const r1 = await run({ source: source([ev(1, { img_src: null })]) });
    const r2 = await run({ source: source([ev(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1) });
    expect(r2.state.committed_at).toBe(NOW + 1800);
    expect(r2.state.ep).toBe(EP);
    expect(r2.state.gen).toBe(r1.state.gen);
  });

  it("壁のポスターは、出す feed.json と同じ中身から描く", async () => {
    const png = await wallPng("#123456");
    let seen: unknown = null;
    const r = await run({
      source: source([ev(1), ev(2, { img_src: null })]),
      loadImage: loader(await registry([[srcOf(1), 1]])),
      drawWall: async (feed) => {
        seen = structuredClone(feed);
        return png;
      },
    });
    expect(r.feed.events.map((e: any) => e.img)).toEqual([0, null]);
    expect(seen).toEqual(r.feed);
    expect(same(new Uint8Array(await readFile(join(r.paths.outDir, "v1", "poster-ja.png"))), png)).toBe(true);
  });

  it("壁のポスターが描けない時・おかしい絵の時は、何も出さない", async () => {
    const broken = async (): Promise<Uint8Array> => {
      throw new Error("wall: boom");
    };
    expectNothing(await runFails({ source: source([ev(1)]), drawWall: broken }, /^wall: boom$/));
    expectNothing(await runFails({ source: source([ev(1)]), drawWall: async () => BLANK }, /^verify: poster-ja\.png/));
  });

  it("まとめる所で失敗", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const p = await runFails({
      source: source([ev(1)]), loadImage: loader(reg),
      images: { toPoster, composeAtlas: async () => { throw new Error("images: boom"); } },
    });
    expectNothing(p);
  });

  it("まとめる所が置き場所を取り違える", async () => {
    const reg = await registry([[srcOf(1), 1], [srcOf(2), 2]]);
    const p = await runFails({
      source: source([ev(1), ev(2)]), loadImage: loader(reg),
      images: {
        toPoster,
        composeAtlas: async (ps) => { const q = [...ps]; [q[0], q[1]] = [q[1], q[0]]; return composeAtlas(q); },
      },
    }, /atlas/);
    expectNothing(p);
  });

  it("まとめる所に、外した絵が残る", async () => {
    const reg = await registry([[srcOf(1), 1]]);
    const r1 = await run({ source: source([ev(1)]), loadImage: loader(reg) });
    const old = await slotFile(r1, 0);
    const p = await runFails({
      source: source([ev(1, { img_src: null })], { now: NOW + 1800 }), prev: r1.state, ...publishedFrom(r1),
      images: { toPoster, composeAtlas: async (ps) => { const q = [...ps]; q[0] = old; return composeAtlas(q); } },
    }, /atlas/);
    expectNothing(p);
  });

  it("出す物を置く所で失敗（outDir に空でないフォルダが先にある）", async () => {
    const p = await runFails({
      source: source([ev(1, { img_src: null })]),
      prepare: async (q) => { await mkdir(q.outDir, { recursive: true }); await writeFile(join(q.outDir, "old.txt"), "x"); },
    });
    expect(existsSync(p.stateOutFile)).toBe(false);
    expect(existsSync(p.eventsOutFile)).toBe(false);
  });

  it("400 件を超えた", async () => {
    const events = Array.from({ length: 400 }, (_, n) => ev(n, { img_src: null }));
    const r = await run({ source: source(events, { total: 950 }) });
    expect(r.report.truncated).toBe(true);
    expect(r.report.events).toBe(400);
  });

  it("おかしい回を落としただけ", async () => {
    const events = Array.from({ length: 8 }, (_, n) => ev(n, { img_src: null }));
    const r = await run({ source: source(events, { total: 10, dropped: 2 }) });
    expect(r.report.truncated).toBe(false);
    expect(r.report.events).toBe(8);
  });
});
