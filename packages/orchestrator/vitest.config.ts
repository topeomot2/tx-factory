import base from "@tx-factory/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

// The worker tests run dozens of real commands each, which a busy machine
// (`pnpm check` tests every package at once) can slow down several times.
export default mergeConfig(
  base,
  defineConfig({ test: { testTimeout: 60_000 } }),
);
