import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FEED_TTL_SEC, IMG_TTL_SEC, SLOT_COUNT } from "./config";
import { blankPoster, composeAtlas } from "./images";
import { atlasVersion } from "./state";
import { renderWall } from "./wall";
import { stoppedWallSvg } from "./wall-svg";

const WALL_NAME = "poster-ja.png";
const IMAGE_NAMES = ["blank.jpg", "atlas.jpg", WALL_NAME];

// 止めた時のひな形。__TS__・__ISO__・__EP__ は assemble.sh が入れる
export function stoppedTemplates(av: string): { feed: string; status: string } {
  if (!/^[0-9a-f]{8}$/.test(av)) throw new Error("make-stopped: av is not 8 hex chars");
  const feed = `{"v":1,"gen":0,"ep":__EP__,"ts":__TS__,"generated_at":"__ISO__","img_ttl":${IMG_TTL_SEC},"feed_ttl":${FEED_TTL_SEC},`
    + `"min_board":1,"stop_below":0,"disabled":true,"notice":"","av":"${av}","categories":[],"events":[]}\n`;
  const status = `{"v":1,"ts":__TS__,"gen":0,"disabled":true,"events":0,"total":0,"truncated":false,"shortened":0,"cut":0,`
    + `"dropped":0,"candidates":0,"with_image":0,"image_failed":0,"image_skipped":0,"released_oldest":0}\n`;
  return { feed, status };
}

// SHA256SUMS の、その名前の行だけを替える
export function replaceSum(sums: string, name: string, sha: string): string {
  const lines = sums.split("\n");
  const at = lines.flatMap((line, i) => (line.endsWith(`  ${name}`) ? [i] : []));
  if (at.length !== 1) throw new Error(`make-stopped: SHA256SUMS does not have exactly one line for ${name}`);
  lines[at[0]] = `${sha}  ${name}`;
  return lines.join("\n");
}

function sha256Hex(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

async function main(): Promise<void> {
  const dir = fileURLToPath(new URL("../../stopped/", import.meta.url));
  const wall = await renderWall(stoppedWallSvg());
  if (process.argv[2] === "poster") {
    // 壁のポスターだけを描き直す（板は見ていない絵なので、配った後でも替えてよい）
    const sumsFile = join(dir, "SHA256SUMS");
    const sums = replaceSum(await readFile(sumsFile, "utf8"), WALL_NAME, sha256Hex(wall));
    await writeFile(join(dir, WALL_NAME), wall);
    await writeFile(sumsFile, sums);
    console.log(`make-stopped: wrote stopped/${WALL_NAME}`);
    return;
  }
  await mkdir(dir, { recursive: true });
  // blank.jpg は、ふだんの生成も空の席に使う。板を配った後に作り直すと、空けた席の確かめが前の空の絵に合わなくなる
  for (const name of IMAGE_NAMES) {
    if (existsSync(join(dir, name))) {
      throw new Error(`make-stopped: stopped/${name} already exists. Do not remake it after the board is distributed (delete it on purpose to remake)`);
    }
  }
  const nulls = Array<null>(SLOT_COUNT).fill(null);
  const images: Record<string, Uint8Array> = {
    "blank.jpg": await blankPoster(),
    "atlas.jpg": await composeAtlas(nulls),
    [WALL_NAME]: wall,
  };
  for (const name of IMAGE_NAMES) await writeFile(join(dir, name), images[name]);
  await writeFile(join(dir, "SHA256SUMS"), IMAGE_NAMES.map((n) => `${sha256Hex(images[n])}  ${n}\n`).join(""));
  const t = stoppedTemplates(atlasVersion(nulls));
  await writeFile(join(dir, "feed.template.json"), t.feed);
  await writeFile(join(dir, "status.template.json"), t.status);
  console.log("make-stopped: wrote stopped/");
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : "make-stopped: failed");
    process.exitCode = 1;
  });
}
