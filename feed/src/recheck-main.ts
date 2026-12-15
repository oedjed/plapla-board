import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { SUPABASE_ORIGIN } from "./config";
import { parseBuiltEvents, recheck, type RecheckResult } from "./recheck";
import { assertPublishableKey, fetchSource, type Source } from "./source";
import { parseState } from "./state";

type Env = Record<string, string | undefined>;

async function readJson(file: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`recheck: could not read ${what}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`recheck: ${what} is not JSON`);
  }
}

// 環境変数を読んで出す前の確かめをする。関数を呼ぶ前に、渡された物の食い違いを見る
export async function runRecheckMain(env: Env, loadSource: (key: string) => Promise<Source>): Promise<RecheckResult> {
  const key = env.SUPABASE_PUBLISHABLE_KEY ?? "";
  assertPublishableKey(key);
  const stateFile = env.STATE_FILE ?? "";
  const eventsFile = env.EVENTS_FILE ?? "";
  if (stateFile === "") throw new Error("recheck: STATE_FILE is not set");
  if (eventsFile === "") throw new Error("recheck: EVENTS_FILE is not set");
  const builtTs = env.BUILT_TS ?? "";
  if (!/^[1-9][0-9]*$/.test(builtTs)) throw new Error("recheck: BUILT_TS is not a positive integer");
  const state = parseState(await readJson(stateFile, "STATE_FILE"));
  const built = parseBuiltEvents(await readJson(eventsFile, "EVENTS_FILE"));
  if (built.ts !== Number(builtTs)) throw new Error("recheck: BUILT_TS does not match the ts of the events list");
  const source = await loadSource(key);
  return recheck(source, state, built, source.now);
}

async function main(): Promise<number> {
  const result = await runRecheckMain(process.env, (key) => fetchSource(SUPABASE_ORIGIN, key));
  // 数だけを出す（回の ID・住所は出さない）
  console.log(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => { process.exitCode = code; },
    (e: unknown) => {
      // 例外の文は自分で書いた物だけを出す（通信の例外の文に住所が入りうるため）
      const msg = e instanceof Error && /^(recheck|source|state): /.test(e.message) ? e.message : "recheck: failed";
      console.error(msg);
      process.exitCode = 1;
    },
  );
}
