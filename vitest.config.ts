import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["feed/src/**/*.spec.ts"],
    testTimeout: 60_000,   // 公開のたびに GitHub の機械で流れる。機械が混んでいるだけで、板の更新を止めない
  },
});
