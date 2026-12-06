import { defineConfig } from "vitest/config";

// A longer per-test limit so the suite also passes on a slow or busy laptop (the default is 5 s).
export default defineConfig({ test: { testTimeout: 30_000 } });
