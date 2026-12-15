import { createHash } from "node:crypto";
import {
  ATLAS_REV,
  DEFAULT_LIVE_SEC,
  IMAGE_WINDOW_SEC,
  MAX_SLOT_FAILS,
  POSTER_MAX_SIDE,
  POSTER_REV,
  SLOT_COOLDOWN_SEC,
  SLOT_COUNT,
  STATE_MAX_FUTURE_SEC,
} from "./config";
import type { SourceEvent } from "./source";

export type HeldSlot = {
  ev: string;            // 回の ID の SHA-256（16 進 64 字）。回の ID そのものは入れない
  k: string;             // 画像の元の住所の SHA-256（16 進 64 字）
  iv: string | null;     // 絵の版（16 進 8 字）。null＝今は絵が無い
  sha: string | null;    // 完成した大きい絵のファイルの SHA-256。iv・sha・w・h は、4 つとも null か、4 つとも値
  w: number | null; h: number | null;
  fails: number;         // 続けて絵を作れなかった数。0 以上 MAX_SLOT_FAILS 未満
};
type ReleasedSlot = { released_at: number; released_gen: number };
type CoolingSlot = { free_at: number };
export type Slot =
  | HeldSlot
  | ReleasedSlot   // 空けた。released_gen は空けた生成の控えの版。空の絵が公開されたのを、まだ確かめていない（渡さない）
  | CoolingSlot    // 空の絵の公開を確かめた。この秒まで渡さない
  | null;          // 空き
export type State = { v: 1; gen: number; ep: number; committed_at: number; poster_rev: number; slots: Slot[] };

const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX8_RE = /^[0-9a-f]{8}$/;
const STATE_KEYS = ["v", "gen", "ep", "committed_at", "poster_rev", "slots"];
const HELD_KEYS = ["ev", "k", "iv", "sha", "w", "h", "fails"];
const RELEASED_KEYS = ["released_at", "released_gen"];
const COOLING_KEYS = ["free_at"];

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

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

function isHeld(s: Slot): s is HeldSlot {
  return s !== null && "ev" in s;
}

function isReleased(s: Slot): s is ReleasedSlot {
  return s !== null && "released_at" in s;
}

function isCooling(s: Slot): s is CoolingSlot {
  return s !== null && "free_at" in s;
}

function copySlot(s: Slot): Slot {
  return s === null ? null : { ...s };
}

export function emptyState(): State {
  return { v: 1, gen: 0, ep: 0, committed_at: 0, poster_rev: POSTER_REV, slots: Array<Slot>(SLOT_COUNT).fill(null) };
}

function parseSlot(v: unknown, i: number, gen: number): Slot {
  if (v === null) return null;
  if (!isRecord(v)) throw new Error(`state: slot ${i} is not an object`);
  if (hasExactKeys(v, HELD_KEYS)) {
    const { ev, k, iv, sha, w, h, fails } = v;
    if (typeof ev !== "string" || !HEX64_RE.test(ev)) throw new Error(`state: slot ${i} has an invalid ev`);
    if (typeof k !== "string" || !HEX64_RE.test(k)) throw new Error(`state: slot ${i} has an invalid k`);
    if (!isNonNegInt(fails) || fails >= MAX_SLOT_FAILS) throw new Error(`state: slot ${i} has an invalid fails`);
    const allNull = iv === null && sha === null && w === null && h === null;
    if (!allNull) {
      if (typeof iv !== "string" || !HEX8_RE.test(iv)) throw new Error(`state: slot ${i} has an invalid iv`);
      if (typeof sha !== "string" || !HEX64_RE.test(sha)) throw new Error(`state: slot ${i} has an invalid sha`);
      for (const side of [w, h]) {
        if (!isNonNegInt(side) || side < 1 || side > POSTER_MAX_SIDE) throw new Error(`state: slot ${i} has an invalid size`);
      }
    }
    return { ev, k, iv: iv as string | null, sha: sha as string | null, w: w as number | null, h: h as number | null, fails };
  }
  if (hasExactKeys(v, RELEASED_KEYS)) {
    const { released_at, released_gen } = v;
    if (!isNonNegInt(released_at)) throw new Error(`state: slot ${i} has an invalid released_at`);
    if (!isNonNegInt(released_gen) || released_gen < 1 || released_gen > gen) {
      throw new Error(`state: slot ${i} has an invalid released_gen`);
    }
    return { released_at, released_gen };
  }
  if (hasExactKeys(v, COOLING_KEYS)) {
    const { free_at } = v;
    if (!isNonNegInt(free_at)) throw new Error(`state: slot ${i} has an invalid free_at`);
    return { free_at };
  }
  throw new Error(`state: slot ${i} has unknown keys`);
}

export function parseState(raw: unknown): State {
  if (!isRecord(raw) || !hasExactKeys(raw, STATE_KEYS)) throw new Error("state: invalid top-level keys");
  const { v, gen, ep, committed_at, poster_rev, slots } = raw;
  if (v !== 1) throw new Error("state: v is not 1");
  if (!isNonNegInt(gen)) throw new Error("state: invalid gen");
  if (!isNonNegInt(ep)) throw new Error("state: invalid ep");
  if (!isNonNegInt(committed_at)) throw new Error("state: invalid committed_at");
  if (!isNonNegInt(poster_rev) || poster_rev < 1) throw new Error("state: invalid poster_rev");
  if (!Array.isArray(slots) || slots.length !== SLOT_COUNT) throw new Error(`state: slots length is not ${SLOT_COUNT}`);
  const out = slots.map((s, i) => parseSlot(s, i, gen));
  const seen = new Set<string>();
  for (const s of out) {
    if (!isHeld(s)) continue;
    if (seen.has(s.ev)) throw new Error("state: the same ev is in two slots");
    seen.add(s.ev);
  }
  return { v: 1, gen, ep, committed_at, poster_rev, slots: out };
}

// 控えの時刻が先すぎれば例外（時計の異常で付いた先の時刻が、席を長く止めないように）
export function assertStateClock(state: State, nowSec: number): void {
  const limit = nowSec + STATE_MAX_FUTURE_SEC;
  if (state.committed_at > limit) throw new Error("state: committed_at is too far in the future");
  state.slots.forEach((s, i) => {
    if (isReleased(s) && s.released_at > limit) throw new Error(`state: slot ${i} released_at is too far in the future`);
    if (isCooling(s) && s.free_at > limit + SLOT_COOLDOWN_SEC) throw new Error(`state: slot ${i} free_at is too far in the future`);
  });
}

// 字下げ 1・最後に改行（差分が読めるように）
export function serializeState(state: State): string {
  return JSON.stringify(state, null, 1) + "\n";
}

export function eventKey(eventId: string): string {
  return sha256Hex(eventId);
}

export function sourceKey(src: string): string {
  return sha256Hex(src);
}

// 絵を仕上げる前に決める印。引数は縮めた絵（版の印を入れる前の物）の SHA-256
export function posterVersion(rawPosterSha256Hex: string): string {
  return sha256Hex("poster:" + POSTER_REV + ":" + rawPosterSha256Hex).slice(0, 8);
}

export function atlasVersion(ivs: (string | null)[]): string {
  if (ivs.length !== SLOT_COUNT) throw new Error(`state: atlasVersion needs ${SLOT_COUNT} versions`);
  return sha256Hex("atlas:" + ATLAS_REV + ":" + ivs.map((v) => v ?? "-").join(",")).slice(0, 8);
}

// 席ごとの iv（絵の無い席・空けた席・空きは null）
export function slotVersions(state: State): (string | null)[] {
  return state.slots.map((s) => (isHeld(s) ? s.iv : null));
}

export function endOf(ev: { s: number; e: number | null }): number {
  return ev.e ?? ev.s + DEFAULT_LIVE_SEC;
}

// 画像の候補。渡すのは「配る回」。s・id の順
export function candidatesOf(events: SourceEvent[], nowSec: number): SourceEvent[] {
  return events
    .filter((ev) => ev.img_src !== null && endOf(ev) > nowSec && ev.s < nowSec + IMAGE_WINDOW_SEC)
    .sort((a, b) => (a.s !== b.s ? a.s - b.s : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// 候補に居ない回の席を空ける（released_gen は prev.gen + 1）。free_at を過ぎた席を空きに戻す。gen・ep・committed_at は変えない
export function releaseSlots(prev: State, candidateKeys: ReadonlySet<string>, nowSec: number): State {
  const slots = prev.slots.map((s): Slot => {
    if (isHeld(s)) {
      return candidateKeys.has(s.ev) ? copySlot(s) : { released_at: nowSec, released_gen: prev.gen + 1 };
    }
    if (isCooling(s) && s.free_at <= nowSec) return null;
    return copySlot(s);
  });
  return { ...prev, slots };
}

// 空けた席のうち、空の絵の公開を確かめられた席だけを「確かめた」にする。確かめられない席は何時間たっても渡さない
export function confirmReleased(
  state: State,
  isBlankPublished: (slot: number, releasedAt: number, releasedGen: number) => boolean,
  nowSec: number,
): State {
  const slots = state.slots.map((s, i): Slot => {
    if (isReleased(s) && isBlankPublished(i, s.released_at, s.released_gen)) {
      return { free_at: nowSec + SLOT_COOLDOWN_SEC };
    }
    return copySlot(s);
  });
  return { ...state, slots };
}

export function freeSlotNumbers(state: State): number[] {
  const out: number[] = [];
  state.slots.forEach((s, i) => {
    if (s === null) out.push(i);
  });
  return out;
}

export function slotOf(state: State, eventId: string): number | null {
  const key = eventKey(eventId);
  const i = state.slots.findIndex((s) => isHeld(s) && s.ev === key);
  return i < 0 ? null : i;
}

// 一番古い released_at からの秒。無ければ 0。先の時刻でも負にしない
export function oldestReleasedAge(state: State, nowSec: number): number {
  let age = 0;
  for (const s of state.slots) {
    if (isReleased(s)) age = Math.max(age, nowSec - s.released_at);
  }
  return age;
}

function sameSlot(a: Slot, b: Slot): boolean {
  if (a === null || b === null) return a === b;
  if (isHeld(a)) {
    return isHeld(b) && a.ev === b.ev && a.k === b.k && a.iv === b.iv && a.sha === b.sha
      && a.w === b.w && a.h === b.h && a.fails === b.fails;
  }
  if (isReleased(a)) return isReleased(b) && a.released_at === b.released_at && a.released_gen === b.released_gen;
  return isCooling(b) && a.free_at === b.free_at;
}

// gen・ep・committed_at を除いて同じか（poster_rev が違えば「違う」）
export function sameSlots(a: State, b: State): boolean {
  return a.poster_rev === b.poster_rev
    && a.slots.length === b.slots.length
    && a.slots.every((s, i) => sameSlot(s, b.slots[i]));
}
