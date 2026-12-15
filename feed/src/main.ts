import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parsePublishedFeed, runBuild, type PublishedFeed, type PublishedImage } from "./build";
import { BOARD_BASE_URL, MAX_FEED_BYTES, MAX_IMAGE_BYTES, PUBLISHED_FETCH_TIMEOUT_MS, SUPABASE_ORIGIN } from "./config";
import { parseControl } from "./feed";
import { fetchImage } from "./image-url";
import { composeAtlas, toPoster } from "./images";
import { assertPublishableKey, fetchSource } from "./source";
import { emptyState, parseState, type State } from "./state";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function sha256Hex(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

async function cancelBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // 捨てるだけ
  }
}

// 本文を max バイトまで読む。超えたら読むのをやめて例外
async function readCapped(res: Response, max: number, name: string): Promise<Uint8Array> {
  const len = res.headers.get("content-length");
  if (len !== null && /^\d+$/.test(len.trim()) && Number(len.trim()) > max) {
    await cancelBody(res);
    throw new Error(`main: the published ${name} is too large`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (res.body !== null) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        try {
          await reader.cancel();
        } catch {
          // 打ち切るだけ
        }
        throw new Error(`main: the published ${name} is too large`);
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

// 自分の Pages を読む。200 → 本文・404 → null・ほかは例外
async function getPublished(name: string, max: number): Promise<Uint8Array | null> {
  const res = await fetch(`${BOARD_BASE_URL}/v1/${name}`, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(PUBLISHED_FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) {
    await cancelBody(res);
    return null;
  }
  if (res.status !== 200) {
    await cancelBody(res);
    throw new Error(`main: the published ${name} returned HTTP ${res.status}`);
  }
  return readCapped(res, max, name);
}

// FIRST_RUN が "1" の時だけ、STATE_FILE（環境変数かファイル）が無くても空の控えで始める。"1" なのにファイルがあれば例外
async function loadPrevState(stateFile: string, firstRun: boolean): Promise<State> {
  const present = stateFile !== "" && existsSync(stateFile);
  if (firstRun) {
    if (present) throw new Error("main: FIRST_RUN is 1 but STATE_FILE exists");
    return emptyState();
  }
  if (stateFile === "") throw new Error("main: STATE_FILE is not set");
  if (!present) throw new Error("main: STATE_FILE does not exist (set FIRST_RUN=1 only for the very first run)");
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(stateFile, "utf8"));
  } catch {
    throw new Error("main: STATE_FILE is not JSON");
  }
  return parseState(raw);
}

async function main(): Promise<void> {
  const env = process.env;
  const key = env.SUPABASE_PUBLISHABLE_KEY ?? "";
  assertPublishableKey(key);
  const stateFile = env.STATE_FILE ?? "";
  const epText = env.BOARD_EP ?? "";
  if (!/^[1-9][0-9]*$/.test(epText)) throw new Error("main: BOARD_EP is not a positive integer");
  const ep = Number(epText);
  if (!Number.isSafeInteger(ep)) throw new Error("main: BOARD_EP is too large");
  const outDir = env.OUT_DIR || "dist";
  const stateOutFile = env.STATE_OUT || join("state-out", "state.json");
  const eventsOutFile = env.EVENTS_OUT || join("state-out", "events.json");

  const prevState = await loadPrevState(stateFile, env.FIRST_RUN === "1");
  const blank = new Uint8Array(await readFile(join(ROOT, "stopped", "blank.jpg")));
  let controlRaw: unknown;
  try {
    controlRaw = JSON.parse(await readFile(join(ROOT, "feed", "control.json"), "utf8"));
  } catch {
    throw new Error("main: feed/control.json is not JSON");
  }
  const control = parseControl(controlRaw);
  // 機械の時計は 1 回だけ読む
  const nowSec = Math.floor(Date.now() / 1000);

  const report = await runBuild({
    loadSource: () => fetchSource(SUPABASE_ORIGIN, key),
    prevState,
    loadPublished: async (slot): Promise<PublishedImage> => {
      const bytes = await getPublished(`p/${String(slot).padStart(2, "0")}.jpg`, MAX_IMAGE_BYTES);
      return bytes === null ? { status: "missing" } : { status: "ok", bytes };
    },
    loadPublishedFeed: async (now): Promise<PublishedFeed> => {
      const bytes = await getPublished("feed.json", MAX_FEED_BYTES);
      if (bytes === null) return { status: "missing" };
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("main: the published feed.json is not UTF-8");
      }
      return { status: "ok", ...parsePublishedFeed(text, now) };
    },
    loadImage: (src) => fetchImage(src),
    images: { toPoster, composeAtlas },
    blank,
    forbidden: [key],
    control,
    ep,
    outDir,
    stateOutFile,
    eventsOutFile,
    siteDir: join(ROOT, "site"),
    posterFile: join(ROOT, "stopped", "poster-ja.png"),
    nowSec,
    nowMs: () => Date.now(),
  });

  // 数と印だけを出す（回の題名・住所・鍵は出さない）
  console.log(JSON.stringify(report));
  const out = env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "") {
    // verifyOutput が atlasMatches で確かめた後の、同じファイルのバイトから取る
    const atlasSha = sha256Hex(new Uint8Array(await readFile(join(outDir, "v1", "atlas.jpg"))));
    await appendFile(out, `ts=${report.ts}\nevents_sha=${report.eventsSha}\nstate_out_sha=${report.stateSha}\natlas_sha=${atlasSha}\n`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    // 例外の文は自分で書いた物だけを出す（通信の例外の文に住所が入りうるため）
    const msg = e instanceof Error && /^(main|build|verify|source|state|feed|control|images|recheck): /.test(e.message)
      ? e.message
      : "main: failed";
    console.error(msg);
    process.exitCode = 1;
  });
}
