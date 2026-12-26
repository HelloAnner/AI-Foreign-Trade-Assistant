import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@fta/shared": path.resolve(__dirname, "packages/shared/src/index.ts"),
      "@fta/core": path.resolve(__dirname, "packages/core/src/index.ts"),
      "@fta/s0-playbook": path.resolve(__dirname, "packages/s0-playbook/src/index.ts"),
      "@fta/contact-score": path.resolve(__dirname, "packages/contact-score/src/index.ts"),
      "@fta/hunter-engine": path.resolve(__dirname, "packages/hunter-engine/src/index.ts"),
      "@fta/expo-engine": path.resolve(__dirname, "packages/expo-engine/src/index.ts"),
      "@fta/csv-crm": path.resolve(__dirname, "packages/csv-crm/src/index.ts"),
      "@fta/radar-engine": path.resolve(__dirname, "packages/radar-engine/src/index.ts"),
      "@fta/outreach-engine": path.resolve(__dirname, "packages/outreach-engine/src/index.ts"),
      "@": path.resolve(__dirname, "apps/web/src"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/**/test/**/*.test.ts", "apps/**/test/**/*.test.ts"],
    testTimeout: 35000,
  },
});
