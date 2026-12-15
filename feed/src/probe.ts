import { pathToFileURL } from "node:url";
import { SUPABASE_ORIGIN, THUMB_PREFIX } from "./config";
import { fetchImageDetailed, fetchUrlFor } from "./image-url";
import { assertPublishableKey } from "./source";

// 画像の元へ届くかを見る。住所は外から受け取らず、自分で選び、出さない
export type ProbeLine = { target: "storage" | "x"; status: number | null; bytes: number; kind: string | null; reason: string };
type SourceRow = { thumbnail_url: string | null; x_image_url: string | null };

const X_PREFIX = "https://pbs.twimg.com/";
const LIST_LIMIT = 20;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function probeOne(target: ProbeLine["target"], src: string | undefined, fetchDetailed: typeof fetchImageDetailed): Promise<ProbeLine> {
  // 選べる住所が無い＝読んだ一覧の中に、取りに行ける形の住所が無かった（失敗ではない）
  if (src === undefined) return { target, status: null, bytes: 0, kind: null, reason: "none" };
  const r = await fetchDetailed(src);
  return { target, status: r.status, bytes: r.bytes?.byteLength ?? 0, kind: r.kind, reason: r.reason };
}

export async function runProbe(deps: { listSources: () => Promise<SourceRow[]>; fetchDetailed: typeof fetchImageDetailed }): Promise<ProbeLine[]> {
  const rows = await deps.listSources();
  const storage = rows
    .map((r) => r.thumbnail_url)
    .find((u): u is string => typeof u === "string" && u.startsWith(THUMB_PREFIX) && fetchUrlFor(u) !== null);
  const x = rows
    .map((r) => r.x_image_url)
    .find((u): u is string => typeof u === "string" && u.startsWith(X_PREFIX) && fetchUrlFor(u) !== null);
  return [
    await probeOne("storage", storage, deps.fetchDetailed),
    await probeOne("x", x, deps.fetchDetailed),
  ];
}

// 「storage 200 123456 jpeg ok」の形。値の無い所は -
export function formatProbeLine(l: ProbeLine): string {
  return `${l.target} ${l.status ?? "-"} ${l.bytes} ${l.kind ?? "-"} ${l.reason}`;
}

// どちらかの側が ok でも none でもない時だけ 1
export function probeExitCode(lines: ProbeLine[]): number {
  return lines.every((l) => l.reason === "ok" || l.reason === "none") ? 0 : 1;
}

function parseRows(raw: unknown): SourceRow[] {
  if (!Array.isArray(raw)) throw new Error("probe: events list is not an array");
  return raw.map((v) => {
    if (!isRecord(v)) throw new Error("probe: invalid row");
    const { thumbnail_url, x_image_url } = v;
    if (thumbnail_url !== null && typeof thumbnail_url !== "string") throw new Error("probe: invalid row");
    if (x_image_url !== null && typeof x_image_url !== "string") throw new Error("probe: invalid row");
    return { thumbnail_url, x_image_url };
  });
}

// 公開の鍵で 2 回読んで合わせる（写しの側・X の側）
export async function listSourcesFrom(origin: string, key: string, fetchImpl: typeof fetch = fetch): Promise<SourceRow[]> {
  assertPublishableKey(key);
  const out: SourceRow[] = [];
  for (const column of ["thumbnail_url", "x_image_url"]) {
    const url = `${origin}/rest/v1/events?select=thumbnail_url,x_image_url&status=eq.published&deleted_at=is.null`
      + `&${column}=not.is.null&order=start_time.desc&limit=${LIST_LIMIT}`;
    const res = await fetchImpl(url, { headers: { apikey: key }, redirect: "error" });
    if (res.status !== 200) {
      // 本文・鍵・住所は文に入れない
      throw new Error(`probe: events list returned HTTP ${res.status}`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error("probe: events list did not return JSON");
    }
    out.push(...parseRows(body));
  }
  return out;
}

async function main(): Promise<number> {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
  assertPublishableKey(key);
  const lines = await runProbe({
    listSources: () => listSourcesFrom(SUPABASE_ORIGIN, key),
    fetchDetailed: (src) => fetchImageDetailed(src),
  });
  for (const l of lines) console.log(formatProbeLine(l));
  return probeExitCode(lines);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => { process.exitCode = code; },
    (e: unknown) => {
      // 例外の文は自分で書いた物だけを出す（通信の例外の文に住所が入りうるため）
      const msg = e instanceof Error && /^(probe|source): /.test(e.message) ? e.message : "probe: failed";
      console.error(msg);
      process.exitCode = 1;
    },
  );
}
