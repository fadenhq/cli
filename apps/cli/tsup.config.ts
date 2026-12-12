import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  target: "node20",
  clean: true,
  splitting: true,
  treeshake: true,
  minify: true,
  define: {
    __CLI_VERSION__: JSON.stringify(pkg.version),
  },
  // @fadenhq/shared is a private workspace package: bundle it into the published artifact.
  // Real dependencies (commander, zod, MCP SDK) stay external and install normally.
  noExternal: ["@fadenhq/shared"],
});
