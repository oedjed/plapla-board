import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { SLOT_COUNT, WALL_H, WALL_W } from "./config";
import { replaceSum, stoppedTemplates } from "./make-stopped";
import { atlasVersion } from "./state";

const FEED_KEYS = [
  "v", "gen", "ep", "ts", "generated_at", "img_ttl", "feed_ttl", "min_board", "stop_below",
  "disabled", "notice", "av", "categories", "events",
];
const STATUS_KEYS = [
  "v", "ts", "gen", "disabled", "events", "total", "truncated", "shortened", "cut", "dropped",
  "candidates", "with_image", "image_failed", "image_skipped", "released_oldest",
];

function fill(t: string): string {
  return t.replaceAll("__TS__", "1797251520").replaceAll("__ISO__", "2026-12-14T12:32:00Z").replaceAll("__EP__", "37");
}

describe("stoppedTemplates", () => {
  it("止めた時のひな形", () => {
    const av = atlasVersion(Array<string | null>(SLOT_COUNT).fill(null));
    const t = stoppedTemplates(av);
    const feedText = fill(t.feed);
    const statusText = fill(t.status);
    expect(feedText).not.toMatch(/__[A-Z]/);
    expect(statusText).not.toMatch(/__[A-Z]/);
    const feed = JSON.parse(feedText);
    expect(Object.keys(feed).sort()).toEqual([...FEED_KEYS].sort());
    expect(feed).toMatchObject({ v: 1, ep: 37, ts: 1797251520, generated_at: "2026-12-14T12:32:00Z", disabled: true, events: [], gen: 0, av });
    const status = JSON.parse(statusText);
    expect(Object.keys(status).sort()).toEqual([...STATUS_KEYS].sort());
    expect(status).toMatchObject({ v: 1, ts: 1797251520, disabled: true, truncated: false });
    for (const k of STATUS_KEYS.filter((k) => !["v", "ts", "disabled", "truncated"].includes(k))) expect(status[k]).toBe(0);
    expect(feedText).toContain("\"ep\":37,");
    expect(feedText).toContain("\"disabled\":true");
    expect(feedText).toContain("\"events\":[]");
  });

  it("av が 16 進 8 字でなければ例外", () => {
    expect(() => stoppedTemplates("xyz")).toThrow();
  });
});

describe("replaceSum", () => {
  const sums = `${"a".repeat(64)}  blank.jpg\n${"b".repeat(64)}  atlas.jpg\n${"c".repeat(64)}  poster-ja.png\n`;

  it("その名前の行だけを替える", () => {
    expect(replaceSum(sums, "poster-ja.png", "d".repeat(64)))
      .toBe(`${"a".repeat(64)}  blank.jpg\n${"b".repeat(64)}  atlas.jpg\n${"d".repeat(64)}  poster-ja.png\n`);
  });

  it("その名前の行が 1 つでなければ例外", () => {
    expect(() => replaceSum(sums, "poster-en.png", "d".repeat(64))).toThrow(/^make-stopped: /);
    expect(() => replaceSum(sums + sums, "poster-ja.png", "d".repeat(64))).toThrow(/^make-stopped: /);
  });
});

describe("stopped/ の実物", () => {
  const read = (name: string): Promise<Buffer> => readFile(fileURLToPath(new URL(`../../stopped/${name}`, import.meta.url)));

  it("3 つの絵が SHA256SUMS と合う", async () => {
    const lines: string[] = [];
    for (const name of ["blank.jpg", "atlas.jpg", "poster-ja.png"]) {
      lines.push(`${createHash("sha256").update(await read(name)).digest("hex")}  ${name}\n`);
    }
    expect((await read("SHA256SUMS")).toString()).toBe(lines.join(""));
  });

  it("壁のポスターは、決まった大きさで、1 色だけの絵ではない", async () => {
    const png = await read("poster-ja.png");
    const meta = await sharp(png).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", WALL_W, WALL_H]);
    const { channels } = await sharp(png).stats();
    expect(Math.max(...channels.map((c) => c.stdev))).toBeGreaterThan(5);
  });
});
