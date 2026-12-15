import { describe, expect, it, vi } from "vitest";
import { assertPublishableKey, cleanText, fetchSource, parseSource } from "./source";

// 試験用のにせの値だけを使う（本物の鍵・住所・掲載NG の手がかりは書かない）
const FAKE_KEY = "sb_publishable_abc";
const ORIGIN = "https://example.supabase.co";

function uuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `11111111-1111-4111-8111-${hex}`;
}

function ev(n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: uuid(n), t: "題名", s: 1797249600 + n, e: 1797260400 + n,
    c: [6], it: "Group+", pf: ["pc"], acc: "@account",
    d: "説明", sid: null, img_src: null,
    ...over,
  };
}

function raw(events: unknown[], total: number = events.length): Record<string, unknown> {
  return {
    now: 1797251520,
    total,
    categories: [{ id: 6, name: "DJ", slug: "dj" }],
    events,
  };
}

function tenWith(bad: Record<string, unknown>[]): Record<string, unknown> {
  const events = [];
  for (let i = 0; i < 10; i++) events.push(i < bad.length ? ev(i, bad[i]) : ev(i));
  return raw(events);
}

describe("parseSource", () => {
  it("正しい形を通す", () => {
    const input = {
      now: 1797251520,
      total: 1,
      categories: [{ id: 6, name: "DJ", slug: "dj" }],
      events: [{
        id: "11111111-1111-4111-8111-111111111111", t: "題名", s: 1797249600, e: 1797260400,
        c: [6], it: "Group+", pf: ["pc"], acc: "@account",
        d: "説明", sid: null, img_src: null,
      }],
    };
    expect(parseSource(input)).toEqual({ ...input, dropped: 0 });
  });

  it("余計な鍵は捨てる", () => {
    const out = parseSource(raw([ev(1, { submitter_id: "someone" })]));
    expect(out.events).toHaveLength(1);
    expect(out.events[0]).not.toHaveProperty("submitter_id");
  });

  describe("全体の形が違う", () => {
    const cases: [string, unknown][] = [
      ["events が配列でない", { ...raw([]), events: {} }],
      ["now が整数でない", { ...raw([]), now: 1.5 }],
      ["now が文字", { ...raw([]), now: "1797251520" }],
      ["total が整数でない", { ...raw([]), total: 0.5 }],
      ["total が無い", { now: 1797251520, categories: [], events: [] }],
      ["categories が配列でない", { ...raw([]), categories: null }],
      ["全体が配列", []],
      ["全体が null", null],
    ];
    it.each(cases)("%s → 例外", (_name, input) => {
      expect(() => parseSource(input)).toThrow();
    });
  });

  it("正しい 0 件", () => {
    const out = parseSource(raw([], 0));
    expect(out.events).toEqual([]);
    expect(out.total).toBe(0);
    expect(out.dropped).toBe(0);
  });

  it("食い違った 0 件", () => {
    expect(() => parseSource(raw([], 103))).toThrow();
  });

  it("数が足りない", () => {
    expect(() => parseSource(raw([ev(1), ev(2), ev(3)], 5))).toThrow();
  });

  it("400 件ちょうど（total 400・950）", () => {
    const events = Array.from({ length: 400 }, (_, i) => ev(i));
    expect(parseSource(raw(events, 400)).events).toHaveLength(400);
    expect(parseSource(raw(events, 950)).events).toHaveLength(400);
  });

  it("401 件（total 401・400）", () => {
    const events = Array.from({ length: 401 }, (_, i) => ev(i));
    expect(() => parseSource(raw(events, 401))).toThrow();
    expect(() => parseSource(raw(events, 400))).toThrow();
  });

  it("回の id が UUID でない → その 1 件だけ落ちる", () => {
    const out = parseSource(tenWith([{ id: "x" }]));
    expect(out.events).toHaveLength(9);
    expect(out.dropped).toBe(1);
    expect(out.events.some((e) => e.id === "x")).toBe(false);
  });

  describe("おかしい回は 1 件だけ落ちる（整えた後の値で確かめる）", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["s が整数でない", { s: 1.5 }],
      ["s が文字", { s: "1797249600" }],
      ["s が負", { s: -1 }],
      ["e が s より前", { s: 1797249600, e: 1797249599 }],
      ["t が空", { t: "" }],
      ["t が空白と改行だけ", { t: " \n\r\n　" }],
      ["t が \\u007f だけ", { t: "\u007f" }],
      ["t が \\u0000\\t だけ", { t: "\u0000\t" }],
      ["t が 301 字", { t: "あ".repeat(301) }],
      ["d が 2,001 字", { d: "あ".repeat(2001) }],
      ["c に 0", { c: [6, 0] }],
      ["c に -1", { c: [-1] }],
      ["c に 1.5", { c: [1.5] }],
      ["c に \"6\"", { c: ["6"] }],
    ];
    it.each(cases)("%s", (_name, bad) => {
      const out = parseSource(tenWith([bad]));
      expect(out.events).toHaveLength(9);
      expect(out.dropped).toBe(1);
      expect(out.events.some((e) => e.id === uuid(0))).toBe(false);
    });
  });

  it("t が 300 字ちょうど・d が 2,000 字ちょうどは残る", () => {
    const out = parseSource(raw([ev(1, { t: "あ".repeat(300), d: "あ".repeat(2000) })]));
    expect(out.events).toHaveLength(1);
    expect(out.dropped).toBe(0);
  });

  it("id が重なる → 後の 1 件が落ちる", () => {
    const events = Array.from({ length: 10 }, (_, i) => ev(i));
    events[9] = ev(0, { t: "後の回" });
    const out = parseSource(raw(events));
    expect(out.events).toHaveLength(9);
    expect(out.dropped).toBe(1);
    const kept = out.events.filter((e) => e.id === uuid(0));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.t).toBe("題名");
  });

  it("落ちた回がちょうど 2 割は通る", () => {
    const out = parseSource(tenWith([{ id: "x" }, { s: -1 }]));
    expect(out.events).toHaveLength(8);
    expect(out.dropped).toBe(2);
  });

  it("落ちた回が 2 割を超える → 例外", () => {
    expect(() => parseSource(tenWith([{ id: "x" }, { s: -1 }, { t: "" }]))).toThrow();
  });

  it("pf に決まりの外の値 → その値だけ外す", () => {
    const out = parseSource(raw([ev(1, { pf: ["pc", "windows"] }), ev(2, { pf: ["pc", "quest_android", "ios"] })]));
    expect(out.events[0]!.pf).toEqual(["pc"]);
    expect(out.events[1]!.pf).toEqual(["pc", "quest_android", "ios"]);
    expect(out.dropped).toBe(0);
  });

  it("acc の形が違う → null", () => {
    const out = parseSource(raw([
      ev(1, { acc: "https://x.com/a" }),
      ev(2, { acc: "@" + "a".repeat(16) }),
      ev(3, { acc: "@a_1" }),
      ev(4, { acc: null }),
    ]));
    expect(out.events.map((e) => e.acc)).toEqual([null, null, "@a_1", null]);
    expect(out.dropped).toBe(0);
  });

  it("it が 51 字以上・空・空白だけ → null", () => {
    const out = parseSource(raw([
      ev(1, { it: "a".repeat(51) }),
      ev(2, { it: "" }),
      ev(3, { it: " \t" }),
      ev(4, { it: "a".repeat(50) }),
      ev(5, { it: null }),
    ]));
    expect(out.events.map((e) => e.it)).toEqual([null, null, null, "a".repeat(50), null]);
    expect(out.dropped).toBe(0);
  });

  it("img_src が文字でない → null", () => {
    const out = parseSource(raw([ev(1, { img_src: 1 }), ev(2, { img_src: "https://example.com/a.jpg" })]));
    expect(out.events[0]!.img_src).toBeNull();
    expect(out.events[1]!.img_src).toBe("https://example.com/a.jpg");
    expect(out.dropped).toBe(0);
  });

  it("整えた値を返す", () => {
    const out = parseSource(raw([ev(1, { t: "a\u0007b", d: "x\r\ny" })]));
    expect(out.events[0]!.t).toBe("a b");
    expect(out.events[0]!.d).toBe("x\ny");
  });
});

describe("cleanText", () => {
  it("制御文字", () => {
    expect(cleanText("a\u0000b\r\nc\td")).toBe("a b\nc d");
  });

  it("\\r だけも \\n にする", () => {
    expect(cleanText("a\rb")).toBe("a\nb");
  });

  it("両側の字をつなげない", () => {
    expect(cleanText("ab\tcd")).toBe("ab cd");
    expect(cleanText("ab\u007fcd")).toBe("ab cd");
  });

  it("ほかは変えない", () => {
    for (const s of ["<size=999>大</size>", "🎉👯‍♀️", "ＡＢＣ　全角", "  前後の空白  "]) {
      expect(cleanText(s)).toBe(s);
    }
  });
});

describe("assertPublishableKey", () => {
  it("公開の鍵は通る", () => {
    expect(() => assertPublishableKey("sb_publishable_abc")).not.toThrow();
  });

  // eyJ の形はにせの短い物（本物の鍵ではない）
  const bad = ["sb_secret_abc", "eyJhbGciOiJIUzI1NiJ9.e30.x", "", "sb_publishable_"];
  it.each(bad)("%j は例外・文に鍵が入らない", (key) => {
    let message = "";
    try {
      assertPublishableKey(key);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe("");
    if (key !== "") expect(message).not.toContain(key);
  });
});

describe("fetchSource", () => {
  function okResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  it("呼び方", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => okResponse(raw([ev(1)])));
    const out = await fetchSource(ORIGIN, FAKE_KEY, fetchImpl as unknown as typeof fetch);
    expect(out.events).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(`${ORIGIN}/rest/v1/rpc/world_board_feed`);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe("{}");
    expect(init?.redirect).toBe("error");
    const headers = new Headers(init?.headers);
    expect(headers.get("apikey")).toBe(FAKE_KEY);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("authorization")).toBe(false);
  });

  it("200 以外 → 例外（本文と鍵は文に入れない）", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret-body-text", { status: 500 }));
    const err = await fetchSource(ORIGIN, FAKE_KEY, fetchImpl as unknown as typeof fetch).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("secret-body-text");
    expect((err as Error).message).not.toContain(FAKE_KEY);
  });

  it("JSON でない → 例外（本文と鍵は文に入れない）", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>oops</html>", { status: 200 }));
    const err = await fetchSource(ORIGIN, FAKE_KEY, fetchImpl as unknown as typeof fetch).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("<html>");
    expect((err as Error).message).not.toContain(FAKE_KEY);
  });

  it("運営用の鍵 → fetchImpl を呼ばずに例外", async () => {
    const fetchImpl = vi.fn(async () => okResponse(raw([])));
    await expect(fetchSource(ORIGIN, "sb_secret_abc", fetchImpl as unknown as typeof fetch)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
