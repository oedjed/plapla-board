import { MAX_DROP_RATIO, MAX_EVENTS } from "./config";

export type SourceEvent = {
  id: string; t: string; s: number; e: number | null; c: number[];
  it: string | null; pf: string[]; acc: string | null; d: string;
  sid: string | null; img_src: string | null;
};
export type SourceCategory = { id: number; name: string; slug: string };
// now は DB の時刻。ふだんの生成の時刻（ts）と控えの時刻は、この値を使う
export type Source = { now: number; total: number; categories: SourceCategory[]; events: SourceEvent[]; dropped: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACC_RE = /^@[A-Za-z0-9_]{1,15}$/;
const PLATFORMS = new Set(["pc", "quest_android", "ios"]);
const MAX_TITLE_CHARS = 300;
const MAX_DESC_CHARS = 2000;
const MAX_IT_CHARS = 50;
const PUBLISHABLE_PREFIX = "sb_publishable_";

// 掲示板用に文字を整える。\r\n と \r を \n に、\n 以外の制御文字（U+0000〜U+001F・U+007F）を
// 消さずに半角の空白 1 つに替える（消すと、両側の字がつながって掲載NG の手がかりになりうる）。ほかは変えない
export function cleanText(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ");
}

// 字数は DB の char_length・left() と同じく、コードポイントで数える
function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function isBlank(s: string): boolean {
  return /^\s*$/u.test(s);
}

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

function isPosInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function assertPublishableKey(key: string): void {
  if (typeof key !== "string" || !key.startsWith(PUBLISHABLE_PREFIX) || key.length <= PUBLISHABLE_PREFIX.length) {
    // 文に鍵を入れない
    throw new Error("source: the key is not a Supabase publishable key");
  }
}

function parseCategory(v: unknown): SourceCategory {
  if (!isRecord(v) || !isPosInt(v.id) || typeof v.name !== "string" || typeof v.slug !== "string") {
    throw new Error("source: invalid category");
  }
  return { id: v.id, name: v.name, slug: v.slug };
}

// 回 1 つを確かめる。おかしければ null（落とす）。直せる項目は null や [] にして残す
function parseEvent(v: unknown): SourceEvent | null {
  if (!isRecord(v)) return null;
  const { id, s, e, c } = v;
  if (typeof id !== "string" || !UUID_RE.test(id)) return null;
  if (!isInt(s) || s < 0) return null;
  if (e !== null && (!isInt(e) || e < s)) return null;
  if (!Array.isArray(c) || !c.every(isPosInt)) return null;
  if (typeof v.t !== "string") return null;
  const t = cleanText(v.t);
  if (isBlank(t) || charCount(t) > MAX_TITLE_CHARS) return null;
  if (typeof v.d !== "string") return null;
  const d = cleanText(v.d);
  if (charCount(d) > MAX_DESC_CHARS) return null;

  let it: string | null = null;
  if (typeof v.it === "string") {
    const cleaned = cleanText(v.it);
    if (!isBlank(cleaned) && charCount(cleaned) <= MAX_IT_CHARS) it = cleaned;
  }
  const pf = Array.isArray(v.pf)
    ? v.pf.filter((p): p is string => typeof p === "string" && PLATFORMS.has(p))
    : [];
  const acc = typeof v.acc === "string" && ACC_RE.test(v.acc) ? v.acc : null;
  const sid = typeof v.sid === "string" && UUID_RE.test(v.sid) ? v.sid : null;
  const img_src = typeof v.img_src === "string" ? v.img_src : null;

  return { id, t, s, e: e as number | null, c: [...c] as number[], it, pf, acc, d, sid, img_src };
}

export function parseSource(raw: unknown): Source {
  // ① 全体の形
  if (!isRecord(raw)) throw new Error("source: not an object");
  const { now, total, categories, events } = raw;
  if (!isInt(now) || now < 0) throw new Error("source: invalid now");
  if (!isInt(total) || total < 0) throw new Error("source: invalid total");
  if (!Array.isArray(categories)) throw new Error("source: categories is not an array");
  if (!Array.isArray(events)) throw new Error("source: events is not an array");

  // ② 件数
  const expected = Math.min(total, MAX_EVENTS);
  if (events.length !== expected) {
    throw new Error(`source: events count ${events.length} does not match min(total ${total}, ${MAX_EVENTS})`);
  }

  const cats = categories.map(parseCategory);

  // ③ 回を 1 つずつ
  const out: SourceEvent[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of events) {
    const parsed = parseEvent(item);
    if (parsed === null || seen.has(parsed.id)) {
      dropped++;
      continue;
    }
    seen.add(parsed.id);
    out.push(parsed);
  }

  // ④ 落とした数（ちょうど 2 割は通す）
  if (events.length > 0 && dropped / events.length > MAX_DROP_RATIO) {
    throw new Error(`source: too many invalid events (${dropped} of ${events.length})`);
  }

  return { now, total, categories: cats, events: out, dropped };
}

export async function fetchSource(supabaseOrigin: string, key: string, fetchImpl: typeof fetch = fetch): Promise<Source> {
  assertPublishableKey(key);
  const res = await fetchImpl(`${supabaseOrigin}/rest/v1/rpc/world_board_feed`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: "{}",
    redirect: "error",
  });
  if (res.status !== 200) {
    // 本文と鍵は文に入れない
    throw new Error(`source: world_board_feed returned HTTP ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error("source: world_board_feed did not return JSON");
  }
  return parseSource(body);
}
