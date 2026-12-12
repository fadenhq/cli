import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Every source file counts, tested or not, so an untested file can't hide from the floor.
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text-summary"],
      // Floors raised in #212. Raise them when coverage goes up; never lower them.
      thresholds: { statements: 95, branches: 92, functions: 98, lines: 97 },
    },
  },
});
