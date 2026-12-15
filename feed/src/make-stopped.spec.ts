import { describe, expect, it } from "vitest";
import { SLOT_COUNT } from "./config";
import { stoppedTemplates } from "./make-stopped";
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
