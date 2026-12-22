import base from "@tx-factory/config/stryker";

// Not mutated: cli.ts only wires real dependencies together, and the others
// drive real git and processes, whose tests are too slow to repeat for every
// mutant (vitest.stryker.config.ts). `pnpm test` still runs all of them.
export default {
  ...base,
  vitest: { configFile: "vitest.stryker.config.ts" },
  mutate: [
    "src/**/*.ts",
    "!src/**/*.test.ts",
    "!src/testing/**",
    "!src/{cli,exec,processes,task,worker,worktree}.ts",
  ],
};
