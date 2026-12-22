import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";

// Without the tests that run whole workers with real git and processes: they
// take seconds each, and Stryker would run them for every mutant.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      exclude: [
        "**/node_modules/**",
        "src/{worker,recovery,limits,stopping,worktree,processes}.test.ts",
      ],
    },
  }),
);
