// The one test of core's that reads the whole repo's tree, which Turborepo's cache of core's tests
// can't see (vitest.config.ts leaves it out). Run by `pnpm run test:tree`, never cached.
import { configDefaults, defineConfig } from "vitest/config";

import base from "./vitest.config.js";

export default defineConfig({
  ...base,
  test: { ...base.test, include: ["tests/no-campaign-content.test.ts"], exclude: configDefaults.exclude },
});
