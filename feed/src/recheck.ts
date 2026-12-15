import { MAX_BUILD_AGE_SEC } from "./config";
import type { Source } from "./source";
import { eventKey, sourceKey, type HeldSlot, type Slot, type State } from "./state";

// keys は、今回配る回の eventKey（16 進 64 字・feed.json の回の順）。回の ID そのものは入れない
export type BuiltEvents = { v: 1; ts: number; keys: string[] };
export type RecheckResult = { ok: boolean; events: number; missing: number; checked: number; mismatched: number; ageSec: number };

const HEX64_RE = /^[0-9a-f]{64}$/;
const BUILT_KEYS = ["v", "ts", "keys"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasExactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

function isHeld(s: Slot): s is HeldSlot {
  return s !== null && "ev" in s;
}

export function parseBuiltEvents(raw: unknown): BuiltEvents {
  if (!isRecord(raw) || !hasExactKeys(raw, BUILT_KEYS)) throw new Error("recheck: the events list has invalid keys");
  const { v, ts, keys } = raw;
  if (v !== 1) throw new Error("recheck: the events list has v other than 1");
  if (typeof ts !== "number" || !Number.isInteger(ts) || ts <= 0) throw new Error("recheck: the events list has an invalid ts");
  if (!Array.isArray(keys)) throw new Error("recheck: the events list has no keys array");
  const seen = new Set<string>();
  for (const k of keys) {
    if (typeof k !== "string" || !HEX64_RE.test(k)) throw new Error("recheck: the events list has an invalid key");
    if (seen.has(k)) throw new Error("recheck: the events list has the same key twice");
    seen.add(k);
  }
  return { v: 1, ts, keys: [...keys] as string[] };
}

// 出す前の確かめ。① 配る回の全部が今も居る ② 絵を持つ席の全部が、今も同じ元の絵を出してよい
export function recheck(source: Source, state: State, built: BuiltEvents, nowSec: number): RecheckResult {
  const now = new Map(source.events.map((ev) => [eventKey(ev.id), ev]));
  const builtKeys = new Set(built.keys);
  const missing = built.keys.filter((k) => !now.has(k)).length;
  let checked = 0;
  let mismatched = 0;
  for (const s of state.slots) {
    if (!isHeld(s) || s.sha === null) continue;
    // 絵を持つ席の回が一覧に無いのは、作る側の誤り
    if (!builtKeys.has(s.ev)) throw new Error("recheck: a slot with an image is not in the events list");
    checked++;
    const ev = now.get(s.ev);
    if (ev === undefined || ev.img_src === null || sourceKey(ev.img_src) !== s.k) mismatched++;
  }
  const ageSec = nowSec - built.ts;
  const ok = missing === 0 && mismatched === 0 && ageSec >= 0 && ageSec <= MAX_BUILD_AGE_SEC;
  return { ok, events: built.keys.length, missing, checked, mismatched, ageSec };
}
