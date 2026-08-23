#!/usr/bin/env node
/**
 * E2E: boot Express briefly with fake AdSense slots and assert inject on
 * home, a marketing hub, and a /stays page.
 */
const http = require("http");
const { spawn } = require("child_process");
const path = require("path");

const PORT = String(3500 + Math.floor(Math.random() * 200));
const ROOT = path.join(__dirname, "..");

const env = {
  ...process.env,
  PORT,
  ADSENSE_CLIENT: "ca-pub-1676426360650922",
  ADSENSE_SLOT_HOME: "1111111111",
  ADSENSE_SLOT_MARKETING: "2222222222",
  ADSENSE_SLOT_HOTEL: "3333333333",
  ADSENSE_ADS_ENABLED: "1",
  // Avoid fighting a local .env that disables things
  BETA_GATE_ENABLED: "0",
  SITE_GATE_ACTIVE: "0",
};

const child = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env,
  stdio: ["ignore", "pipe", "pipe"],
});

let bootLog = "";
child.stdout.on("data", (d) => { bootLog += d.toString(); });
child.stderr.on("data", (d) => { bootLog += d.toString(); });

function fetchText(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { hostname: "127.0.0.1", port: Number(PORT), path: urlPath, timeout: 15000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { body += c; });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout " + urlPath)); });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitForListen(ms = 25000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      const r = await fetchText("/api/adsense-status");
      if (r.status === 200) return JSON.parse(r.body);
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("server did not become ready\n" + bootLog.slice(-2000));
}

(async () => {
  try {
    const status = await waitForListen();
    assert(status.units_enabled === true, "units_enabled should be true with slots set");
    assert(status.slots.home && status.slots.marketing && status.slots.hotel, "all slots true");

    const home = await fetchText("/");
    assert(home.status === 200, "home status");
    assert(home.body.includes('id="home-ad-banner"'), "home banner present");
    assert(home.body.includes('data-ad-slot="1111111111"'), "home slot");
    assert(home.body.includes("pagead2.googlesyndication.com"), "home adsense loader");

    const mkt = await fetchText("/mexico-city-hotels");
    assert(mkt.status === 200, "marketing status " + mkt.status);
    assert(mkt.body.includes("tb-ad--incontent"), "marketing in-content module");
    assert(mkt.body.includes('data-ad-slot="2222222222"'), "marketing slot");

    // Pick a known stay path from generated routes if possible
    let stayPath = "/stays/downtown-mexico-mexico-city";
    try {
      const gen = require("./marketing-routes-generated.json");
      const first = (gen.staysRoutes || [])[0];
      if (first && first.path) stayPath = first.path;
    } catch (_) {}

    const stay = await fetchText(stayPath);
    assert(stay.status === 200, "stay status " + stay.status + " " + stayPath);
    assert(stay.body.includes("tb-ad--incontent"), "stay in-content module");
    assert(stay.body.includes('data-ad-slot="3333333333"'), "stay hotel slot");

    console.log("adsense-e2e ok", { port: PORT, stayPath, status });
    process.exitCode = 0;
  } catch (e) {
    console.error("adsense-e2e FAIL:", e.message);
    process.exitCode = 1;
  } finally {
    try { child.kill("SIGTERM"); } catch (_) {}
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  }
})();
