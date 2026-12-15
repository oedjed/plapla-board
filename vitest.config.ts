import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["feed/src/**/*.spec.ts"],
  },
});
