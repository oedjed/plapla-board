import { describe, expect, it } from "vitest";
import type { FeedEvent } from "./feed";
import { clockText, dateParts, dayOf, endText, wallModel } from "./wall-model";

const at = (s: string): number => Date.parse(`${s}+09:00`) / 1000;
const d = dayOf(at("2026-12-24T21:00:00"));

it("朝 5 時で日が替わる", () => {
  expect(dateParts(dayOf(at("2026-12-24T04:59:59")))).toEqual({ md: "12/23", weekday: "水", dow: 3 });
  expect(dateParts(dayOf(at("2026-12-24T05:00:00")))).toEqual({ md: "12/24", weekday: "木", dow: 4 });
  expect(dateParts(dayOf(at("2027-01-01T02:00:00"))).md).toBe("12/31");
});

it.each([["2026-12-24T21:00:00", "21:00"], ["2026-12-25T00:30:00", "24:30"], ["2026-12-25T04:59:00", "28:59"]])(
  "始まり %s", (s, t) => expect(clockText(at(s), d)).toBe(t),
);

it.each([
  ["2026-12-25T01:20:00", "25:20"], ["2026-12-25T05:59:00", "29:59"], ["2026-12-25T06:00:00", "翌06:00"],
  ["2026-12-25T13:00:00", "翌13:00"], ["2026-12-26T05:59:00", "翌29:59"], ["2026-12-26T06:00:00", "12/26"],
])("終わり %s", (s, t) => expect(endText(at(s), d)).toBe(t));

type Part = { t?: string; s: string; e?: string; c?: number[] };
function event(p: Part, i: number): FeedEvent {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    t: p.t ?? `回${i}`, s: at(p.s), e: p.e === undefined ? null : at(p.e), c: p.c ?? [6],
    it: null, pf: [], acc: null, d: "", sid: null, img: null, iv: null, iw: null, ih: null, grp: null, wld: null,
  };
}
const CATEGORIES = [{ id: 6, ja: "DJ", en: "DJ" }, { id: 8, ja: "ショーケース", en: "Showcase" }];
function model(now: string, parts: Part[], categories = CATEGORIES): ReturnType<typeof wallModel> {
  return wallModel({ ts: at(now), categories, events: parts.map(event) });
}
const titles = (day: { rows: { title: string }[] }): string[] => day.rows.map((r) => r.title);

describe("wallModel", () => {
  it("深夜 2 時は、前の日の回が全部残る", () => {
    const m = model("2026-12-25T02:00:00", [
      { t: "昼", s: "2026-12-24T13:00:00" }, { t: "夜", s: "2026-12-24T21:00:00", e: "2026-12-24T23:00:00" },
      { t: "深夜", s: "2026-12-25T00:30:00" }, { t: "次の日", s: "2026-12-25T21:00:00" },
    ]);
    expect(m.now).toBe(at("2026-12-25T02:00:00"));
    expect(dateParts(m.today.day).md).toBe("12/24");
    expect(titles(m.today)).toEqual(["昼", "夜", "深夜"]);
    expect(m.today.rows[1]).toEqual({
      start: at("2026-12-24T21:00:00"), end: at("2026-12-24T23:00:00"), title: "夜", genres: [{ id: 6, name: "DJ" }],
    });
    expect(m.later.map(titles)).toEqual([["次の日"]]);
  });

  it("5:00 ちょうどで、次の日に替わる", () => {
    const m = model("2026-12-25T05:00:00", [{ t: "深夜", s: "2026-12-25T00:30:00" }, { t: "次の日", s: "2026-12-25T21:00:00" }]);
    expect(dateParts(m.today.day).md).toBe("12/25");
    expect(titles(m.today)).toEqual(["次の日"]);
    expect(m.later).toEqual([]);
  });

  it("先の日は回のある日だけ・近い順", () => {
    const m = model("2026-12-24T12:00:00", [{ s: "2026-12-27T21:00:00" }, { s: "2026-12-25T21:00:00" }]);
    expect(m.today.rows).toEqual([]);
    expect(m.later.map((g) => dateParts(g.day).md)).toEqual(["12/25", "12/27"]);
  });

  it("同じ日の中は始まりの早い順・同じ時刻は feed の並びのまま", () => {
    const m = model("2026-12-24T12:00:00", [
      { t: "い", s: "2026-12-24T22:00:00" }, { t: "ろ", s: "2026-12-24T21:00:00" }, { t: "は", s: "2026-12-24T22:00:00" },
    ]);
    expect(titles(m.today)).toEqual(["ろ", "い", "は"]);
  });

  it("前の日の回は出さない", () => {
    const m = model("2026-12-24T12:00:00", [{ s: "2026-12-23T21:00:00", e: "2026-12-24T13:00:00" }]);
    expect(m.today.rows).toEqual([]);
    expect(m.later).toEqual([]);
  });

  it("一覧に無いジャンルの番号は出さない", () => {
    const m = model("2026-12-24T12:00:00", [{ s: "2026-12-24T21:00:00", c: [99, 6] }, { s: "2026-12-24T22:00:00", c: [99] }]);
    expect(m.today.rows.map((r) => r.genres)).toEqual([[{ id: 6, name: "DJ" }], []]);
  });

  it("色の決まっていないジャンルは「その他」の色・名前が残らないジャンルは出さない", () => {
    const m = model("2026-12-24T12:00:00", [{ s: "2026-12-24T21:00:00", c: [11, 12] }], [
      { id: 11, ja: "ポール🎉", en: "Pole" }, { id: 12, ja: "🎉", en: "Party" },
    ]);
    expect(m.today.rows[0].genres).toEqual([{ id: 9, name: "ポール" }]);
  });

  it("題名は整え、1 字も残らない時はジャンルの名前か「イベント」", () => {
    const m = model("2026-12-24T12:00:00", [
      { t: "夜会～🎉", s: "2026-12-24T20:00:00" }, { t: "🎉", s: "2026-12-24T21:00:00" }, { t: "🎉", s: "2026-12-24T22:00:00", c: [] },
    ]);
    expect(titles(m.today)).toEqual(["夜会〜", "DJ", "イベント"]);
  });
});
