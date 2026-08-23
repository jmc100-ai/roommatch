"use strict";

const { defineConfig } = require("@playwright/test");
const fs = require("fs");
const os = require("os");
const path = require("path");
// Never reuse or mutate the user's live :4177 process/data during UI tests.
const testPort = process.env.TV_TRENDS_TEST_PORT || "4181";
const testDataDir =
  process.env.TV_TRENDS_TEST_DATA_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "tv-trends-ui-"));

module.exports = defineConfig({
  testDir: "./test/ui",
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${testPort}`,
    headless: true,
  },
  webServer: {
    command: "node server.js",
    url: `http://127.0.0.1:${testPort}/api/health`,
    reuseExistingServer: true,
    env: {
      ...process.env,
      TV_TRENDS_MOCK: "1",
      TV_TRENDS_DATA_DIR: testDataDir,
      PORT: testPort,
      HOST: "127.0.0.1",
    },
    timeout: 120_000,
  },
});
