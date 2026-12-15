import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { IMAGE_FIELD_RESERVE_BYTES, MAX_FEED_BYTES, SLOT_COUNT } from "./config";
import { parseSource, type Source, type SourceCategory, type SourceEvent } from "./source";
import { emptyState, eventKey, type HeldSlot, type State } from "./state";
import {
  buildFeed,
  parseControl,
  serializeFeed,
  trimSource,
  type Control,
  type Feed,
  type Trimmed,
} from "./feed";

// 試験用のにせの値だけを使う（本物の回の ID・画像の元の住所・鍵は書かない）
const NOW = 1797251520;
const HOUR = 3600;
const EP = 37;
const PREV_GEN = 41;
const CONTROL: Control = { min_board: 1, stop_below: 0, notice: "" };
const LIMIT = MAX_FEED_BYTES - IMAGE_FIELD_RESERVE_BYTES;

const FEED_KEYS = [
  "v", "gen", "ep", "ts", "generated_at", "img_ttl", "feed_ttl", "min_board", "stop_below",
  "disabled", "notice", "av", "categories", "events",
];
const EVENT_KEYS = ["id", "t", "s", "e", "c", "it", "pf", "acc", "d", "sid", "img", "iv", "iw", "ih", "grp", "wld"];

function uuid(n: number): string {
  return `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
}

function fakeSrc(n: number): string {
  return `https://example.invalid/img/${n}.jpg`;
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// n が小さいほど始まりが近い（source.events は近い順）
function ev(n: number, over: Partial<SourceEvent> = {}): SourceEvent {
  return {
    id: uuid(n), t: "題名", s: NOW + n * HOUR, e: NOW + n * HOUR + 2 * HOUR,
    c: [6], it: null, pf: ["pc"], acc: null, d: "説明", sid: null, img_src: fakeSrc(n),
    ...over,
  };
}

const CATS: SourceCategory[] = [{ id: 6, name: "DJ", slug: "dj" }];

function src(events: SourceEvent[], categories: SourceCategory[] = CATS): Source {
  return { now: NOW, total: events.length, categories, events, dropped: 0 };
}

function stateWithGen(gen: number): State {
  return { ...emptyState(), gen };
}

function held(id: string, over: Partial<HeldSlot> = {}): HeldSlot {
  const sha = sha256Hex(`poster-file-${id}`);
  return { ev: eventKey(id), k: sha256Hex(`k-${id}`), iv: sha256Hex(`iv-${id}`).slice(0, 8), sha, w: 768, h: 768, fails: 0, ...over };
}

function chars(s: string): number {
  return [...s].length;
}

function bytesOf(feed: Feed): number {
  return serializeFeed(feed).length;
}

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function deepFreeze<T>(o: T): T {
  if (typeof o === "object" && o !== null) {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
}

function simple(events: SourceEvent[], state: State = stateWithGen(PREV_GEN + 1)): Feed {
  const s = src(events);
  const trimmed = trimSource(s, CONTROL, PREV_GEN, EP, NOW);
  return buildFeed(s, trimmed, state, CONTROL, "00000000", EP, NOW);
}

// 大きいデータ（400 件）。遠い回の説明を over で差し替えられる
type Kind = "half" | "ja" | "emoji" | "title";
function bigSource(kind: Kind, farOverrides: Record<number, string> = {}): Source {
  const events: SourceEvent[] = [];
  for (let n = 0; n < 400; n++) {
    const over: Partial<SourceEvent> =
      kind === "half" ? { d: "a".repeat(2000) }
      : kind === "ja" ? { d: "あ".repeat(2000) }
      : kind === "emoji" ? { d: "😀".repeat(2000) }
      : { t: "題".repeat(300), d: "説明" };
    if (farOverrides[n] !== undefined) over.d = farOverrides[n];
    events.push(ev(n, over));
  }
  return src(events);
}

const trimCache = new Map<Kind, { source: Source; trimmed: Trimmed }>();
function bigTrim(kind: Kind): { source: Source; trimmed: Trimmed } {
  let hit = trimCache.get(kind);
  if (!hit) {
    const source = bigSource(kind);
    hit = { source, trimmed: trimSource(source, CONTROL, PREV_GEN, EP, NOW) };
    trimCache.set(kind, hit);
  }
  return hit;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("buildFeed の形", () => {
  it("基本の形: 設計書 7 節の例と同じ鍵・同じ順", () => {
    const feed = simple([ev(0)]);
    expect(Object.keys(feed)).toEqual(FEED_KEYS);
    expect(feed.v).toBe(1);
    expect(feed.img_ttl).toBe(21600);
    expect(feed.feed_ttl).toBe(172800);
    expect(feed.disabled).toBe(false);
    expect(feed.min_board).toBe(1);
    expect(feed.stop_below).toBe(0);
    expect(feed.notice).toBe("");
    expect(feed.gen).toBe(PREV_GEN + 1);
    expect(feed.ts).toBe(NOW);
    expect(feed.av).toBe("00000000");
    expect(Object.keys(feed.categories[0])).toEqual(["id", "ja", "en"]);
    expect(feed.events).toHaveLength(1);
    expect(Object.keys(feed.events[0])).toEqual(EVENT_KEYS);
    expect(feed.events[0].grp).toBeNull();
    expect(feed.events[0].wld).toBeNull();
    // 直列にした物も同じ鍵の順
    const parsed = decode(serializeFeed(feed)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(FEED_KEYS);
    expect(Object.keys((parsed.events as Record<string, unknown>[])[0])).toEqual(EVENT_KEYS);
  });

  it("画像あり: 席 3・控えの iv → img・iv・iw・ih（iv は sha の頭ではない）", () => {
    const e = ev(0);
    const sha = sha256Hex("finished-poster");
    expect(sha.slice(0, 8)).not.toBe("a81f22c7");
    const state = stateWithGen(PREV_GEN + 1);
    state.slots[3] = held(e.id, { iv: "a81f22c7", sha, w: 543, h: 768 });
    const out = simple([e], state).events[0];
    expect(out.img).toBe(3);
    expect(out.iv).toBe("a81f22c7");
    expect(out.iw).toBe(543);
    expect(out.ih).toBe(768);
  });

  it("席はあるが絵が無い（sha: null）→ 4 つとも null", () => {
    const e = ev(0);
    const state = stateWithGen(PREV_GEN + 1);
    state.slots[5] = held(e.id, { iv: null, sha: null, w: null, h: null, fails: 2 });
    const out = simple([e], state).events[0];
    expect([out.img, out.iv, out.iw, out.ih]).toEqual([null, null, null, null]);
  });

  it("席が無い → 4 つとも null", () => {
    const state = stateWithGen(PREV_GEN + 1);
    state.slots[0] = held(uuid(999));
    const out = simple([ev(0)], state).events[0];
    expect([out.img, out.iv, out.iw, out.ih]).toEqual([null, null, null, null]);
  });

  it("元の住所が出ない: 鍵の名前に img_src が無い・回の鍵は 16 個だけ", () => {
    const text = new TextDecoder().decode(serializeFeed(simple([ev(0), ev(1)])));
    expect(text).not.toContain("img_src");
    expect(text).not.toContain("example.invalid");
    const parsed = JSON.parse(text) as { events: Record<string, unknown>[] };
    for (const e of parsed.events) expect(Object.keys(e)).toEqual(EVENT_KEYS);
  });

  it("整えた文字をそのまま出す（もう一度整えない）", () => {
    const raw = {
      now: NOW, total: 1, categories: [{ id: 6, name: "DJ", slug: "dj" }],
      events: [{
        id: uuid(1), t: "a\tb", s: NOW + HOUR, e: null, c: [6], it: null, pf: ["pc"],
        acc: null, d: "x\r\ny", sid: null, img_src: null,
      }],
    };
    const parsed = parseSource(raw);
    expect(parsed.events[0].t).toBe("a b");
    expect(parsed.events[0].d).toBe("x\ny");
    const trimmed = trimSource(parsed, CONTROL, PREV_GEN, EP, NOW);
    const feed = buildFeed(parsed, trimmed, stateWithGen(1), CONTROL, "00000000", EP, NOW);
    expect(feed.events[0].t).toBe("a b");
    expect(feed.events[0].d).toBe("x\ny");
    const back = decode(serializeFeed(feed)) as Feed;
    expect(back.events[0].t).toBe("a b");
    expect(back.events[0].d).toBe("x\ny");
  });

  it("飾りの記法は変えない", () => {
    const deco = "<size=999>大</size>";
    const out = simple([ev(0, { t: deco, d: deco })]).events[0];
    expect(out.t).toBe(deco);
    expect(out.d).toBe(deco);
  });

  it("絵文字と全角: そのまま。直列にして読み戻した物が元と等しい", () => {
    const feed = simple([ev(0, { t: "🎧ＤＪナイト👨‍👩‍👧", d: "全角ＡＢＣ　😀👍🏽" })]);
    expect(feed.events[0].t).toBe("🎧ＤＪナイト👨‍👩‍👧");
    expect(feed.events[0].d).toBe("全角ＡＢＣ　😀👍🏽");
    expect(decode(serializeFeed(feed))).toEqual(feed);
  });

  it("英語のジャンル: id 6 → DJ・知らない id 99 → name", () => {
    const s = src([ev(0)], [{ id: 6, name: "DJ", slug: "dj" }, { id: 99, name: "謎の会", slug: "x" }]);
    const trimmed = trimSource(s, CONTROL, PREV_GEN, EP, NOW);
    const feed = buildFeed(s, trimmed, stateWithGen(1), CONTROL, "00000000", EP, NOW);
    expect(feed.categories).toEqual([
      { id: 6, ja: "DJ", en: "DJ" },
      { id: 99, ja: "謎の会", en: "謎の会" },
    ]);
  });

  it("generated_at: 1797251520 → 2026-12-14T12:32:00Z", () => {
    expect(simple([ev(0)]).generated_at).toBe("2026-12-14T12:32:00Z");
  });

  it("ep: 37 → ep: 37。直列にした文字で鍵が v・gen・ep・ts の順", () => {
    const feed = simple([ev(0)]);
    expect(feed.ep).toBe(37);
    const text = new TextDecoder().decode(serializeFeed(feed));
    expect(text.startsWith(`{"v":1,"gen":${PREV_GEN + 1},"ep":37,"ts":${NOW},`)).toBe(true);
  });

  it("control の値と disabled: false が入る", () => {
    const control: Control = { min_board: 3, stop_below: 2, notice: "お知らせ" };
    const s = src([ev(0)]);
    const trimmed = trimSource(s, control, PREV_GEN, EP, NOW);
    const feed = buildFeed(s, trimmed, stateWithGen(1), control, "1234abcd", EP, NOW);
    expect([feed.min_board, feed.stop_below, feed.notice, feed.disabled, feed.av]).toEqual([3, 2, "お知らせ", false, "1234abcd"]);
  });
});

describe("trimSource（配る回と説明の長さ）", () => {
  it("収まっている時は変えない", () => {
    const events = [ev(0, { d: "短い説明" }), ev(1)];
    const t = trimSource(src(events), CONTROL, PREV_GEN, EP, NOW);
    expect(t.shortened).toBe(0);
    expect(t.cut).toBe(0);
    expect(t.events).toEqual(events);
  });

  it("入力を書き換えない（深く凍らせても例外が出ない）", () => {
    const source = deepFreeze(bigSource("ja"));
    expect(() => trimSource(source, deepFreeze({ ...CONTROL }), PREV_GEN, EP, NOW)).not.toThrow();
  });

  it("半角の説明 2,000 字 × 400 件: 一番遠い回は 200 字以下で … で終わる・cut 0", () => {
    const { trimmed } = bigTrim("half");
    expect(trimmed.cut).toBe(0);
    expect(trimmed.events).toHaveLength(400);
    const far = trimmed.events[399].d;
    expect(chars(far)).toBeLessThanOrEqual(200);
    expect(far.endsWith("…")).toBe(true);
    expect(trimmed.shortened).toBeGreaterThan(0);
    // 近い回は切られていない（収まった所で止めている）
    expect(trimmed.events[0].d).toBe("a".repeat(2000));
  });

  it("日本語の説明 2,000 字 × 400 件: 遠い回は 60 字以下・cut 0・近い回ほど長いか同じ", () => {
    const { trimmed } = bigTrim("ja");
    expect(trimmed.cut).toBe(0);
    expect(trimmed.events).toHaveLength(400);
    expect(chars(trimmed.events[399].d)).toBeLessThanOrEqual(60);
    for (let i = 1; i < trimmed.events.length; i++) {
      expect(chars(trimmed.events[i - 1].d)).toBeGreaterThanOrEqual(chars(trimmed.events[i].d));
    }
  });

  it("絵文字の説明 2,000 字 × 400 件: どの d も壊れた文字を含まない", () => {
    const { trimmed } = bigTrim("emoji");
    expect(trimmed.cut).toBe(0);
    expect(trimmed.shortened).toBeGreaterThan(0);
    for (const e of trimmed.events) expect(LONE_SURROGATE.test(e.d)).toBe(false);
  });

  it("字に付く記号を離さない: 200 字の段（199 字目 a・200 字目 U+0301 → 199 字）", () => {
    const special = "b".repeat(198) + "a\u{301}" + "c".repeat(1800);
    expect(chars(special)).toBe(2000);
    const source = bigSource("half", { 399: special });
    const t = trimSource(source, CONTROL, PREV_GEN, EP, NOW);
    const d = t.events[399].d;
    expect(d).toBe("b".repeat(198) + "…");
    expect(d).not.toContain("a");
    expect(d).not.toContain("\u{301}");
    expect(chars(d)).toBe(199);
  });

  it("字に付く記号を離さない: 60 字の段（59 字目 a・60 字目 U+0301 → 59 字）", () => {
    const special = "い".repeat(58) + "a\u{301}" + "う".repeat(1940);
    expect(chars(special)).toBe(2000);
    const source = bigSource("ja", { 399: special });
    const t = trimSource(source, CONTROL, PREV_GEN, EP, NOW);
    const d = t.events[399].d;
    expect(d).toBe("い".repeat(58) + "…");
    expect(d).not.toContain("\u{301}");
    expect(chars(d)).toBe(59);
  });

  it("書記素の組を割らない（家族の絵文字・肌の色の絵文字）", () => {
    const family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    const thumb = "\u{1F44D}\u{1F3FD}";
    const overrides: Record<number, string> = {
      // 組が切れ目をまたぐ → 組ごと落とす
      399: "x".repeat(197) + family + "y".repeat(1798),
      398: "x".repeat(198) + thumb + "y".repeat(1800),
      // 組が切れ目の手前で終わる → 組ごと残す
      397: "x".repeat(194) + family + "y".repeat(1801),
    };
    const t = trimSource(bigSource("half", overrides), CONTROL, PREV_GEN, EP, NOW);
    expect(t.events[399].d).toBe("x".repeat(197) + "…");
    expect(t.events[398].d).toBe("x".repeat(198) + "…");
    expect(t.events[397].d).toBe("x".repeat(194) + family + "…");
    for (const n of [397, 398, 399]) {
      const d = t.events[n].d;
      expect(LONE_SURROGATE.test(d)).toBe(false);
      expect(d).not.toMatch(/\u{200D}…$/u);
      expect(chars(d)).toBeLessThanOrEqual(200);
    }
  });

  it("題名が日本語 300 字 × 400 件: cut が 1 以上・落ちたのは遠い回", () => {
    const { source, trimmed } = bigTrim("title");
    expect(trimmed.cut).toBeGreaterThanOrEqual(1);
    expect(trimmed.events.length + trimmed.cut).toBe(400);
    trimmed.events.forEach((e, i) => expect(e.id).toBe(source.events[i].id));
    // 落とした回は shortened に数えない（残った回の d は全部空）
    expect(trimmed.events.every((e) => e.d === "")).toBe(true);
    expect(trimmed.shortened).toBe(trimmed.events.length);
  });

  for (const kind of ["half", "ja", "emoji", "title"] as const) {
    it(`画像の分を先に引いてある（${kind}）: 近い 64 件に画像を入れても 300,000 バイト以下・増えた分は 118 バイト以下`, () => {
      const { source, trimmed } = bigTrim(kind);
      const gen = PREV_GEN + 1;
      const nullFeed = buildFeed(source, trimmed, stateWithGen(gen), CONTROL, "00000000", EP, NOW);
      const nullBytes = bytesOf(nullFeed);
      expect(nullBytes).toBeLessThanOrEqual(LIMIT);

      const state = stateWithGen(gen);
      const near = trimmed.events.slice(0, SLOT_COUNT);
      expect(near).toHaveLength(SLOT_COUNT);
      near.forEach((e, i) => {
        state.slots[i] = held(e.id, { w: 768, h: 768 });
      });
      const imgFeed = buildFeed(source, trimmed, state, CONTROL, "abcdef01", EP, NOW);
      expect(imgFeed.events.slice(0, SLOT_COUNT).map((e) => e.img)).toEqual([...Array(SLOT_COUNT).keys()]);
      let bytes = 0;
      expect(() => { bytes = bytesOf(imgFeed); }).not.toThrow();
      expect(bytes).toBeLessThanOrEqual(MAX_FEED_BYTES);
      expect(bytes - nullBytes).toBeLessThanOrEqual(118);
    });
  }

  it("測るのはバイト: 字数では収まるが、バイトでは超えるデータが縮められる", () => {
    const events: SourceEvent[] = [];
    for (let n = 0; n < 400; n++) events.push(ev(n, { d: "あ".repeat(400) }));
    const source = src(events);
    const feedChars = JSON.stringify(buildFeed(source, { events, shortened: 0, cut: 0 }, stateWithGen(PREV_GEN + 1), CONTROL, "00000000", EP, NOW)).length;
    expect(feedChars).toBeLessThan(LIMIT);
    const t = trimSource(source, CONTROL, PREV_GEN, EP, NOW);
    expect(t.shortened).toBeGreaterThan(0);
    expect(bytesOf(buildFeed(source, t, stateWithGen(PREV_GEN + 1), CONTROL, "00000000", EP, NOW))).toBeLessThanOrEqual(LIMIT);
  });

  it("仮の gen は prevGen + 1 で測る（桁が増える時も収まる）", () => {
    const prevGen = 99999;
    const source = bigSource("ja");
    const t = trimSource(source, CONTROL, prevGen, EP, NOW);
    const feed = buildFeed(source, t, stateWithGen(prevGen + 1), CONTROL, "00000000", EP, NOW);
    expect(bytesOf(feed)).toBeLessThanOrEqual(LIMIT);
  });
});

describe("serializeFeed", () => {
  it("300,000 バイトは通り、300,001 バイトは例外", () => {
    const base = simple([ev(0, { d: "" })]);
    const baseLen = bytesOf(base);
    const pad = (n: number): Feed => ({ ...base, events: [{ ...base.events[0], d: "a".repeat(n) }] });
    expect(serializeFeed(pad(MAX_FEED_BYTES - baseLen)).length).toBe(MAX_FEED_BYTES);
    expect(() => serializeFeed(pad(MAX_FEED_BYTES - baseLen + 1))).toThrow();
  });
});

describe("parseControl", () => {
  it("正しい形を通す", () => {
    expect(parseControl({ min_board: 1, stop_below: 0, notice: "" })).toEqual({ min_board: 1, stop_below: 0, notice: "" });
    expect(parseControl({ min_board: 2, stop_below: 2, notice: "あ".repeat(120) }).notice).toHaveLength(120);
  });

  it.each([
    ["min_board が小数", { min_board: 1.5, stop_below: 0, notice: "" }],
    ["stop_below > min_board", { min_board: 1, stop_below: 2, notice: "" }],
    ["notice が 121 字", { min_board: 1, stop_below: 0, notice: "あ".repeat(121) }],
    ["notice に改行", { min_board: 1, stop_below: 0, notice: "a\nb" }],
    ["notice に制御文字", { min_board: 1, stop_below: 0, notice: "a\u0007b" }],
    ["stop_below が負", { min_board: 1, stop_below: -1, notice: "" }],
    ["notice が文字でない", { min_board: 1, stop_below: 0, notice: null }],
    ["知らない鍵がある", { min_board: 1, stop_below: 0, notice: "", extra: 1 }],
    ["鍵が足りない", { min_board: 1, stop_below: 0 }],
    ["オブジェクトでない", [1, 0, ""]],
  ])("%s → 例外", (_name, raw) => {
    expect(() => parseControl(raw)).toThrow();
  });
});
