import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { BG, FEED_TTL_SEC, IMG_TTL_SEC, SLOT_COUNT } from "./config";
import { blankPoster, composeAtlas } from "./images";
import { atlasVersion } from "./state";

const POSTER_W = 1024;
const POSTER_H = 1448;
const IMAGE_NAMES = ["blank.jpg", "atlas.jpg", "poster-ja.png"];

// 止めた時のひな形。__TS__・__ISO__・__EP__ は assemble.sh が入れる
export function stoppedTemplates(av: string): { feed: string; status: string } {
  if (!/^[0-9a-f]{8}$/.test(av)) throw new Error("make-stopped: av is not 8 hex chars");
  const feed = `{"v":1,"gen":0,"ep":__EP__,"ts":__TS__,"generated_at":"__ISO__","img_ttl":${IMG_TTL_SEC},"feed_ttl":${FEED_TTL_SEC},`
    + `"min_board":1,"stop_below":0,"disabled":true,"notice":"","av":"${av}","categories":[],"events":[]}\n`;
  const status = `{"v":1,"ts":__TS__,"gen":0,"disabled":true,"events":0,"total":0,"truncated":false,"shortened":0,"cut":0,`
    + `"dropped":0,"candidates":0,"with_image":0,"image_failed":0,"image_skipped":0,"released_oldest":0}\n`;
  return { feed, status };
}

function sha256Hex(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

async function main(): Promise<void> {
  const dir = fileURLToPath(new URL("../../stopped/", import.meta.url));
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
    "poster-ja.png": new Uint8Array(await sharp({ create: { width: POSTER_W, height: POSTER_H, channels: 3, background: BG } }).png().toBuffer()),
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
