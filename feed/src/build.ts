import { createHash, randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  CLOCK_SKEW_SEC,
  IMAGE_BUDGET_MS,
  MAX_EVENTS,
  MAX_SLOT_FAILS,
  POSTER_REV,
  PUBLISHED_BUDGET_MS,
  PUBLISHED_CONCURRENCY,
  PUBLISHED_FETCH_TIMEOUT_MS,
  SLOT_COUNT,
} from "./config";
import { buildFeed, serializeFeed, trimSource, type Control, type Feed, type Status } from "./feed";
import type { composeAtlas, toPoster } from "./images";
import type { BuiltEvents } from "./recheck";
import type { Source, SourceEvent } from "./source";
import {
  assertStateClock,
  atlasVersion,
  candidatesOf,
  confirmReleased,
  eventKey,
  freeSlotNumbers,
  oldestReleasedAge,
  posterVersion,
  releaseSlots,
  sameSlots,
  serializeState,
  slotVersions,
  sourceKey,
  type HeldSlot,
  type Slot,
  type State,
} from "./state";
import { verifyOutput, verifyStateText } from "./verify";

export type PublishedImage = { status: "ok"; bytes: Uint8Array } | { status: "missing" };   // 404 は missing
export type PublishedFeed =
  | { status: "ok"; ts: number; ep: number; gen: number; disabled: boolean; usedSlots: ReadonlySet<number> }
  | { status: "missing" };
export type BuildDeps = {
  loadSource: () => Promise<Source>;
  prevState: State;
  loadPublished: (slot: number) => Promise<PublishedImage>;   // 自分の Pages の p/NN.jpg。通信の失敗・404 以外の番号・時間切れ・大きすぎる本文は例外
  loadPublishedFeed: (nowSec: number) => Promise<PublishedFeed>;   // 自分の Pages の feed.json。404 は missing。ほかの理由で読めない・形が違う時は例外
  loadImage: (src: string) => Promise<Uint8Array | null>;
  images: { toPoster: typeof toPoster; composeAtlas: typeof composeAtlas };
  drawWall: (feed: Feed) => Promise<Uint8Array>;   // 壁に貼るポスター（v1/poster-ja.png）
  blank: Uint8Array;      // stopped/blank.jpg の中身（空の席の絵。作り直さない）
  forbidden: string[];    // 出す物に入っていてはいけない実際の値（公開の鍵）
  control: Control;
  ep: number;             // 順番の番号（main の commit の数）
  outDir: string;         // 出す物（dist）
  stateOutFile: string;   // 新しい控え
  eventsOutFile: string;  // 今回配る回の印の一覧
  siteDir: string;
  nowSec: number;         // 機械の時計（source.now との差を見るだけ。生成の時刻は source.now）
  nowMs: () => number;    // 作業の時間を測る
};
export type BuildReport = Status & { stateSha: string; eventsSha: string };

const PUBLISHED_FUTURE_SEC = 600;   // 公開のデータの ts が今よりこれを超えて先なら読まない（板と同じ 10 分）

function sha256Hex(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function isHeld(s: Slot): s is HeldSlot {
  return s !== null && "ev" in s;
}

function isReleased(s: Slot): s is { released_at: number; released_gen: number } {
  return s !== null && "released_at" in s;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function parsePublishedFeed(
  text: string, nowSec: number,
): { ts: number; ep: number; gen: number; disabled: boolean; usedSlots: ReadonlySet<number> } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("build: the published feed.json is not JSON");
  }
  if (!isRecord(raw)) throw new Error("build: the published feed.json is not an object");
  const { v, ep, gen, disabled, ts, events } = raw;
  if (v !== 1) throw new Error("build: the published feed.json v is not 1");
  if (!isNonNegInt(ep) || ep === 0) throw new Error("build: the published feed.json ep is not a positive integer");
  if (!isNonNegInt(gen)) throw new Error("build: the published feed.json gen is not a non-negative integer");
  if (typeof disabled !== "boolean") throw new Error("build: the published feed.json disabled is not a boolean");
  if (!isNonNegInt(ts)) throw new Error("build: the published feed.json ts is not an integer");
  if (ts > nowSec + PUBLISHED_FUTURE_SEC) throw new Error("build: the published feed.json ts is too far in the future");
  if (!Array.isArray(events)) throw new Error("build: the published feed.json events is not an array");
  const used = new Set<number>();
  for (const e of events) {
    if (!isRecord(e)) throw new Error("build: the published feed.json has an invalid event");
    const img = e.img;
    if (img === null) continue;
    if (!isNonNegInt(img) || img >= SLOT_COUNT) throw new Error("build: the published feed.json has an invalid img");
    if (used.has(img)) throw new Error("build: the published feed.json has the same img twice");
    used.add(img);
  }
  return { ts, ep, gen, disabled, usedSlots: used };
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

// 出す所に、前の物が残っていない事（outDir は無いか空のフォルダ・控えと一覧は無い）
async function assertOutputsFree(deps: BuildDeps): Promise<void> {
  if (await exists(deps.outDir)) {
    const st = await lstat(deps.outDir);
    if (!st.isDirectory() || (await readdir(deps.outDir)).length > 0) throw new Error("build: outDir already exists and is not empty");
  }
  if (await exists(deps.stateOutFile)) throw new Error("build: stateOutFile already exists");
  if (await exists(deps.eventsOutFile)) throw new Error("build: eventsOutFile already exists");
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(msg)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

// 自分の Pages の絵を読む。同時に PUBLISHED_CONCURRENCY 個まで・1 つ PUBLISHED_FETCH_TIMEOUT_MS・全部で PUBLISHED_BUDGET_MS まで。超えたら例外
async function readPublished(slots: number[], deps: BuildDeps): Promise<Map<number, PublishedImage>> {
  const out = new Map<number, PublishedImage>();
  if (slots.length === 0) return out;
  const start = deps.nowMs();
  const assertBudget = (): void => {
    if (deps.nowMs() - start > PUBLISHED_BUDGET_MS) throw new Error("build: reading the published images took too long");
  };
  let next = 0;
  let stopped = false;
  const worker = async (): Promise<void> => {
    while (!stopped && next < slots.length) {
      const n = slots[next++];
      try {
        assertBudget();
        let r: PublishedImage;
        try {
          r = await withTimeout(deps.loadPublished(n), PUBLISHED_FETCH_TIMEOUT_MS, `build: reading the published p/${pad2(n)}.jpg timed out`);
        } catch (e) {
          if (e instanceof Error && e.message.startsWith("build: ")) throw e;
          throw new Error(`build: could not read the published p/${pad2(n)}.jpg`);
        }
        if (r.status === "ok" && !(r.bytes instanceof Uint8Array)) throw new Error(`build: the published p/${pad2(n)}.jpg is invalid`);
        assertBudget();
        out.set(n, r);
      } catch (e) {
        stopped = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PUBLISHED_CONCURRENCY, slots.length) }, worker));
  return out;
}

export async function runBuild(deps: BuildDeps): Promise<BuildReport> {
  if (!isNonNegInt(deps.ep) || deps.ep === 0) throw new Error("build: ep is not a positive integer");
  await assertOutputsFree(deps);

  // 1. 読む・時計と順番を見る
  const source = await deps.loadSource();
  if (Math.abs(deps.nowSec - source.now) > CLOCK_SKEW_SEC) throw new Error("build: the machine clock and the DB clock differ too much");
  const nowSec = source.now;
  const prev = deps.prevState;
  assertStateClock(prev, nowSec);
  if (prev.ep > deps.ep) throw new Error("build: the state ep is greater than this ep");
  if (prev.ep === deps.ep && prev.committed_at >= nowSec) throw new Error("build: the state was committed at or after now in the same ep");
  const published = await deps.loadPublishedFeed(nowSec);
  if (published.status === "ok") {
    if (published.ep > deps.ep) throw new Error("build: the published ep is greater than this ep");
    if (published.ep === deps.ep && published.ts >= nowSec) throw new Error("build: the published ts is at or after now in the same ep");
    if (published.gen > prev.gen) throw new Error("build: the published gen is greater than the state gen");
  }

  // 2. 配る回を決める
  const trimmed = trimSource(source, deps.control, prev.gen, deps.ep, nowSec);

  // 3. 候補に居ない回の席を空ける
  const candidates = candidatesOf(trimmed.events, nowSec);
  const byKey = new Map<string, SourceEvent>(candidates.map((ev) => [eventKey(ev.id), ev]));
  let state = releaseSlots(prev, new Set(byKey.keys()), nowSec);

  // 4・5 で読む自分の Pages の絵
  const releasedSlots: number[] = [];
  const reuseSlots = new Set<number>();
  state.slots.forEach((s, n) => {
    if (isReleased(s)) releasedSlots.push(n);
    if (isHeld(s) && prev.poster_rev === POSTER_REV && s.sha !== null) {
      const ev = byKey.get(s.ev);
      if (ev !== undefined && ev.img_src !== null && s.k === sourceKey(ev.img_src)) reuseSlots.add(n);
    }
  });
  const pages = await readPublished([...releasedSlots, ...reuseSlots], deps);

  // 4. 空けた席の公開を確かめる（止めた物・空ける前の生成の物は材料にしない）
  if (releasedSlots.length > 0) {
    state = confirmReleased(state, (n, releasedAt, releasedGen) => {
      if (published.status !== "ok" || published.disabled) return false;
      if (published.gen < releasedGen || published.ts < releasedAt || published.usedSlots.has(n)) return false;
      const page = pages.get(n);
      return page !== undefined && page.status === "ok" && sameBytes(page.bytes, deps.blank);
    }, nowSec);
  }

  // 5・6. 大きい絵を用意する
  const slots: Slot[] = state.slots.map((s) => (s === null ? null : { ...s }));
  const posters: (Uint8Array | null)[] = Array<Uint8Array | null>(SLOT_COUNT).fill(null);
  const tried = new Set<string>();
  let imageFailed = 0;
  let imageSkipped = 0;
  let imageStart: number | null = null;
  const imageOver = (): boolean => {
    if (imageStart === null) imageStart = deps.nowMs();
    return deps.nowMs() - imageStart > IMAGE_BUDGET_MS;
  };
  const makePoster = async (src: string): Promise<{ jpeg: Uint8Array; w: number; h: number } | null> => {
    const bytes = await deps.loadImage(src);
    return bytes === null ? null : deps.images.toPoster(bytes);
  };

  // 5. 席を持っている回（近い順）
  for (const ev of candidates) {
    const key = eventKey(ev.id);
    const n = slots.findIndex((s) => isHeld(s) && s.ev === key);
    if (n < 0) continue;
    tried.add(key);
    const s = slots[n] as HeldSlot;
    const src = ev.img_src as string;
    const page = pages.get(n);
    if (reuseSlots.has(n) && page !== undefined && page.status === "ok" && sha256Hex(page.bytes) === s.sha) {
      posters[n] = page.bytes;
      continue;
    }
    if (imageOver()) {
      slots[n] = { ...s, iv: null, sha: null, w: null, h: null };
      imageSkipped++;
      continue;
    }
    const poster = await makePoster(src);
    if (poster !== null) {
      const sha = sha256Hex(poster.jpeg);
      slots[n] = { ev: s.ev, k: sourceKey(src), iv: posterVersion(sha), sha, w: poster.w, h: poster.h, fails: 0 };
      posters[n] = poster.jpeg;
    } else {
      imageFailed++;
      const fails = s.fails + 1;
      slots[n] = fails >= MAX_SLOT_FAILS
        ? { released_at: nowSec, released_gen: prev.gen + 1 }
        : { ...s, iv: null, sha: null, w: null, h: null, fails };
    }
  }

  // 6. 席の無い候補（近い順・空きの席がある間・1 回ずつ）
  for (const ev of candidates) {
    const key = eventKey(ev.id);
    if (tried.has(key)) continue;
    const free = freeSlotNumbers({ ...state, slots });
    if (free.length === 0) break;
    if (imageOver()) {
      imageSkipped++;
      continue;
    }
    tried.add(key);
    const src = ev.img_src as string;
    const poster = await makePoster(src);
    if (poster === null) {
      imageFailed++;
      continue;
    }
    const sha = sha256Hex(poster.jpeg);
    const n = free[0];
    slots[n] = { ev: key, k: sourceKey(src), iv: posterVersion(sha), sha, w: poster.w, h: poster.h, fails: 0 };
    posters[n] = poster.jpeg;
  }

  // 8. 新しい控え（毎回書く）
  const draft: State = { v: 1, gen: prev.gen, ep: deps.ep, committed_at: nowSec, poster_rev: POSTER_REV, slots };
  const next: State = { ...draft, gen: sameSlots(prev, draft) ? prev.gen : prev.gen + 1 };

  // 9. 出す物を組む
  const av = atlasVersion(slotVersions(next));
  const feed = buildFeed(source, trimmed, next, deps.control, av, deps.ep, nowSec);
  const feedBytes = serializeFeed(feed);
  const atlas = await deps.images.composeAtlas(posters);
  const wall = await deps.drawWall(feed);
  const withImage = feed.events.filter((e) => e.img !== null).length;
  const status: Status = {
    v: 1, ts: nowSec, gen: next.gen, disabled: false,
    events: feed.events.length, total: source.total, truncated: source.total > MAX_EVENTS,
    shortened: trimmed.shortened, cut: trimmed.cut, dropped: source.dropped,
    candidates: candidates.length, with_image: withImage, image_failed: imageFailed, image_skipped: imageSkipped,
    released_oldest: oldestReleasedAge(next, nowSec),
  };
  const built: BuiltEvents = { v: 1, ts: nowSec, keys: feed.events.map((e) => eventKey(e.id)) };

  await mkdir(dirname(deps.outDir), { recursive: true });
  await mkdir(dirname(deps.stateOutFile), { recursive: true });
  await mkdir(dirname(deps.eventsOutFile), { recursive: true });
  const tmpDir = await mkdtemp(join(dirname(deps.outDir), `.${basename(deps.outDir)}.tmp-`));
  const suffix = randomBytes(6).toString("hex");
  const stateTmp = `${deps.stateOutFile}.tmp-${suffix}`;
  const eventsTmp = `${deps.eventsOutFile}.tmp-${suffix}`;
  const placed: string[] = [];
  try {
    await mkdir(join(tmpDir, "v1", "p"), { recursive: true });
    for (let n = 0; n < SLOT_COUNT; n++) {
      await writeFile(join(tmpDir, "v1", "p", `${pad2(n)}.jpg`), posters[n] ?? deps.blank);
    }
    await writeFile(join(tmpDir, "v1", "atlas.jpg"), atlas);
    await writeFile(join(tmpDir, "v1", "feed.json"), feedBytes);
    await writeFile(join(tmpDir, "v1", "status.json"), JSON.stringify(status));
    await writeFile(join(tmpDir, "v1", "poster-ja.png"), wall);
    await copyFile(join(deps.siteDir, "index.html"), join(tmpDir, "index.html"));
    await writeFile(stateTmp, serializeState(next));
    await writeFile(eventsTmp, JSON.stringify(built) + "\n");

    // 10. 書いたファイルを読み直して確かめる
    const { stateSha, eventsSha } = await verifyOutput(tmpDir, stateTmp, eventsTmp, deps.ep, deps.blank, deps.forbidden);
    verifyStateText(await readFile(stateTmp, "utf8"));

    await rename(stateTmp, deps.stateOutFile);
    placed.push(deps.stateOutFile);
    await rename(eventsTmp, deps.eventsOutFile);
    placed.push(deps.eventsOutFile);
    try {
      await rmdir(deps.outDir);   // 空のフォルダだけ消える（中身があれば失敗する）
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
    }
    await rename(tmpDir, deps.outDir);
    placed.push(deps.outDir);
    return { ...status, stateSha, eventsSha };
  } catch (e) {
    for (const p of placed) await rm(p, { recursive: true, force: true });
    throw e;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
    await rm(stateTmp, { force: true });
    await rm(eventsTmp, { force: true });
  }
}
