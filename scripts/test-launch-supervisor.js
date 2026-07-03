#!/usr/bin/env node
/**
 * Smoke test — supervisorTick must not throw (catches missing-arg bugs like intervalMin).
 *   node scripts/test-launch-supervisor.js
 */
const os = require("os");
const path = require("path");
const { supervisorTick } = require("./launch-supervisor");

async function main() {
  const tmpLog = path.join(os.tmpdir(), `launch-supervisor-smoke-${Date.now()}.log`);
  const tmpState = path.join(os.tmpdir(), `launch-supervisor-smoke-${Date.now()}.json`);

  const fakeSnapshot = {
    ts: new Date().toISOString(),
    city: "Tokyo",
    index: {
      status: "indexing",
      hotels: 2500,
      cap: 2500,
      pct: 100,
      photos: 100,
      search_hotels: 0,
      search_lag: 2500,
      queue: "2522/3225",
      batch: {
        phase: "batch",
        ingest: "200/60274",
        ingested: 190,
        queued: 60274,
      },
      heartbeat_ms: 15 * 60 * 1000,
      last_error: null,
    },
    neighborhoods: { count: 7, with_vibe: 0, names: ["Shinjuku"] },
    post_index: { hotel_public_rows: 0 },
  };

  const actions = await supervisorTick(fakeSnapshot, {
    city: "Tokyo",
    mode: "cost",
    logPath: tmpLog,
    statePath: tmpState,
    intervalMin: 5,
  });

  if (!Array.isArray(actions)) {
    throw new Error("supervisorTick must return string[]");
  }

  const { listNodeProcesses } = require("./launch-watchdog");
  const procs = listNodeProcesses();
  if (!procs.every((p) => Number.isFinite(p.pid) && p.pid > 0 && typeof p.cmd === "string")) {
    throw new Error("listNodeProcesses returned invalid entries");
  }

  console.log("✓ test-launch-supervisor OK", actions.length ? `(${actions.length} action(s), ${procs.length} node procs)` : "");
}

main().catch((e) => {
  console.error("✗ test-launch-supervisor FAILED:", e.message);
  if (e.stack) console.error(e.stack);
  process.exit(1);
});
