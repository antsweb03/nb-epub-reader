import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./security-tests",
  testMatch: /.*\.spec\.mjs$/,
  timeout: 45_000,
  retries: 0,
  workers: 1,
  use: {
    browserName: "chromium",
    headless: true
  }
});
