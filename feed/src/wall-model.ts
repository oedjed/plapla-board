// 壁のポスターの中身: 日の区切り・時刻の書き方・今日と先の日のまとめ（全部 日本時間。「今」は feed の ts で、機械の時計は読まない）
import type { Feed } from "./feed";
import { cleanTitle } from "./wall-text";

export type WallGenre = { id: number; name: string };   // id は色の番号（1〜10）
export type WallRow = { start: number; end: number | null; title: string; genres: WallGenre[] };
export type WallDay = { day: number; rows: WallRow[] };
export type WallModel = { now: number; today: WallDay; later: WallDay[] };   // later は回のある日だけ・近い順

const DAY_SEC = 86400;
const JST_SEC = 9 * 3600;
const NIGHT_CUTOFF_SEC = 5 * 3600;   // 日は朝 5 時に替わる（本家の日本語のトップと同じ）。0:30 の回は前の日の 24:30
const WEEKDAYS = "日月火水木金土";
const GENRE_COLORS = 10;
const OTHER_GENRE = 9;               // 色の決まっていないジャンルは「その他」の色

// 日の番号（日本時間の 1970-01-01 を 0 とした日数）
export function dayOf(sec: number): number {
  return Math.floor((sec + JST_SEC - NIGHT_CUTOFF_SEC) / DAY_SEC);
}

export function dateParts(day: number): { md: string; weekday: string; dow: number } {
  const t = new Date(day * DAY_SEC * 1000);
  const dow = t.getUTCDay();
  return { md: `${t.getUTCMonth() + 1}/${t.getUTCDate()}`, weekday: WEEKDAYS[dow], dow };
}

// その日の 0 時からの時間（秒）
function sinceMidnight(sec: number, day: number): number {
  return sec - (day * DAY_SEC - JST_SEC);
}

export function clockText(sec: number, day: number): string {
  const minutes = Math.floor(sinceMidnight(sec, day) / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// 終わりの時刻: 朝 6 時より前は 29:30・翌日の朝 6 時からは「翌13:00」・翌々日の朝 6 時からは日付だけ
export function endText(sec: number, day: number): string {
  const hours = Math.floor(sinceMidnight(sec, day) / 3600);
  if (hours < 30) return clockText(sec, day);
  if (hours < 54) return "翌" + clockText(sec, day + 1);
  return dateParts(dayOf(sec)).md;
}

export function wallModel(feed: Pick<Feed, "ts" | "categories" | "events">): WallModel {
  // 整えて 1 字も残らない名前は、無い物として扱う
  const names = new Map(feed.categories.map((c) => [c.id, cleanTitle(c.ja)] as const).filter(([, name]) => name !== ""));
  const genresOf = (ids: number[]): WallGenre[] => ids.flatMap((id) => {
    const name = names.get(id);
    return name === undefined ? [] : [{ id: id >= 1 && id <= GENRE_COLORS ? id : OTHER_GENRE, name }];
  });
  const days = new Map<number, WallRow[]>();
  for (const e of [...feed.events].sort((a, b) => a.s - b.s)) {
    const genres = genresOf(e.c);
    const row: WallRow = { start: e.s, end: e.e, title: cleanTitle(e.t) || genres[0]?.name || "イベント", genres };
    const day = dayOf(e.s);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  const today = dayOf(feed.ts);
  return {
    now: feed.ts,
    today: { day: today, rows: days.get(today) ?? [] },
    later: [...days].filter(([day]) => day > today).map(([day, rows]) => ({ day, rows })),
  };
}
