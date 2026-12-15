export const BOARD_BASE_URL = "https://oedjed.github.io/plapla-board";
export const SUPABASE_ORIGIN = "https://axtuksowhxtnlqsylyrb.supabase.co";
export const THUMB_PREFIX = SUPABASE_ORIGIN + "/storage/v1/object/public/event-thumbnails/";
export const SLOT_COUNT = 64;
export const ATLAS_SIZE = 1024;
export const THUMB_SIZE = 128;          // 8×8
export const POSTER_MAX_SIDE = 768;
export const POSTER_MIN_SIDE = 32;      // 縮めた後の短い辺がこれより小さい絵は使わない
export const IMAGE_WINDOW_SEC = 14 * 86400;
export const DEFAULT_LIVE_SEC = 3 * 3600;      // 終わりの時刻が無い回（本家の DEFAULT_LIVE_MS と同じ）
export const IMG_TTL_SEC = 6 * 3600;
export const FEED_TTL_SEC = 48 * 3600;
export const SLOT_COOLDOWN_SEC = 48 * 3600;    // 必ず IMG_TTL_SEC の 4 倍以上。空の絵の公開を確かめた時から数える
export const MAX_SLOT_FAILS = 6;
export const MAX_EVENTS = 400;
export const MAX_DROP_RATIO = 0.2;
export const MAX_FEED_BYTES = 300_000;         // UTF-8 のバイト数
export const IMAGE_FIELD_RESERVE_BYTES = SLOT_COUNT * 8;   // 画像の項目（img・iv・iw・ih）が入った時に増える分の見込み
export const DESC_STEPS = [200, 60, 0];        // 大きい時に説明を縮める段（字数。切った印の … を含む）
export const POSTER_REV = 1;                   // 大きい絵の作り方の版（版の印を入れる形に変えたら上げる）
export const ATLAS_REV = 1;                    // まとめた絵の作り方の版
export const MAX_BUILD_AGE_SEC = 20 * 60;      // 作ってからこれを超えた物は出さない
export const CLOCK_SKEW_SEC = 60;              // 機械の時計と DB の時計の差の許し（作る仕事で見る）。出す仕事で、機械の時計より先の ts を許す幅
export const STATE_MAX_FUTURE_SEC = 600;       // 控えの時刻が今よりこれを超えて先なら、時計の異常として失敗
export const MAX_IMAGE_BYTES = 400_000;
export const MAX_SOURCE_IMAGE_BYTES = 10_000_000;
export const MAX_INPUT_PIXELS = 40_000_000;    // 本家の IMAGE_MAX_PIXELS と同じ
export const MAX_INPUT_SIDE = 20_000;          // 本家の IMAGE_MAX_SIDE と同じ
export const IMAGE_FETCH_TIMEOUT_MS = 20_000;
export const IMAGE_BUDGET_MS = 240_000;        // 元の画像を取りに行く作業の全部
export const PUBLISHED_FETCH_TIMEOUT_MS = 8_000;
export const PUBLISHED_BUDGET_MS = 90_000;     // 自分の Pages を読み直す作業の全部
export const PUBLISHED_CONCURRENCY = 8;
export const BG = "#141724";
export const CATEGORY_EN: Record<number, string> = {
  1: "Cypher", 2: "Practice", 3: "Battle", 4: "Contest", 5: "Lesson",
  6: "DJ", 7: "Dance Music", 8: "Showcase", 9: "Other", 10: "IRL Event",
};
