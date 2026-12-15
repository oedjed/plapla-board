import {
  CATEGORY_EN,
  DESC_STEPS,
  FEED_TTL_SEC,
  IMAGE_FIELD_RESERVE_BYTES,
  IMG_TTL_SEC,
  MAX_FEED_BYTES,
} from "./config";
import type { Source, SourceEvent } from "./source";
import { slotOf, type HeldSlot, type State } from "./state";

export type Control = { min_board: number; stop_below: number; notice: string };
export type FeedEvent = {
  id: string; t: string; s: number; e: number | null; c: number[];
  it: string | null; pf: string[]; acc: string | null; d: string;
  sid: string | null; img: number | null; iv: string | null; iw: number | null; ih: number | null;
  grp: null; wld: null;
};
export type Feed = {
  v: 1; gen: number; ep: number; ts: number; generated_at: string; img_ttl: number; feed_ttl: number;
  min_board: number; stop_below: number; disabled: boolean; notice: string; av: string;
  categories: { id: number; ja: string; en: string }[]; events: FeedEvent[];
};
export type Status = {
  v: 1; ts: number; gen: number; disabled: boolean;
  events: number;          // feed.json に入った回の数
  total: number;           // DB の全体の件数
  truncated: boolean;      // total > MAX_EVENTS
  shortened: number;       // 大きさのために説明を縮めた回の数
  cut: number;             // 大きさのために落とした回の数
  dropped: number;         // 形がおかしくて落とした回の数
  candidates: number; with_image: number; image_failed: number; image_skipped: number;
  released_oldest: number; // 空けたまま公開を確かめられていない席の、一番古い物からの秒（無ければ 0）
};
export type Trimmed = { events: SourceEvent[]; shortened: number; cut: number };

const CONTROL_KEYS = ["min_board", "stop_below", "notice"];
const MAX_NOTICE_CHARS = 120;
// 改行と制御文字（C0・DEL・C1）と、行・段落の区切り（U+2028・U+2029）
const NOTICE_BAD_RE = /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{2028}\u{2029}]/u;
const PLACEHOLDER_AV = "00000000";

const encoder = new TextEncoder();
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type ImageFields = { img: number | null; iv: string | null; iw: number | null; ih: number | null };
const NO_IMAGE: ImageFields = { img: null, iv: null, iw: null, ih: null };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function hasExactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

// 字数はコードポイントで数える（DB の char_length と同じ）
function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function byteLength(s: string): number {
  return encoder.encode(s).length;
}

export function parseControl(raw: unknown): Control {
  if (!isRecord(raw) || !hasExactKeys(raw, CONTROL_KEYS)) throw new Error("control: invalid keys");
  const { min_board, stop_below, notice } = raw;
  if (!isNonNegInt(min_board)) throw new Error("control: invalid min_board");
  if (!isNonNegInt(stop_below)) throw new Error("control: invalid stop_below");
  if (stop_below > min_board) throw new Error("control: stop_below is greater than min_board");
  if (typeof notice !== "string") throw new Error("control: notice is not a string");
  if (charCount(notice) > MAX_NOTICE_CHARS) throw new Error(`control: notice is longer than ${MAX_NOTICE_CHARS} chars`);
  if (NOTICE_BAD_RE.test(notice)) throw new Error("control: notice has a newline or a control character");
  return { min_board, stop_below, notice };
}

// N 字以下に切る（… を含めて N 字以下）。書記素の切れ目で切り、字とそれに付く記号を離さない。N = 0 は空文字
function cutDesc(d: string, n: number): string {
  if (n <= 0) return "";
  const keep = n - 1;
  let out = "";
  let used = 0;
  for (const { segment } of segmenter.segment(d)) {
    const len = charCount(segment);
    if (used + len > keep) break;
    out += segment;
    used += len;
  }
  return out + "…";
}

// UTC・秒まで・Z
function isoSec(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function toFeedEvent(ev: SourceEvent, image: ImageFields): FeedEvent {
  return {
    id: ev.id, t: ev.t, s: ev.s, e: ev.e, c: [...ev.c],
    it: ev.it, pf: [...ev.pf], acc: ev.acc, d: ev.d,
    sid: ev.sid, img: image.img, iv: image.iv, iw: image.iw, ih: image.ih,
    grp: null, wld: null,
  };
}

// 鍵の順は型の順（直列にした文字の順になる）
function assemble(
  source: Source, events: FeedEvent[], control: Control, gen: number, av: string, ep: number, nowSec: number,
): Feed {
  return {
    v: 1, gen, ep, ts: nowSec, generated_at: isoSec(nowSec),
    img_ttl: IMG_TTL_SEC, feed_ttl: FEED_TTL_SEC,
    min_board: control.min_board, stop_below: control.stop_below,
    disabled: false, notice: control.notice, av,
    categories: source.categories.map((c) => ({ id: c.id, ja: c.name, en: CATEGORY_EN[c.id] ?? c.name })),
    events,
  };
}

// 配る回と説明の長さを決める（席を決める前に呼ぶ）。画像の項目を全部 null・gen を prevGen + 1・av を 8 字にして測り、
// MAX_FEED_BYTES − IMAGE_FIELD_RESERVE_BYTES に収まるまで、遠い回から説明を縮め、それでも超えれば遠い回から落とす
export function trimSource(source: Source, control: Control, prevGen: number, ep: number, nowSec: number): Trimmed {
  const limit = MAX_FEED_BYTES - IMAGE_FIELD_RESERVE_BYTES;
  const n = source.events.length;
  const descs = source.events.map((ev) => ev.d);
  const cutOnce = new Array<boolean>(n).fill(false);
  const alive = new Array<boolean>(n).fill(true);

  // 全体のバイト数 = 回の無い全体 + 回ごとのバイト数の和 + 回の間のカンマ（字下げなしの JSON は、ただのつなぎ合わせ）
  const base = byteLength(JSON.stringify(assemble(source, [], control, prevGen + 1, PLACEHOLDER_AV, ep, nowSec)));
  const eventBytes = (i: number): number =>
    byteLength(JSON.stringify(toFeedEvent({ ...source.events[i], d: descs[i] }, NO_IMAGE)));
  const sizes = source.events.map((_, i) => eventBytes(i));
  let sum = sizes.reduce((a, b) => a + b, 0);
  let count = n;
  const total = (): number => base + sum + Math.max(count - 1, 0);

  // 遠い順: 始まりが遅い順。同じ始まりは後ろの回から
  const farOrder = [...source.events.keys()].sort((a, b) => {
    const sa = source.events[a].s;
    const sb = source.events[b].s;
    return sa !== sb ? sb - sa : b - a;
  });

  for (const step of DESC_STEPS) {
    if (total() <= limit) break;
    for (const i of farOrder) {
      if (total() <= limit) break;
      const needs = step === 0 ? descs[i] !== "" : charCount(descs[i]) > step;
      if (!needs) continue;
      descs[i] = cutDesc(descs[i], step);
      cutOnce[i] = true;
      const next = eventBytes(i);
      sum += next - sizes[i];
      sizes[i] = next;
    }
  }

  let cut = 0;
  for (const i of farOrder) {
    if (total() <= limit) break;
    alive[i] = false;
    sum -= sizes[i];
    count--;
    cut++;
  }
  if (total() > limit) throw new Error("feed: the feed does not fit even with no events");

  const events: SourceEvent[] = [];
  let shortened = 0;
  source.events.forEach((ev, i) => {
    if (!alive[i]) return;
    if (cutOnce[i]) shortened++;
    events.push({ ...ev, c: [...ev.c], pf: [...ev.pf], d: descs[i] });
  });

  // 足し算の測り方が、本当に直列にした物と合うか（合わなければ作りの誤り）
  const measured = byteLength(JSON.stringify(
    assemble(source, events.map((ev) => toFeedEvent(ev, NO_IMAGE)), control, prevGen + 1, PLACEHOLDER_AV, ep, nowSec),
  ));
  if (measured !== total()) throw new Error("feed: the measured size does not match");

  return { events, shortened, cut };
}

function imageOf(state: State, eventId: string): ImageFields {
  const slot = slotOf(state, eventId);
  if (slot === null) return NO_IMAGE;
  const held = state.slots[slot] as HeldSlot;
  if (held.sha === null || held.iv === null || held.w === null || held.h === null) return NO_IMAGE;
  return { img: slot, iv: held.iv, iw: held.w, ih: held.h };
}

export function buildFeed(
  source: Source, trimmed: Trimmed, state: State, control: Control, av: string, ep: number, nowSec: number,
): Feed {
  const events = trimmed.events.map((ev) => toFeedEvent(ev, imageOf(state, ev.id)));
  return assemble(source, events, control, state.gen, av, ep, nowSec);
}

export function serializeFeed(feed: Feed): Uint8Array {
  const bytes = encoder.encode(JSON.stringify(feed));
  if (bytes.length > MAX_FEED_BYTES) {
    throw new Error(`feed: feed.json is ${bytes.length} bytes (over ${MAX_FEED_BYTES})`);
  }
  return bytes;
}
