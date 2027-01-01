import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/domain/test/**/*.test.ts",
      "packages/cli/test/**/*.test.ts",
      "packages/cli/integration/**/*.test.ts",
      "packages/transcribe/test/**/*.test.ts",
      "scripts/setup/**/*.test.ts",
    ],
  },
});
