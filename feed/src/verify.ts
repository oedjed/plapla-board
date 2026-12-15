import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ATLAS_SIZE,
  MAX_EVENTS,
  MAX_FEED_BYTES,
  MAX_IMAGE_BYTES,
  POSTER_MAX_SIDE,
  POSTER_REV,
  SLOT_COOLDOWN_SEC,
  SLOT_COUNT,
} from "./config";
import { atlasMatches, inspectJpeg } from "./images";
import { parseBuiltEvents } from "./recheck";
import { atlasVersion, eventKey, parseState, posterVersion, slotVersions, type HeldSlot, type Slot, type State } from "./state";

// 機械が入れる項目・運営の文字・status.json・index.html・控えに、あってはいけない文字
const FIXED_FORBIDDEN = ["supabase.co", "twimg.com", "img_src", "submitter", "sb_publishable_", "sb_secret_", "/storage/v1/"];
const FEED_KEYS = [
  "v", "gen", "ep", "ts", "generated_at", "img_ttl", "feed_ttl", "min_board", "stop_below",
  "disabled", "notice", "av", "categories", "events",
];
const EVENT_KEYS = ["id", "t", "s", "e", "c", "it", "pf", "acc", "d", "sid", "img", "iv", "iw", "ih", "grp", "wld"];
const CATEGORY_KEYS = ["id", "ja", "en"];
const STATUS_KEYS = [
  "v", "ts", "gen", "disabled", "events", "total", "truncated", "shortened", "cut", "dropped",
  "candidates", "with_image", "image_failed", "image_skipped", "released_oldest",
];
const STATUS_NUMBERS = STATUS_KEYS.filter((k) => !["v", "disabled", "truncated"].includes(k));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX8_RE = /^[0-9a-f]{8}$/;
const PLATFORMS = new Set(["pc", "quest_android", "ios"]);
// \n 以外の制御文字（cleanText が空白に替える物）
const TEXT_BAD_RE = /[\u{0}-\u{9}\u{B}-\u{1F}\u{7F}]/u;
// 改行と制御文字（C0・DEL・C1）と、行・段落の区切り（feed.ts の parseControl と同じ）
const NOTICE_BAD_RE = /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{2028}\u{2029}]/u;
const MAX_NOTICE_CHARS = 120;
const MAX_TITLE_CHARS = 300;
const MAX_DESC_CHARS = 2000;
const MAX_IT_CHARS = 50;
const POSTER_W = 1024;
const POSTER_H = 1448;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const EXPECTED_FILES = new Set([
  "index.html", "v1/feed.json", "v1/status.json", "v1/atlas.jpg", "v1/poster-ja.png",
  ...Array.from({ length: SLOT_COUNT }, (_, n) => `v1/p/${String(n).padStart(2, "0")}.jpg`),
]);

type CheckedEvent = {
  id: string; t: string; it: string | null; acc: string | null; d: string;
  img: number | null; iv: string | null; iw: number | null; ih: number | null;
};
type CheckedFeed = { raw: Record<string, unknown>; ts: number; gen: number; av: string; events: CheckedEvent[] };

function fail(msg: string): never {
  throw new Error(`verify: ${msg}`);
}

function sha256Hex(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

function isNonNegInt(v: unknown): v is number {
  return isInt(v) && v >= 0;
}

function isPosInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function hasExactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

function isHeld(s: Slot): s is HeldSlot {
  return s !== null && "ev" in s;
}

function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function isoSec(sec: number): string {
  return new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

// 文に、forbidden の値そのものは入れない
function assertClean(name: string, text: string, forbidden: string[]): void {
  for (const s of FIXED_FORBIDDEN) {
    if (text.includes(s)) fail(`${name} contains a forbidden string (${s})`);
  }
  for (const v of forbidden) {
    if (text.includes(v)) fail(`${name} contains a forbidden value`);
  }
}

async function listFiles(root: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(join(root, rel))) {
    const r = rel === "" ? name : `${rel}/${name}`;
    const st = await lstat(join(root, r));
    if (st.isDirectory()) out.push(...await listFiles(root, r));
    else if (st.isFile()) out.push(r);
    else fail(`${r} is not a regular file`);
  }
  return out;
}

function parseJsonText(name: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${name} is not JSON`);
  }
}

function checkPlainText(name: string, v: unknown, maxChars: number): string {
  if (typeof v !== "string") fail(`${name} is not a string`);
  if (charCount(v) > maxChars) fail(`${name} is longer than ${maxChars} chars`);
  if (TEXT_BAD_RE.test(v)) fail(`${name} has a control character`);
  return v;
}

function checkEvent(v: unknown, i: number): CheckedEvent {
  const at = `event ${i}`;
  if (!isRecord(v) || !hasExactKeys(v, EVENT_KEYS)) fail(`${at} has invalid keys`);
  const { id, t, s, e, c, it, pf, acc, d, sid, img, iv, iw, ih, grp, wld } = v;
  if (typeof id !== "string" || !UUID_RE.test(id)) fail(`${at} has an invalid id`);
  const title = checkPlainText(`${at} t`, t, MAX_TITLE_CHARS);
  if (title.length === 0 || /^\s*$/u.test(title)) fail(`${at} t is blank`);
  if (!isNonNegInt(s)) fail(`${at} has an invalid s`);
  if (e !== null && (!isInt(e) || e < s)) fail(`${at} has an invalid e`);
  if (!Array.isArray(c) || !c.every(isPosInt)) fail(`${at} has an invalid c`);
  if (it !== null) checkPlainText(`${at} it`, it, MAX_IT_CHARS);
  if (acc !== null && typeof acc !== "string") fail(`${at} has an invalid acc`);
  if (sid !== null && (typeof sid !== "string" || !UUID_RE.test(sid))) fail(`${at} has an invalid sid`);
  if (!Array.isArray(pf) || !pf.every((p) => typeof p === "string" && PLATFORMS.has(p))) fail(`${at} has an invalid pf`);
  checkPlainText(`${at} d`, d, MAX_DESC_CHARS);
  if (grp !== null || wld !== null) fail(`${at} grp and wld must be null`);
  if (img === null) {
    if (iv !== null || iw !== null || ih !== null) fail(`${at} has image fields without img`);
  } else {
    if (!isNonNegInt(img) || img >= SLOT_COUNT) fail(`${at} has an invalid img`);
    if (typeof iv !== "string" || !HEX8_RE.test(iv)) fail(`${at} has an invalid iv`);
    for (const side of [iw, ih]) {
      if (!isInt(side) || side < 1 || side > POSTER_MAX_SIDE) fail(`${at} has an invalid image size`);
    }
  }
  return {
    id, t: title, it: it as string | null, acc: acc as string | null, d: d as string,
    img: img as number | null, iv: iv as string | null, iw: iw as number | null, ih: ih as number | null,
  };
}

function checkFeed(raw: unknown, ep: number): CheckedFeed {
  if (!isRecord(raw) || !hasExactKeys(raw, FEED_KEYS)) fail("feed.json has invalid top-level keys");
  const f = raw;
  if (f.v !== 1) fail("feed.json v is not 1");
  if (!isPosInt(f.ep) || f.ep !== ep) fail("feed.json ep is not the given ep");
  if (!isPosInt(f.ts)) fail("feed.json has an invalid ts");
  if (f.generated_at !== isoSec(f.ts)) fail("feed.json generated_at is not the time of ts");
  if (!isNonNegInt(f.gen)) fail("feed.json has an invalid gen");
  if (!isPosInt(f.img_ttl) || !isPosInt(f.feed_ttl)) fail("feed.json has an invalid ttl");
  if (SLOT_COOLDOWN_SEC < 4 * f.img_ttl) fail("feed.json img_ttl is too long for the slot cooldown");
  if (!isNonNegInt(f.min_board) || !isNonNegInt(f.stop_below) || f.stop_below > f.min_board) fail("feed.json has invalid min_board or stop_below");
  if (f.disabled !== false) fail("feed.json disabled is not false");
  if (typeof f.notice !== "string" || charCount(f.notice) > MAX_NOTICE_CHARS || NOTICE_BAD_RE.test(f.notice)) fail("feed.json has an invalid notice");
  if (typeof f.av !== "string" || !HEX8_RE.test(f.av)) fail("feed.json has an invalid av");
  if (!Array.isArray(f.categories)) fail("feed.json categories is not an array");
  f.categories.forEach((c, i) => {
    if (!isRecord(c) || !hasExactKeys(c, CATEGORY_KEYS)) fail(`category ${i} has invalid keys`);
    if (!isPosInt(c.id)) fail(`category ${i} has an invalid id`);
    if (typeof c.ja !== "string" || c.ja.length === 0 || typeof c.en !== "string" || c.en.length === 0) fail(`category ${i} has an invalid name`);
  });
  if (!Array.isArray(f.events)) fail("feed.json events is not an array");
  if (f.events.length > MAX_EVENTS) fail(`feed.json has more than ${MAX_EVENTS} events`);
  const events = f.events.map(checkEvent);
  const ids = new Set<string>();
  const imgs = new Set<number>();
  for (const e of events) {
    if (ids.has(e.id)) fail("feed.json has the same event id twice");
    ids.add(e.id);
    if (e.img !== null) {
      if (imgs.has(e.img)) fail("feed.json has the same img twice");
      imgs.add(e.img);
    }
  }
  return { raw: f, ts: f.ts, gen: f.gen, av: f.av, events };
}

function pngSize(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 24 || !PNG_SIGNATURE.every((x, i) => b[i] === x)) return null;
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { w: view.getUint32(16), h: view.getUint32(20) };
}

export function verifyStateText(text: string): void {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail("the state is not JSON");
  }
  parseState(raw);
  for (const s of [...FIXED_FORBIDDEN, "http"]) {
    if (text.includes(s)) fail(`the state contains a forbidden string (${s})`);
  }
}

export async function verifyOutput(
  outDir: string, stateFile: string, eventsFile: string, ep: number, blank: Uint8Array, forbidden: string[],
): Promise<{ stateSha: string; eventsSha: string }> {
  if (!isPosInt(ep)) fail("ep is not a positive integer");
  if (forbidden.some((v) => typeof v !== "string" || v.length === 0)) fail("a forbidden value is empty");

  // ① ファイルの数
  const files = await listFiles(outDir);
  if (files.length !== EXPECTED_FILES.size || !files.every((f) => EXPECTED_FILES.has(f))) {
    fail(`the output must have exactly ${EXPECTED_FILES.size} files`);
  }
  const read = async (rel: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(outDir, rel)));
  const decoder = new TextDecoder("utf-8", { fatal: true });

  // ② 入れてはいけない物（status.json・index.html は文字のまま見る）
  const statusText = decoder.decode(await read("v1/status.json"));
  const indexText = decoder.decode(await read("index.html"));
  assertClean("status.json", statusText, forbidden);
  assertClean("index.html", indexText, forbidden);

  // ③ feed.json
  const feedBytes = await read("v1/feed.json");
  if (feedBytes.length > MAX_FEED_BYTES) fail(`feed.json is ${feedBytes.length} bytes (over ${MAX_FEED_BYTES})`);
  const feed = checkFeed(parseJsonText("feed.json", decoder.decode(feedBytes)), ep);
  // 本家で公開済みの回の文字（t・d・it・acc）だけを外して見る。notice とカテゴリは外さない
  const scrubbed = {
    ...feed.raw,
    events: (feed.raw.events as Record<string, unknown>[]).map((e) => ({ ...e, t: "", d: "", it: null, acc: null })),
  };
  assertClean("feed.json", JSON.stringify(scrubbed), forbidden);

  // ④ 配る回の一覧（書いたファイルを読む）
  const eventsBytes = await read0(eventsFile);
  const built = parseBuiltEvents(parseJsonText("the events list", decoder.decode(eventsBytes)));
  if (built.ts !== feed.ts) fail("the events list ts is not the feed ts");
  const keys = feed.events.map((e) => eventKey(e.id));
  if (built.keys.length !== keys.length || built.keys.some((k, i) => k !== keys[i])) {
    fail("the events list does not match the events of feed.json");
  }

  // ⑤ 控え（書いたファイルを読む）
  const stateBytes = await read0(stateFile);
  const state: State = parseState(parseJsonText("the state", decoder.decode(stateBytes)));
  if (state.gen !== feed.gen) fail("the state gen is not the feed gen");
  if (state.ep !== ep) fail("the state ep is not the feed ep");
  if (state.committed_at !== feed.ts) fail("the state committed_at is not the feed ts");
  if (state.poster_rev !== POSTER_REV) fail("the state poster_rev is not POSTER_REV");

  // ⑥ 席ごとの絵
  const used = new Map<number, CheckedEvent>();
  for (const e of feed.events) if (e.img !== null) used.set(e.img, e);
  const posters: (Uint8Array | null)[] = [];
  for (let n = 0; n < SLOT_COUNT; n++) {
    const name = `v1/p/${String(n).padStart(2, "0")}.jpg`;
    const bytes = await read(name);
    const slot = state.slots[n];
    const e = used.get(n);
    if (isHeld(slot) && slot.sha !== null) {
      if (e === undefined) fail(`slot ${n} has an image in the state but no event uses it`);
      if (slot.iv !== posterVersion(slot.sha)) fail(`slot ${n} iv is not posterVersion of its sha`);
    }
    if (e !== undefined) {
      if (!isHeld(slot) || slot.ev !== eventKey(e.id)) fail(`slot ${n} is not held by its event in the state`);
      if (slot.sha === null || slot.iv !== e.iv) fail(`slot ${n} iv does not match the state`);
      if (bytes.length > MAX_IMAGE_BYTES) fail(`${name} is larger than ${MAX_IMAGE_BYTES} bytes`);
      const size = await inspectJpeg(bytes);
      if (size === null) fail(`${name} is not a JPEG`);
      if (Math.max(size.w, size.h) > POSTER_MAX_SIDE) fail(`${name} is larger than ${POSTER_MAX_SIDE}`);
      if (sha256Hex(bytes) !== slot.sha) fail(`${name} SHA-256 does not match the state sha`);
      if (size.w !== slot.w || size.h !== slot.h || size.w !== e.iw || size.h !== e.ih) fail(`${name} size does not match`);
      posters.push(bytes);
    } else {
      if (!sameBytes(bytes, blank)) fail(`${name} is not the blank image`);
      posters.push(null);
    }
  }

  // ⑦ まとめた絵（本物の composeAtlas で作り直して、1 バイトも違わない事）
  const atlas = await read("v1/atlas.jpg");
  if (atlas.length > MAX_IMAGE_BYTES) fail(`atlas.jpg is larger than ${MAX_IMAGE_BYTES} bytes`);
  const atlasSize = await inspectJpeg(atlas);
  if (atlasSize === null || atlasSize.w !== ATLAS_SIZE || atlasSize.h !== ATLAS_SIZE) fail(`atlas.jpg is not a ${ATLAS_SIZE}x${ATLAS_SIZE} JPEG`);
  if (feed.av !== atlasVersion(slotVersions(state))) fail("feed.json av does not match the atlas version of the state");
  if (!(await atlasMatches(atlas, posters))) fail("atlas.jpg does not match the atlas rebuilt from the slot images");

  // ⑧ status.json
  const status = parseJsonText("status.json", statusText);
  if (!isRecord(status) || !hasExactKeys(status, STATUS_KEYS)) fail("status.json has invalid keys");
  if (status.v !== 1) fail("status.json v is not 1");
  if (status.disabled !== false) fail("status.json disabled is not false");
  if (typeof status.truncated !== "boolean") fail("status.json truncated is not a boolean");
  for (const k of STATUS_NUMBERS) {
    if (!isNonNegInt(status[k])) fail(`status.json ${k} is not a non-negative integer`);
  }
  const num = (k: string): number => status[k] as number;
  if (num("ts") !== feed.ts || num("gen") !== feed.gen) fail("status.json ts or gen does not match feed.json");
  if (num("events") !== feed.events.length) fail("status.json events is not the number of events");
  if (num("with_image") !== used.size) fail("status.json with_image is not the number of events with an image");
  if (num("events") + num("cut") + num("dropped") !== Math.min(num("total"), MAX_EVENTS)) fail("status.json events + cut + dropped does not match total");
  if (status.truncated !== num("total") > MAX_EVENTS) fail("status.json truncated does not match total");

  // ⑨ ポスター
  const size = pngSize(await read("v1/poster-ja.png"));
  if (size === null || size.w !== POSTER_W || size.h !== POSTER_H) fail(`poster-ja.png is not a ${POSTER_W}x${POSTER_H} PNG`);

  return { stateSha: sha256Hex(stateBytes), eventsSha: sha256Hex(eventsBytes) };
}

async function read0(file: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(file));
}
