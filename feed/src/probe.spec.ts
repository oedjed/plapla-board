import { describe, expect, it, vi } from "vitest";
import { THUMB_PREFIX } from "./config";
import type { ImageFetch } from "./image-url";
import { formatProbeLine, listSourcesFrom, probeExitCode, runProbe } from "./probe";

// にせの名前だけを使う
const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const U2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STORAGE = `${THUMB_PREFIX}${U1}/${U2}.jpg`;
const X = "https://pbs.twimg.com/media/AAAAAAAA.jpg";
const FAKE_KEY = "sb_publishable_abc";

function okFetch(): ReturnType<typeof vi.fn> {
  return vi.fn(async (_src: string): Promise<ImageFetch> => ({
    bytes: new Uint8Array(1234), status: 200, kind: "jpeg", reason: "ok",
  }));
}

describe("runProbe", () => {
  it("両方ある時は 2 行。行を文字にした物に、渡した住所の文字が入っていない", async () => {
    const fetchDetailed = okFetch();
    const lines = await runProbe({
      listSources: async () => [
        { thumbnail_url: STORAGE, x_image_url: null },
        { thumbnail_url: null, x_image_url: X },
      ],
      fetchDetailed: fetchDetailed as never,
    });
    expect(lines).toEqual([
      { target: "storage", status: 200, bytes: 1234, kind: "jpeg", reason: "ok" },
      { target: "x", status: 200, bytes: 1234, kind: "jpeg", reason: "ok" },
    ]);
    expect(fetchDetailed.mock.calls.map((c) => c[0])).toEqual([STORAGE, X]);
    const text = JSON.stringify(lines) + "\n" + lines.map(formatProbeLine).join("\n");
    for (const s of [STORAGE, X, U1, U2, "AAAAAAAA", "pbs.twimg.com", "supabase"]) {
      expect(text).not.toContain(s);
    }
    expect(lines.map(formatProbeLine)).toEqual(["storage 200 1234 jpeg ok", "x 200 1234 jpeg ok"]);
    expect(probeExitCode(lines)).toBe(0);
  });

  it("X の住所が 1 つも無い時は、x の行が none（失敗にしない）", async () => {
    const fetchDetailed = okFetch();
    const lines = await runProbe({
      listSources: async () => [{ thumbnail_url: STORAGE, x_image_url: null }],
      fetchDetailed: fetchDetailed as never,
    });
    expect(lines[1]).toEqual({ target: "x", status: null, bytes: 0, kind: null, reason: "none" });
    expect(fetchDetailed).toHaveBeenCalledTimes(1);
    expect(formatProbeLine(lines[1])).toBe("x - 0 - none");
    expect(probeExitCode(lines)).toBe(0);
  });

  it("関所が通さない住所は選ばない（street/… だけの一覧なら storage の行が none）", async () => {
    const fetchDetailed = okFetch();
    const lines = await runProbe({
      listSources: async () => [
        { thumbnail_url: `${THUMB_PREFIX}street/a/b.jpg`, x_image_url: "https://pbs.twimg.com/media/AAAAAAAA.gif" },
        { thumbnail_url: `${THUMB_PREFIX}street/c/d.jpg`, x_image_url: null },
      ],
      fetchDetailed: fetchDetailed as never,
    });
    expect(lines[0]).toEqual({ target: "storage", status: null, bytes: 0, kind: null, reason: "none" });
    expect(lines[1].reason).toBe("none");
    expect(fetchDetailed).not.toHaveBeenCalled();
  });

  it("写しの欄に X の住所があっても、写しの側には選ばない", async () => {
    const fetchDetailed = okFetch();
    const lines = await runProbe({
      listSources: async () => [{ thumbnail_url: X, x_image_url: null }],
      fetchDetailed: fetchDetailed as never,
    });
    expect(lines[0].reason).toBe("none");
    expect(lines[1].reason).toBe("none");
  });

  it("どちらかの側が ok でも none でもない時だけ、終了の番号が 1", async () => {
    const fetchDetailed = vi.fn(async (src: string): Promise<ImageFetch> => (src === X
      ? { bytes: null, status: 403, kind: null, reason: "http" }
      : { bytes: new Uint8Array(10), status: 200, kind: "png", reason: "ok" }));
    const lines = await runProbe({
      listSources: async () => [{ thumbnail_url: STORAGE, x_image_url: X }],
      fetchDetailed: fetchDetailed as never,
    });
    expect(lines.map(formatProbeLine)).toEqual(["storage 200 10 png ok", "x 403 0 - http"]);
    expect(probeExitCode(lines)).toBe(1);
  });
});

describe("listSourcesFrom", () => {
  it("公開の鍵で 2 回読んで合わせる。転送は追わない", async () => {
    const f = vi.fn(async (url: string, _init?: RequestInit) => new Response(JSON.stringify(
      url.includes("thumbnail_url=not.is.null")
        ? [{ thumbnail_url: STORAGE, x_image_url: null }]
        : [{ thumbnail_url: null, x_image_url: X }],
    ), { status: 200 }));
    const rows = await listSourcesFrom("https://example.supabase.co", FAKE_KEY, f as unknown as typeof fetch);
    expect(rows).toEqual([
      { thumbnail_url: STORAGE, x_image_url: null },
      { thumbnail_url: null, x_image_url: X },
    ]);
    expect(f).toHaveBeenCalledTimes(2);
    const [u1, init1] = f.mock.calls[0];
    const [u2] = f.mock.calls[1];
    expect(u1).toBe("https://example.supabase.co/rest/v1/events?select=thumbnail_url,x_image_url&status=eq.published&deleted_at=is.null&thumbnail_url=not.is.null&order=start_time.desc&limit=20");
    expect(u2).toBe("https://example.supabase.co/rest/v1/events?select=thumbnail_url,x_image_url&status=eq.published&deleted_at=is.null&x_image_url=not.is.null&order=start_time.desc&limit=20");
    expect(init1?.redirect).toBe("error");
    expect((init1?.headers as Record<string, string>).apikey).toBe(FAKE_KEY);
  });

  it("公開の鍵でない・200 以外・形が違う時は例外（文に鍵と住所を入れない）", async () => {
    const f = vi.fn(async () => new Response("[]", { status: 200 }));
    await expect(listSourcesFrom("https://example.supabase.co", "service_role_x", f as unknown as typeof fetch)).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();

    const g = vi.fn(async () => new Response("nope", { status: 401 }));
    const e1 = await listSourcesFrom("https://example.supabase.co", FAKE_KEY, g as unknown as typeof fetch).catch((e: Error) => e);
    expect(e1).toBeInstanceOf(Error);
    expect((e1 as Error).message).not.toContain(FAKE_KEY);
    expect((e1 as Error).message).not.toContain("example.supabase.co");

    const h = vi.fn(async () => new Response(JSON.stringify([{ thumbnail_url: 1, x_image_url: null }]), { status: 200 }));
    await expect(listSourcesFrom("https://example.supabase.co", FAKE_KEY, h as unknown as typeof fetch)).rejects.toThrow();
  });
});
