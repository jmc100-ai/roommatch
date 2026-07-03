#!/usr/bin/env node
/**
 * Wait for classify-public, then run repair-fences → coverage → rebuild-search → readiness.
 *   node scripts/run-post-index-tail.js --city=Tokyo
 */
require("dotenv").config();
const { spawnSync } = require("child_process");
const { createClient } = require("@supabase/supabase-js");
const { resolveCityConfig } = require("./city-registry");
const { findCityLaunchPids } = require("./launch-watchdog");

function getArg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : null;
}

function getDb() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

async function publicHotelCount(city) {
  const db = getDb();
  const { data } = await db
    .from("v2_room_inventory")
    .select("hotel_id")
    .eq("city", city)
    .eq("room_name", "__hotel_public__");
  return new Set((data || []).map((r) => r.hotel_id)).size;
}

async function nbhdCount(city) {
  const db = getDb();
  const { count } = await db
    .from("neighborhoods")
    .select("*", { count: "exact", head: true })
    .eq("city", city);
  return count || 0;
}

function runStep(city, step, mode) {
  console.log(`\n── ${step} ──`);
  const r = spawnSync(
    process.execPath,
    ["scripts/city-launch.js", `--city=${city}`, `--phase=${step}`, `--mode=${mode}`],
    { cwd: process.cwd(), env: process.env, stdio: "inherit" },
  );
  if (r.status !== 0) {
    console.error(`✗ ${step} exited ${r.status}`);
    if (step === "readiness") process.exit(r.status || 1);
    console.warn(`  continuing after ${step} failure…`);
  } else {
    console.log(`✓ ${step} done`);
  }
  return r.status === 0;
}

async function waitFor(fn, label, pollMs = 60000) {
  for (;;) {
    const ok = await fn();
    if (ok) {
      console.log(`[tail] ${label} ready`);
      return;
    }
    console.log(`[tail] waiting for ${label}…`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function main() {
  const city = resolveCityConfig(getArg("city") || "Tokyo").displayName;
  const mode = getArg("mode") || "cost";

  await waitFor(
    () => findCityLaunchPids(city, "classify-public").length === 0
      && findCityLaunchPids(city, "neighborhoods").length === 0,
    "classify-public + neighborhoods processes",
    120000,
  );

  const hotels = await publicHotelCount(city);
  const nbhds = await nbhdCount(city);
  console.log(`[tail] public_hotels=${hotels} neighborhoods=${nbhds}`);

  if (nbhds === 0) {
    console.log("[tail] neighborhoods missing — running neighborhoods…");
    runStep(city, "neighborhoods", mode);
  }

  for (const step of ["repair-fences", "coverage", "rebuild-search", "readiness"]) {
    runStep(city, step, mode);
  }
  console.log("\n✓ post-index tail complete");
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
