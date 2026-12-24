// 壁に貼るポスター（v1/poster-ja.png）。公開のデータ（feed.json の中身）だけから描く
import sharp from "sharp";
import { MAX_WALL_BYTES } from "./config";
import type { Feed } from "./feed";
import { useBoardFonts } from "./wall-font";
import { wallModel } from "./wall-model";
import { wallSvg } from "./wall-svg";

const GROUND = "#07080D";   // 透けた所の地の色（絵の地と同じ）

export async function renderWall(svg: string): Promise<Uint8Array> {
  useBoardFonts();
  let png: Buffer;
  try {
    png = await sharp(Buffer.from(svg)).flatten({ background: GROUND }).png({ compressionLevel: 9 }).toBuffer();
  } catch {
    throw new Error("wall: could not draw the poster");
  }
  if (png.length > MAX_WALL_BYTES) throw new Error("wall: the poster is too large");
  return new Uint8Array(png);
}

export async function drawWall(feed: Pick<Feed, "ts" | "categories" | "events">): Promise<Uint8Array> {
  return renderWall(wallSvg(wallModel(feed)));
}
