#!/usr/bin/env node
import { ApiError } from "./client.js";
import { CliError, EXIT } from "./exit.js";
import { createProgram } from "./program.js";

createProgram()
  .parseAsync(process.argv)
  .catch((err: unknown) => {
    const exitCode = err instanceof CliError || err instanceof ApiError ? err.exitCode : EXIT.generic;
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    if (exitCode === EXIT.auth && !(err instanceof CliError)) {
      console.error("Check your key: `faden whoami`, `faden login`, or set FADEN_API_KEY.");
    }
    process.exitCode = exitCode;
  });
