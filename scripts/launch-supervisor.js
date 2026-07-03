#!/usr/bin/env node
/**
 * Autonomous city launch supervisor — keeps index + watch alive, touches heartbeat
 * during long batch polls, resumes on crash, chains post-index when complete.
 *
 *   node scripts/launch-supervisor.js --city=Tokyo --mode=cost --interval=10
 *   node scripts/launch-supervisor.js --city=Tokyo --smoke   # one tick, exit 0/1
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { createClient } = require("@supabase/supabase-js");
const {
  snapshot,
  formatReport,
  checkAndFix,
  findCityLaunchPids,
  dedupeIndexProcesses,
  dedupeWatchProcesses,
  findWatchPids,
  killPids,
  listNodeProcesses,
} = require("./launch-watchdog");

function getArg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : null;
}

function citySlug(city) {
  return city.toLowerCase().replace(/\s+/g, "-");
}

function getDb() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

function appendLog(logPath, line) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
}

function appendError(logPath, err, label = "tick error") {
  appendLog(logPath, `[supervisor] ${label}: ${err.message}`);
  if (err.stack) appendLog(logPath, err.stack);
}

function spawnDetached(args, logPath) {
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  appendLog(logPath, `[supervisor] spawned pid ${child.pid}: node ${args.join(" ")}`);
  return child.pid;
}

function findSupervisorPids(city) {
  const cityNeedle = city.toLowerCase().replace(/\s+/g, "");
  const pids = [];
  for (const { pid, cmd } of listNodeProcesses()) {
    const lc = cmd.toLowerCase();
    if (!lc.includes("launch-supervisor.js")) continue;
    if (city && !lc.includes(cityNeedle)) continue;
    pids.push(pid);
  }
  return [...new Set(pids.filter(Boolean))];
}

function parseWatchInterval(cmd) {
  const m = String(cmd || "").match(/--interval=(\d+)/);
  return m ? Number(m[1]) : null;
}

function findWatchProcessRows(city) {
  const cityNeedle = city.toLowerCase().replace(/\s+/g, "");
  return listNodeProcesses().filter(({ cmd }) => {
    const lc = cmd.toLowerCase();
    return lc.includes("city-launch.js") && lc.includes("--phase=watch") && lc.includes(cityNeedle);
  });
}

function loadSupervisorState(statePath) {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { tickErrors: 0 };
  }
}

function saveSupervisorState(statePath, patch) {
  const prev = loadSupervisorState(statePath);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({ ...prev, ...patch }, null, 2));
}

async function touchHeartbeat(city, logPath) {
  const db = getDb();
  const now = new Date().toISOString();
  const { error } = await db
    .from("v2_indexed_cities")
    .update({ updated_at: now })
    .eq("city", city)
    .eq("status", "indexing");
  if (error) {
    appendLog(logPath, `[supervisor] heartbeat touch failed: ${error.message}`);
    return false;
  }
  appendLog(logPath, "[supervisor] touched index heartbeat (batch poll in flight)");
  return true;
}

async function syncPhotoCount(city, logPath) {
  const db = getDb();
  const { count } = await db
    .from("v2_room_inventory")
    .select("*", { count: "exact", head: true })
    .eq("city", city)
    .neq("room_name", "__hotel_public__");
  if (count == null) return;
  const { data: row } = await db
    .from("v2_indexed_cities")
    .select("index_progress, photo_count")
    .eq("city", city)
    .maybeSingle();
  if (!row || row.photo_count === count) return;
  const prog = { ...(row.index_progress || {}), photos_done: count, batch_ingested: count };
  await db.from("v2_indexed_cities").update({
    photo_count: count,
    index_progress: prog,
    updated_at: new Date().toISOString(),
  }).eq("city", city);
  appendLog(logPath, `[supervisor] synced photo_count ${row.photo_count} → ${count}`);
}

/**
 * Supervisor-only guards. Index resume is handled by launch-watchdog.checkAndFix only.
 */
async function supervisorTick(s, ctx) {
  const {
    city, mode, logPath, statePath, intervalMin = 10,
  } = ctx;
  if (typeof intervalMin !== "number" || Number.isNaN(intervalMin)) {
    throw new TypeError(`supervisorTick: intervalMin must be a number, got ${intervalMin}`);
  }

  const actions = [];
  dedupeIndexProcesses(city, logPath);
  dedupeWatchProcesses(city, logPath);
  const indexPids = findCityLaunchPids(city, "index");

  const watchRows = findWatchProcessRows(city);
  const wrongWatch = watchRows.filter((r) => {
    const iv = parseWatchInterval(r.cmd);
    return iv != null && iv !== intervalMin;
  });
  if (wrongWatch.length) {
    killPids(wrongWatch.map((r) => r.pid), logPath);
    actions.push(`SUPERVISOR: replaced watch (was ${wrongWatch.map((r) => parseWatchInterval(r.cmd)).join(",")}m → ${intervalMin}m)`);
  }

  const watchPids = findWatchPids(city);
  const batch = s.index.batch;
  const batchParts = String(batch?.ingest || "0/0").split("/");
  const batchOffset = Number(batchParts[0]) || 0;
  const batchTotal = Number(batchParts[1]) || 0;
  const batchIncomplete = batch?.phase === "batch" && batchTotal > 0 && batchOffset < batchTotal;

  if (!watchPids.length) {
    spawnDetached(
      ["scripts/city-launch.js", `--city=${city}`, `--mode=${mode}`, "--phase=watch", `--interval=${intervalMin}`],
      logPath,
    );
    actions.push(`SUPERVISOR: started watch (every ${intervalMin}m)`);
  }

  if (s.index.status === "indexing" && batchIncomplete) {
    await syncPhotoCount(city, logPath);
    if (indexPids.length) {
      const staleMin = Math.round((s.index.heartbeat_ms || 0) / 60000);
      if ((s.index.heartbeat_ms || 0) > 10 * 60 * 1000) {
        await touchHeartbeat(city, logPath);
        actions.push(`HEARTBEAT: pid ${indexPids.join(",")}, DB stale ${staleMin}m — refreshed`);
      } else {
        actions.push(`BATCH: pid ${indexPids.join(",")} ${batch.ingest}`);
      }
    }
  }

  return actions;
}

async function runOneTick(ctx) {
  const { city, mode, logPath, statePath, intervalMin, watchdogStatePath } = ctx;
  const s = await snapshot(city);
  const actions = await checkAndFix(s, {
    city, logPath, statePath: watchdogStatePath, autoFix: true, mode,
  });
  const extra = await supervisorTick(s, {
    city, mode, logPath, statePath, intervalMin,
  });
  const report = formatReport(s, [...actions, ...extra]);
  appendLog(logPath, report);
  saveSupervisorState(statePath, { lastOkTick: Date.now(), tickErrors: 0 });
  return report;
}

async function runStartupSmoke(ctx) {
  appendLog(ctx.logPath, "[supervisor] startup smoke tick…");
  const report = await runOneTick(ctx);
  appendLog(ctx.logPath, "[supervisor] startup smoke OK");
  console.log(report);
}

function resolveCtx(cityInput) {
  const { resolveCityConfig } = require("./city-registry");
  const city = resolveCityConfig(cityInput).displayName;
  const mode = getArg("mode") || process.env.V2_LAUNCH_MODE || "cost";
  const intervalMin = Number(getArg("interval") || process.env.LAUNCH_WATCH_INTERVAL_MIN || "10");
  const slug = citySlug(city);
  return {
    city,
    mode,
    intervalMin,
    logPath: path.join(process.cwd(), "logs", `${slug}-supervisor.log`),
    statePath: path.join(process.cwd(), "logs", `${slug}-supervisor.state.json`),
    watchdogStatePath: path.join(process.cwd(), "logs", `${slug}-watchdog.state.json`),
  };
}

async function runMainLoop(ctx) {
  const { logPath, statePath, intervalMin } = ctx;
  appendLog(logPath, `[supervisor] main loop pid=${process.pid} interval=${intervalMin}m`);

  if (!findWatchPids(ctx.city).length) {
    spawnDetached(
      ["scripts/city-launch.js", `--city=${ctx.city}`, `--mode=${ctx.mode}`, "--phase=watch", `--interval=${intervalMin}`],
      logPath,
    );
  }

  await runStartupSmoke(ctx);

  for (;;) {
    try {
      const report = await runOneTick(ctx);
      console.log(report);
    } catch (e) {
      appendError(logPath, e);
      console.error(e.message);
      const st = loadSupervisorState(statePath);
      const tickErrors = (st.tickErrors || 0) + 1;
      saveSupervisorState(statePath, { tickErrors, lastError: e.message, lastErrorAt: Date.now() });
      if (tickErrors >= 3) {
        appendLog(logPath, `[supervisor] FATAL: ${tickErrors} consecutive tick errors — fix code and restart`);
      }
    }
    await new Promise((r) => setTimeout(r, intervalMin * 60 * 1000));
  }
}

async function main() {
  const cityInput = getArg("city");
  if (!cityInput) {
    console.error("Usage: node scripts/launch-supervisor.js --city=Tokyo [--mode=cost] [--interval=10] [--smoke]");
    process.exit(1);
  }

  const ctx = resolveCtx(cityInput);

  if (process.argv.includes("--smoke")) {
    await runStartupSmoke(ctx);
    return;
  }

  const others = findSupervisorPids(ctx.city).filter((pid) => pid !== process.pid);
  if (others.length) {
    killPids(others, ctx.logPath);
    appendLog(ctx.logPath, `[supervisor] replaced duplicate supervisor(s) pid ${others.join(",")}`);
  }

  await runMainLoop(ctx);
}

module.exports = { supervisorTick, runOneTick, runStartupSmoke, resolveCtx, main };

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message || e);
    if (e.stack) console.error(e.stack);
    process.exit(1);
  });
}
