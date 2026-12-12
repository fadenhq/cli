import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Every source file counts, tested or not, so an untested file can't hide from the floor.
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text-summary"],
      // Floors raised in #212 (in-process CLI command, MCP, and utility tests).
      thresholds: { statements: 77, branches: 62, functions: 75, lines: 80 },
    },
  },
});
