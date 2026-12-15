import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POSTER_REV, SLOT_COUNT, THUMB_PREFIX } from "./config";
import { parseBuiltEvents, recheck, type BuiltEvents } from "./recheck";
import { runRecheckMain } from "./recheck-main";
import type { Source, SourceEvent } from "./source";
import { eventKey, posterVersion, serializeState, sourceKey, type HeldSlot, type Slot, type State } from "./state";

// 試験用のにせの値だけを使う
const NOW = 1797251520;
const KEY = "sb_publishable_TESTONLY0000";
const roots: string[] = [];

function uuid(n: number): string {
  return `44444444-4444-4444-8444-${n.toString(16).padStart(12, "0")}`;
}

function srcOf(n: number, variant = 0): string {
  return `${THUMB_PREFIX}${uuid(n)}/${uuid(1000 + n + variant * 100)}.jpg`;
}

function ev(n: number, over: Partial<SourceEvent> = {}): SourceEvent {
  return {
    id: uuid(n), t: `題名${n}`, s: NOW + n * 3600, e: null, c: [6],
    it: null, pf: [], acc: null, d: "", sid: null, img_src: srcOf(n), ...over,
  };
}

function source(events: SourceEvent[], now = NOW): Source {
  return { now, total: events.length, categories: [], events, dropped: 0 };
}

function held(n: number): HeldSlot {
  const sha = createHash("sha256").update(`file-${n}`).digest("hex");
  return { ev: eventKey(uuid(n)), k: sourceKey(srcOf(n)), iv: posterVersion(sha), sha, w: 64, h: 64, fails: 0 };
}

// 配る回は 1・2・3（1 と 2 が絵を持つ席）
function fixture(): { state: State; built: BuiltEvents; events: SourceEvent[] } {
  const slots = Array<Slot>(SLOT_COUNT).fill(null);
  slots[0] = held(1);
  slots[1] = held(2);
  slots[2] = { ...held(4), iv: null, sha: null, w: null, h: null, fails: 1 };   // 絵の無い席は見ない
  const state: State = { v: 1, gen: 3, ep: 7, committed_at: NOW, poster_rev: POSTER_REV, slots };
  const built: BuiltEvents = { v: 1, ts: NOW, keys: [1, 2, 3].map((n) => eventKey(uuid(n))) };
  return { state, built, events: [ev(1), ev(2), ev(3, { img_src: null })] };
}

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

describe("recheck", () => {
  it("変わっていない", () => {
    const { state, built, events } = fixture();
    expect(recheck(source(events), state, built, NOW)).toEqual({ ok: true, events: 3, missing: 0, checked: 2, mismatched: 0, ageSec: 0 });
  });

  it("画像の無い回が消えた（絵を持つ席が 0 の時も見つける）", () => {
    const { state, built, events } = fixture();
    const r = recheck(source(events.slice(0, 2)), state, built, NOW);
    expect(r).toMatchObject({ ok: false, missing: 1, mismatched: 0 });
    const empty: State = { ...state, slots: Array<Slot>(SLOT_COUNT).fill(null) };
    const only: BuiltEvents = { v: 1, ts: NOW, keys: [eventKey(uuid(3))] };
    expect(recheck(source([]), empty, only, NOW)).toMatchObject({ ok: false, missing: 1, checked: 0 });
  });

  it("回が増えただけ", () => {
    const { state, built, events } = fixture();
    expect(recheck(source([...events, ev(9)]), state, built, NOW).ok).toBe(true);
  });

  it("同意を取り下げた", () => {
    const { state, built, events } = fixture();
    events[1] = { ...events[1], img_src: null };
    expect(recheck(source(events), state, built, NOW)).toMatchObject({ ok: false, mismatched: 1, missing: 0 });
  });

  it("画像が差し替わった・絵を持つ回が消えた", () => {
    const { state, built, events } = fixture();
    const replaced = [...events];
    replaced[0] = { ...replaced[0], img_src: srcOf(1, 1) };
    expect(recheck(source(replaced), state, built, NOW)).toMatchObject({ ok: false, mismatched: 1, missing: 0 });
    expect(recheck(source(events.slice(1)), state, built, NOW)).toMatchObject({ ok: false, mismatched: 1, missing: 1 });
  });

  it("配る回が 0", () => {
    const empty: State = { ...fixture().state, slots: Array<Slot>(SLOT_COUNT).fill(null) };
    expect(recheck(source([ev(1)]), empty, { v: 1, ts: NOW, keys: [] }, NOW)).toMatchObject({ ok: true, events: 0, checked: 0 });
  });

  it("一覧と控えが合わない（絵を持つ席の ev が一覧に無い）", () => {
    const { state, events } = fixture();
    const built: BuiltEvents = { v: 1, ts: NOW, keys: [eventKey(uuid(2)), eventKey(uuid(3))] };
    expect(() => recheck(source(events), state, built, NOW)).toThrow();
  });

  it("古すぎる・先すぎる（同じ DB の時計なので負は許さない）", () => {
    const { state, built, events } = fixture();
    const at = (d: number): boolean => recheck(source(events, NOW + d), state, built, NOW + d).ok;
    expect([-61, -60, -1].map(at)).toEqual([false, false, false]);
    expect([0, 1200].map(at)).toEqual([true, true]);
    expect(at(1201)).toBe(false);
  });
});

describe("parseBuiltEvents", () => {
  const ok = { v: 1, ts: NOW, keys: [eventKey(uuid(1)), eventKey(uuid(2))] };

  it("正しい物は通る", () => {
    expect(parseBuiltEvents(ok)).toEqual(ok);
  });

  it("知らない鍵・形の違う印・同じ印が 2 つ・v が 1 でない", () => {
    const bad: unknown[] = [
      { ...ok, extra: 1 },
      { ...ok, keys: ["abc"] },
      { ...ok, keys: [ok.keys[0].toUpperCase()] },
      { ...ok, keys: [ok.keys[0], ok.keys[0]] },
      { ...ok, v: 2 },
    ];
    for (const b of bad) expect(() => parseBuiltEvents(b)).toThrow();
  });
});

describe("runRecheckMain", () => {
  async function files(): Promise<{ stateFile: string; eventsFile: string }> {
    const root = await mkdtemp(join(tmpdir(), "recheck-"));
    roots.push(root);
    const { state, built } = fixture();
    const stateFile = join(root, "state.json");
    const eventsFile = join(root, "events.json");
    await writeFile(stateFile, serializeState(state));
    await writeFile(eventsFile, JSON.stringify(built) + "\n");
    return { stateFile, eventsFile };
  }

  it("BUILT_TS が一覧の ts と違う時は例外（関数を呼ばない）", async () => {
    const f = await files();
    const load = vi.fn(async () => source(fixture().events));
    await expect(runRecheckMain(
      { SUPABASE_PUBLISHABLE_KEY: KEY, STATE_FILE: f.stateFile, EVENTS_FILE: f.eventsFile, BUILT_TS: String(NOW + 1) }, load,
    )).rejects.toThrow(/BUILT_TS/);
    expect(load).toHaveBeenCalledTimes(0);
  });

  it("合っていれば source.now で確かめる", async () => {
    const f = await files();
    const load = vi.fn(async () => source(fixture().events, NOW + 30));
    const r = await runRecheckMain(
      { SUPABASE_PUBLISHABLE_KEY: KEY, STATE_FILE: f.stateFile, EVENTS_FILE: f.eventsFile, BUILT_TS: String(NOW) }, load,
    );
    expect(r).toEqual({ ok: true, events: 3, missing: 0, checked: 2, mismatched: 0, ageSec: 30 });
    expect(load).toHaveBeenCalledWith(KEY);
  });
});
