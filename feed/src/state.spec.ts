import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMG_TTL_SEC, POSTER_REV, SLOT_COOLDOWN_SEC, SLOT_COUNT } from "./config";
import type { SourceEvent } from "./source";
import {
  atlasVersion,
  assertStateClock,
  candidatesOf,
  confirmReleased,
  emptyState,
  endOf,
  eventKey,
  freeSlotNumbers,
  oldestReleasedAge,
  parseState,
  posterVersion,
  releaseSlots,
  sameSlots,
  serializeState,
  slotOf,
  slotVersions,
  sourceKey,
  type HeldSlot,
  type Slot,
  type State,
} from "./state";

// 試験用のにせの値だけを使う（本物の回の ID・画像の元の住所・鍵は書かない）
const NOW = 1797251520;
const HOUR = 3600;
const DAY = 86400;

function uuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `11111111-1111-4111-8111-${hex}`;
}

function fakeSrc(n: number): string {
  return `https://example.invalid/img/${n}.jpg`;
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function ev(n: number, over: Partial<SourceEvent> = {}): SourceEvent {
  return {
    id: uuid(n), t: "題名", s: NOW + n * HOUR, e: NOW + n * HOUR + 2 * HOUR,
    c: [6], it: null, pf: ["pc"], acc: null, d: "説明", sid: null, img_src: fakeSrc(n),
    ...over,
  };
}

// 絵のある席
function held(n: number, over: Partial<HeldSlot> = {}): HeldSlot {
  const sha = sha256Hex(`poster-file-${n}`);
  return {
    ev: eventKey(uuid(n)), k: sourceKey(fakeSrc(n)),
    iv: posterVersion(sha), sha, w: 543, h: 768, fails: 0,
    ...over,
  };
}

function stateWith(slots: Record<number, Slot>, over: Partial<State> = {}): State {
  const s = emptyState();
  const all: Slot[] = s.slots.slice();
  for (const [i, v] of Object.entries(slots)) all[Number(i)] = v;
  return { ...s, gen: 5, ep: 3, committed_at: NOW - 60, ...over, slots: all };
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object") {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

// JSON にしてから中身を差し替える（parseState の試験用）
function rawOf(s: State): Record<string, unknown> {
  return JSON.parse(JSON.stringify(s)) as Record<string, unknown>;
}

describe("candidatesOf", () => {
  it("候補: 終わっていない回だけ", () => {
    const ended = ev(1, { s: NOW - 5 * HOUR, e: NOW - 1 });
    const endsNow = ev(2, { s: NOW - 5 * HOUR, e: NOW });
    const live = ev(3, { s: NOW - 5 * HOUR, e: NOW + 1 });
    const noEndIn = ev(4, { s: NOW - 3 * HOUR + 1, e: null });
    const noEndOut = ev(5, { s: NOW - 3 * HOUR, e: null });
    const ids = candidatesOf([ended, endsNow, live, noEndIn, noEndOut], NOW).map((x) => x.id);
    expect(ids).toEqual([live.id, noEndIn.id]);
  });

  it("候補: 14 日より先は候補でない", () => {
    const at14 = ev(1, { s: NOW + 14 * DAY, e: null });
    const before14 = ev(2, { s: NOW + 14 * DAY - 1, e: null });
    const ids = candidatesOf([at14, before14], NOW).map((x) => x.id);
    expect(ids).toEqual([before14.id]);
  });

  it("候補: 画像の無い回は候補でない", () => {
    const ids = candidatesOf([ev(1, { img_src: null }), ev(2)], NOW).map((x) => x.id);
    expect(ids).toEqual([uuid(2)]);
  });

  it("候補の順（s・id の順）", () => {
    const a = ev(3, { s: NOW + 100 });
    const b = ev(1, { s: NOW + 200 });
    const c = ev(2, { s: NOW + 100 });
    const input = [b, a, c];
    const ids = candidatesOf(input, NOW).map((x) => x.id);
    expect(ids).toEqual([uuid(2), uuid(3), uuid(1)]);
    // 入力の並びは変えない
    expect(input.map((x) => x.id)).toEqual([uuid(1), uuid(3), uuid(2)]);
  });

  it("endOf: e が null なら s + 3 時間", () => {
    expect(endOf({ s: 100, e: null })).toBe(100 + 3 * HOUR);
    expect(endOf({ s: 100, e: 200 })).toBe(200);
  });
});

describe("releaseSlots・confirmReleased", () => {
  it("候補に居る回の席はそのまま", () => {
    const prev = stateWith({ 3: held(1), 10: held(2) });
    const next = releaseSlots(prev, new Set([eventKey(uuid(1)), eventKey(uuid(2))]), NOW);
    expect(next.slots[3]).toEqual(held(1));
    expect(next.slots[10]).toEqual(held(2));
    expect(next.slots).toEqual(prev.slots);
  });

  it("候補から外れた席", () => {
    const prev = stateWith({ 3: held(1), 10: held(2) });
    const next = releaseSlots(prev, new Set([eventKey(uuid(2))]), NOW);
    expect(next.slots[3]).toEqual({ released_at: NOW, released_gen: prev.gen + 1 });
    expect(Object.keys(next.slots[3] as object).sort()).toEqual(["released_at", "released_gen"]);
    const text = JSON.stringify(next.slots[3]);
    expect(text).not.toContain(eventKey(uuid(1)));
    expect(text).not.toContain(sourceKey(fakeSrc(1)));
    expect(next.slots[10]).toEqual(held(2));
  });

  it("空けたばかりの席は空きに数えない", () => {
    const s = stateWith({ 0: { released_at: NOW, released_gen: 5 }, 1: { free_at: NOW + 10 }, 2: held(1) });
    const free = freeSlotNumbers(s);
    expect(free).not.toContain(0);
    expect(free).not.toContain(1);
    expect(free).not.toContain(2);
    expect(free[0]).toBe(3);
    expect(free).toHaveLength(SLOT_COUNT - 3);
  });

  it("公開を確かめるまで時間が進まない", () => {
    let s = releaseSlots(stateWith({ 4: held(1) }), new Set(), NOW);
    const released = s.slots[4];
    expect(released).toEqual({ released_at: NOW, released_gen: 6 });
    for (let h = 1; h <= 100; h++) {
      s = releaseSlots(s, new Set(), NOW + h * HOUR);
      expect(s.slots[4]).toEqual(released);
      s = confirmReleased(s, () => false, NOW + h * HOUR);
      expect(s.slots[4]).toEqual(released);
      expect(freeSlotNumbers(s)).not.toContain(4);
    }
  });

  it("確かめた時から 48 時間", () => {
    const s0 = stateWith({ 4: { released_at: NOW - HOUR, released_gen: 5 } });
    const s1 = confirmReleased(s0, () => true, NOW);
    expect(s1.slots[4]).toEqual({ free_at: NOW + 172800 });
    const s2 = releaseSlots(s1, new Set(), NOW + 172800 - 1);
    expect(s2.slots[4]).toEqual({ free_at: NOW + 172800 });
    expect(freeSlotNumbers(s2)).not.toContain(4);
    const s3 = releaseSlots(s2, new Set(), NOW + 172800);
    expect(s3.slots[4]).toBeNull();
    expect(freeSlotNumbers(s3)).toContain(4);
  });

  it("isBlankPublished に渡る値", () => {
    const s = stateWith({
      2: { released_at: NOW - 100, released_gen: 4 },
      9: { released_at: NOW - 200, released_gen: 5 },
      11: held(1),
      12: { free_at: NOW + 10 },
    });
    const calls: [number, number, number][] = [];
    const next = confirmReleased(s, (slot, at, gen) => {
      calls.push([slot, at, gen]);
      return slot === 9;
    }, NOW);
    expect(calls).toEqual([[2, NOW - 100, 4], [9, NOW - 200, 5]]);
    expect(next.slots[2]).toEqual({ released_at: NOW - 100, released_gen: 4 });
    expect(next.slots[9]).toEqual({ free_at: NOW + SLOT_COOLDOWN_SEC });
    expect(next.slots[11]).toEqual(held(1));
    expect(next.slots[12]).toEqual({ free_at: NOW + 10 });
  });

  it("入力を書き換えない", () => {
    const prev = deepFreeze(stateWith({
      0: held(1), 1: held(2), 2: { released_at: NOW - 10, released_gen: 5 }, 3: { free_at: NOW - 1 },
    }));
    const copy = JSON.parse(JSON.stringify(prev));
    expect(() => {
      const r = releaseSlots(prev, new Set([eventKey(uuid(2))]), NOW);
      confirmReleased(deepFreeze(r), () => true, NOW);
      confirmReleased(prev, () => true, NOW);
    }).not.toThrow();
    expect(prev).toEqual(copy);
  });
});

describe("oldestReleasedAge", () => {
  it("released_at が 2 つ（1 時間前・3 時間前）→ 10800。無ければ 0", () => {
    const s = stateWith({ 1: { released_at: NOW - HOUR, released_gen: 5 }, 7: { released_at: NOW - 3 * HOUR, released_gen: 5 } });
    expect(oldestReleasedAge(s, NOW)).toBe(10800);
    expect(oldestReleasedAge(stateWith({ 1: held(1), 2: { free_at: NOW + 5 } }), NOW)).toBe(0);
  });

  it("先の時刻は 0（負にならない）", () => {
    const s = stateWith({ 1: { released_at: NOW + 300, released_gen: 5 } });
    expect(oldestReleasedAge(s, NOW)).toBe(0);
  });
});

describe("emptyState", () => {
  it("gen: 0・ep: 0・committed_at: 0・64 席とも null・poster_rev は POSTER_REV", () => {
    const s = emptyState();
    expect(s.v).toBe(1);
    expect(s.gen).toBe(0);
    expect(s.ep).toBe(0);
    expect(s.committed_at).toBe(0);
    expect(s.poster_rev).toBe(POSTER_REV);
    expect(s.slots).toHaveLength(64);
    expect(s.slots.every((x) => x === null)).toBe(true);
  });
});

describe("parseState", () => {
  const good = stateWith({ 0: held(1), 1: { released_at: NOW - 10, released_gen: 5 }, 2: { free_at: NOW + 100 } });

  it("正しい形を通す", () => {
    expect(parseState(rawOf(good))).toEqual(good);
  });

  const cases: [string, (r: Record<string, unknown>) => void][] = [
    ["長さが 64 でない", (r) => { (r.slots as unknown[]).pop(); }],
    ["長さが 65", (r) => { (r.slots as unknown[]).push(null); }],
    ["v が 1 でない", (r) => { r.v = 2; }],
    ["gen が負", (r) => { r.gen = -1; }],
    ["一番上に知らない鍵", (r) => { r.extra = 1; }],
    ["席に知らない鍵 src", (r) => { (r.slots as Record<string, unknown>[])[0].src = fakeSrc(1); }],
    ["席に知らない鍵 id", (r) => { (r.slots as Record<string, unknown>[])[0].id = uuid(1); }],
    ["空けた席に知らない鍵 ev", (r) => { (r.slots as Record<string, unknown>[])[1].ev = eventKey(uuid(1)); }],
    ["k が 16 進 64 字でない", (r) => { (r.slots as Record<string, unknown>[])[0].k = "z".repeat(64); }],
    ["k が 63 字", (r) => { (r.slots as Record<string, unknown>[])[0].k = "a".repeat(63); }],
    ["iv が 7 字", (r) => { (r.slots as Record<string, unknown>[])[0].iv = "abcdef1"; }],
    ["同じ ev が 2 席", (r) => { (r.slots as unknown[])[5] = held(1, { k: sourceKey(fakeSrc(9)) }); }],
    ["sha が null なのに w が数", (r) => {
      Object.assign((r.slots as Record<string, unknown>[])[0], { iv: null, sha: null, w: 100, h: null });
    }],
    ["iv だけ null", (r) => { (r.slots as Record<string, unknown>[])[0].iv = null; }],
    ["w が 769", (r) => { (r.slots as Record<string, unknown>[])[0].w = 769; }],
    ["fails が 6", (r) => { (r.slots as Record<string, unknown>[])[0].fails = 6; }],
    ["fails が負", (r) => { (r.slots as Record<string, unknown>[])[0].fails = -1; }],
    ["free_at が小数", (r) => { (r.slots as Record<string, unknown>[])[2].free_at = NOW + 0.5; }],
    ["released_gen が 0", (r) => { (r.slots as Record<string, unknown>[])[1].released_gen = 0; }],
    ["released_gen が控えの gen より大きい", (r) => { (r.slots as Record<string, unknown>[])[1].released_gen = 6; }],
    ["ep が負", (r) => { r.ep = -1; }],
    ["committed_at が小数", (r) => { r.committed_at = 1.5; }],
    ["席が数", (r) => { (r.slots as unknown[])[3] = 0; }],
    ["poster_rev が無い", (r) => { delete r.poster_rev; }],
    ["poster_rev が 0", (r) => { r.poster_rev = 0; }],
    ["poster_rev が小数", (r) => { r.poster_rev = 1.5; }],
  ];
  for (const [name, breakIt] of cases) {
    it(`例外: ${name}`, () => {
      const r = rawOf(good);
      breakIt(r);
      expect(() => parseState(r)).toThrow();
    });
  }

  it("絵の無い席（4 つとも null）は通す", () => {
    const s = stateWith({ 0: held(1, { iv: null, sha: null, w: null, h: null, fails: 5 }) });
    expect(parseState(rawOf(s))).toEqual(s);
  });
});

describe("assertStateClock", () => {
  const LIMIT = 600;
  it("released_at: 今の 10 分後ちょうどは通る・10 分と 1 秒後は例外", () => {
    expect(() => assertStateClock(stateWith({ 0: { released_at: NOW + LIMIT, released_gen: 5 } }), NOW)).not.toThrow();
    expect(() => assertStateClock(stateWith({ 0: { released_at: NOW + LIMIT + 1, released_gen: 5 } }), NOW)).toThrow();
  });

  it("free_at: 今 + 48 時間 + 10 分ちょうどは通る・1 秒超えると例外", () => {
    expect(() => assertStateClock(stateWith({ 0: { free_at: NOW + 48 * HOUR + LIMIT } }), NOW)).not.toThrow();
    expect(() => assertStateClock(stateWith({ 0: { free_at: NOW + 48 * HOUR + LIMIT + 1 } }), NOW)).toThrow();
  });

  it("committed_at: 今の 10 分後ちょうどは通る・10 分と 1 秒後は例外", () => {
    expect(() => assertStateClock(stateWith({}, { committed_at: NOW + LIMIT }), NOW)).not.toThrow();
    expect(() => assertStateClock(stateWith({}, { committed_at: NOW + LIMIT + 1 }), NOW)).toThrow();
  });
});

describe("serializeState", () => {
  it("serializeState → parseState で元と等しい", () => {
    const s = stateWith({ 0: held(1), 1: { released_at: NOW - 10, released_gen: 5 }, 2: { free_at: NOW + 100 }, 63: held(2) });
    const text = serializeState(s);
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain('\n "v": 1');
    expect(parseState(JSON.parse(text))).toEqual(s);
  });
});

describe("eventKey・sourceKey", () => {
  it("同じ入力は同じ値・違う入力は違う値・入力の文字を含まない", () => {
    for (const f of [eventKey, sourceKey]) {
      const a = f(uuid(1));
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(f(uuid(1))).toBe(a);
      expect(f(uuid(2))).not.toBe(a);
      expect(a).not.toContain(uuid(1));
    }
    const s = sourceKey(fakeSrc(1));
    expect(s).toMatch(/^[0-9a-f]{64}$/);
    expect(s).not.toContain("example");
    expect(sourceKey(fakeSrc(2))).not.toBe(s);
  });
});

describe("posterVersion・atlasVersion", () => {
  const A = sha256Hex("shrunk-poster-a");
  const B = sha256Hex("shrunk-poster-b");

  it("posterVersion: 16 進 8 字・同じ入力は同じ値・違う入力は違う値・入力の頭 8 字とは違う", () => {
    const v = posterVersion(A);
    expect(v).toMatch(/^[0-9a-f]{8}$/);
    expect(posterVersion(A)).toBe(v);
    expect(posterVersion(B)).not.toBe(v);
    expect(v).not.toBe(A.slice(0, 8));
    expect(posterVersion(B)).not.toBe(B.slice(0, 8));
  });

  it("atlasVersion: 16 進 8 字・1 つの iv が変わると変わる・入れ替えると変わる・長さが 64 でなければ例外", () => {
    const ivs: (string | null)[] = Array(64).fill(null);
    ivs[0] = "aaaaaaaa";
    ivs[5] = "bbbbbbbb";
    const v = atlasVersion(ivs);
    expect(v).toMatch(/^[0-9a-f]{8}$/);
    expect(atlasVersion(ivs.slice())).toBe(v);
    const changed = ivs.slice();
    changed[5] = "cccccccc";
    expect(atlasVersion(changed)).not.toBe(v);
    const swapped = ivs.slice();
    swapped[0] = "bbbbbbbb";
    swapped[5] = "aaaaaaaa";
    expect(atlasVersion(swapped)).not.toBe(v);
    expect(() => atlasVersion(ivs.slice(0, 63))).toThrow();
    expect(() => atlasVersion([...ivs, null])).toThrow();
  });

  describe("版の番号と絵の版（config を差し替える）", () => {
    afterEach(() => {
      vi.doUnmock("./config");
      vi.resetModules();
    });

    async function loadWith(posterRev: number, atlasRev: number): Promise<typeof import("./state")> {
      vi.resetModules();
      vi.doMock("./config", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./config")>()),
        POSTER_REV: posterRev,
        ATLAS_REV: atlasRev,
      }));
      return await import("./state");
    }

    it("POSTER_REV を 2 にすると posterVersion が変わり、atlasVersion は変わらない。ATLAS_REV を 2 にするとその逆", async () => {
      const ivs: (string | null)[] = Array(64).fill(null);
      ivs[3] = "a81f22c7";
      const base = await loadWith(1, 1);
      const p2 = await loadWith(2, 1);
      const a2 = await loadWith(1, 2);
      expect(p2.posterVersion(A)).not.toBe(base.posterVersion(A));
      expect(p2.atlasVersion(ivs)).toBe(base.atlasVersion(ivs));
      expect(a2.atlasVersion(ivs)).not.toBe(base.atlasVersion(ivs));
      expect(a2.posterVersion(A)).toBe(base.posterVersion(A));
      // emptyState の poster_rev も今の POSTER_REV に従う
      expect(p2.emptyState().poster_rev).toBe(2);
    });
  });
});

describe("sameSlots", () => {
  it("席が同じで poster_rev だけ違う 2 つは false", () => {
    const a = stateWith({ 0: held(1) });
    const b = { ...a, slots: a.slots.slice(), poster_rev: a.poster_rev + 1 };
    expect(sameSlots(a, b)).toBe(false);
  });

  it("席と poster_rev が同じで、gen・ep・committed_at だけ違う 2 つは true", () => {
    const a = stateWith({ 0: held(1), 1: { released_at: NOW, released_gen: 5 }, 2: { free_at: NOW + 1 } });
    const b = parseState(rawOf({ ...a, gen: a.gen + 3, ep: a.ep + 1, committed_at: a.committed_at + 99 }));
    expect(sameSlots(a, b)).toBe(true);
  });

  it("席の中身が違えば false", () => {
    const a = stateWith({ 0: held(1) });
    expect(sameSlots(a, stateWith({ 0: held(1, { fails: 1 }) }))).toBe(false);
    expect(sameSlots(a, stateWith({ 1: held(1) }))).toBe(false);
    expect(sameSlots(a, stateWith({ 0: { released_at: NOW, released_gen: 5 } }))).toBe(false);
  });
});

describe("slotVersions・slotOf", () => {
  it("slotVersions: 絵のある席は iv・ほかは null", () => {
    const s = stateWith({
      0: held(1), 1: held(2, { iv: null, sha: null, w: null, h: null }),
      2: { released_at: NOW, released_gen: 5 }, 3: { free_at: NOW + 1 },
    });
    const v = slotVersions(s);
    expect(v).toHaveLength(64);
    expect(v[0]).toBe(held(1).iv);
    expect(v.slice(1).every((x) => x === null)).toBe(true);
  });

  it("slotOf: 回の ID を渡すと、eventKey が合う席の番号", () => {
    const s = stateWith({ 17: held(1), 40: held(2) });
    expect(slotOf(s, uuid(1))).toBe(17);
    expect(slotOf(s, uuid(2))).toBe(40);
    expect(slotOf(s, uuid(3))).toBeNull();
  });
});

describe("間の式", () => {
  it("SLOT_COOLDOWN_SEC >= 4 * IMG_TTL_SEC", () => {
    expect(SLOT_COOLDOWN_SEC).toBeGreaterThanOrEqual(4 * IMG_TTL_SEC);
  });
});
