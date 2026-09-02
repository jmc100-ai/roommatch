#!/usr/bin/env node
/**
 * London V2 launch watchdog — detect stalled index / search lag and auto-fix.
 * Used by monitor-london-launch.js and city-launch --phase=watch --auto-fix
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { spawn, execSync } = require("child_process");
const { createClient } = require("@supabase/supabase-js");
const { rebuildV2RoomTypesIndex } = require("./index-city-v2");

const STALE_MS = Math.max(
  5 * 60 * 1000,
  Number(process.env.LAUNCH_STALE_MS) || 12 * 60 * 1000,
);
const COOLDOWN_MS = Math.max(
  3 * 60 * 1000,
  Number(process.env.LAUNCH_FIX_COOLDOWN_MS) || 5 * 60 * 1000,
);
const SEARCH_LAG_MIN = Math.max(
  10,
  Number(process.env.LAUNCH_SEARCH_LAG_MIN) || 40,
);

function getDb() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

function loadState(statePath) {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {
      lastFixAt: 0,
      lastResumeAt: 0,
      lastRebuildAt: 0,
      postIndexSpawnedAt: 0,
      postIndexComplete: false,
      postIndexRetriedAt: 0,
    };
  }
}

function saveState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

/** WMIC /format:csv order is Node,CommandLine,ProcessId — not safe to split on commas. */
function listNodeProcesses() {
  if (process.platform === "win32") {
    try {
      const { execSync } = require("child_process");
      const ps = "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
      const out = execSync(`powershell -NoProfile -Command ${JSON.stringify(ps)}`, {
        encoding: "utf8",
        timeout: 15000,
        windowsHide: true,
      }).trim();
      if (!out) return [];
      const parsed = JSON.parse(out);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .map((r) => ({ pid: Number(r.ProcessId), cmd: String(r.CommandLine || "") }))
        .filter((p) => p.pid && p.cmd);
    } catch {
      return [];
    }
  }
  try {
    const out = execSync("ps -ax -o pid=,args= 2>/dev/null || ps aux", {
      encoding: "utf8",
      timeout: 15000,
    });
    return out
      .split(/\r?\n/)
      .map((line) => {
        const m = line.trim().match(/^(\d+)\s+(.+)$/);
        return m ? { pid: Number(m[1]), cmd: m[2] } : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function indexProcessCommandLines() {
  return listNodeProcesses().map((p) => p.cmd);
}

function findCityLaunchPids(city, phase) {
  const cityNeedle = city.toLowerCase().replace(/\s+/g, "");
  const phaseNeedle = `--phase=${phase}`;
  const pids = [];
  for (const { pid, cmd } of listNodeProcesses()) {
    const lc = cmd.toLowerCase();
    if (!lc.includes("city-launch.js") || !lc.includes(phaseNeedle)) continue;
    if (city && !lc.includes(cityNeedle)) continue;
    pids.push(pid);
  }
  return [...new Set(pids.filter(Boolean))];
}

function findIndexPids(city) {
  return findCityLaunchPids(city, "index");
}

function spawnDetached(args, logPath) {
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  child.unref();
  const line = `[watchdog] spawned: node ${args.join(" ")} (pid ${child.pid})\n`;
  fs.appendFileSync(logPath, line);
  return child.pid;
}

function killPids(pids, logPath) {
  for (const pid of pids) {
    try {
      if (process.platform === "win32") {
        execSync(`taskkill /PID ${pid} /F`, { stdio: "ignore", windowsHide: true });
      } else {
        process.kill(pid, "SIGTERM");
      }
      fs.appendFileSync(logPath, `[watchdog] killed pid ${pid}\n`);
    } catch { /* already dead */ }
  }
}

/** Keep the oldest index process (lowest PID); kill duplicate indexers. */
function dedupeIndexProcesses(city, logPath) {
  const pids = findIndexPids(city);
  if (pids.length <= 1) return pids;
  const keep = Math.min(...pids);
  const extras = pids.filter((p) => p !== keep);
  killPids(extras, logPath);
  fs.appendFileSync(
    logPath,
    `[watchdog] deduped index: kept pid ${keep}, killed [${extras.join(",")}]\n`,
  );
  return [keep];
}

function findWatchPids(city) {
  return findCityLaunchPids(city, "watch");
}

/** Keep one watch process per city; kill duplicates. */
function dedupeWatchProcesses(city, logPath) {
  const pids = findWatchPids(city);
  if (pids.length <= 1) return pids;
  const keep = Math.min(...pids);
  const extras = pids.filter((p) => p !== keep);
  killPids(extras, logPath);
  fs.appendFileSync(
    logPath,
    `[watchdog] deduped watch: kept pid ${keep}, killed [${extras.join(",")}]\n`,
  );
  return [keep];
}

function spawnIndexResume(city, mode, logPath, state, now, reason, indexCap) {
  const alive = findIndexPids(city);
  if (alive.length) {
    fs.appendFileSync(logPath, `[watchdog] skip resume (${reason}): index already running pid ${alive.join(",")}\n`);
    return null;
  }
  const args = ["scripts/city-launch.js", `--city=${city}`, `--mode=${mode}`, "--phase=index", "--resume"];
  if (indexCap > 0) args.push(`--canary=${indexCap}`);
  spawnDetached(args, logPath);
  state.lastResumeAt = now;
  state.lastFixAt = now;
  return reason;
}

async function snapshot(city) {
  const db = getDb();
  const { data: st } = await db
    .from("v2_indexed_cities")
    .select("status, hotel_count, photo_count, updated_at, index_progress, last_error, completed_at")
    .eq("city", city)
    .maybeSingle();

  const counts = {};
  for (const t of ["v2_hotels_cache", "v2_room_inventory", "neighborhoods"]) {
    const { count } = await db.from(t).select("*", { count: "exact", head: true }).eq("city", city);
    counts[t] = count ?? 0;
  }

  const { data: rtRows } = await db.from("v2_room_types_index").select("hotel_id").eq("city", city);
  const searchHotels = new Set((rtRows || []).map((r) => r.hotel_id)).size;

  const { count: hotelPublicRows } = await db
    .from("v2_room_inventory")
    .select("*", { count: "exact", head: true })
    .eq("city", city)
    .eq("room_name", "__hotel_public__");

  const { data: nbhds } = await db
    .from("neighborhoods")
    .select("name, vibe_last_computed_at")
    .eq("city", city);

  const prog = st?.index_progress || {};
  let cap = prog.index_cap;
  if (cap == null) {
    try {
      const { resolveCityConfig, resolveLaunchProfile } = require("./city-registry");
      const mode = process.env.V2_LAUNCH_MODE || "cost";
      cap = resolveLaunchProfile(resolveCityConfig(city), mode).indexCap || 4000;
    } catch {
      cap = 4000;
    }
  }
  const cacheHotels = counts.v2_hotels_cache;

  return {
    ts: new Date().toISOString(),
    city,
    index: {
      status: st?.status || "none",
      hotels: cacheHotels,
      cap,
      pct: cap ? Math.round((cacheHotels / cap) * 100) : null,
      photos: counts.v2_room_inventory,
      search_hotels: searchHotels,
      search_lag: cacheHotels - searchHotels,
      queue: prog.queue_offset != null ? `${prog.queue_offset}/${prog.queue_total}` : null,
      batch: prog.caption_mode === "batch" ? {
        phase: prog.batch_phase,
        ingest: prog.batch_total
          ? `${prog.batch_offset ?? 0}/${prog.batch_total}`
          : null,
        ingested: prog.batch_ingested ?? 0,
        queued: prog.photos_queued ?? 0,
      } : null,
      updated_at: st?.updated_at,
      heartbeat_ms: st?.updated_at ? Date.now() - new Date(st.updated_at).getTime() : null,
      last_error: st?.last_error,
      completed_at: st?.completed_at,
    },
    neighborhoods: {
      count: counts.neighborhoods,
      with_vibe: (nbhds || []).filter((n) => n.vibe_last_computed_at).length,
      names: (nbhds || []).map((n) => n.name),
    },
    post_index: {
      hotel_public_rows: hotelPublicRows ?? 0,
    },
  };
}

function formatReport(s, actions = [], state = {}) {
  const lines = [
    `\n=== ${s.ts} ===`,
    `INDEX: ${s.index.status} | ${s.index.hotels}/${s.index.cap} (${s.index.pct}%) | photos=${s.index.photos} | search=${s.index.search_hotels} (lag ${s.index.search_lag})`,
    s.index.queue ? `  queue: ${s.index.queue}` : "",
    s.index.batch?.phase
      ? `  batch: phase=${s.index.batch.phase} ingest=${s.index.batch.ingest} ingested=${s.index.batch.ingested} queued=${s.index.batch.queued}`
      : "",
    s.index.updated_at
      ? `  heartbeat: ${Math.round((s.index.heartbeat_ms || 0) / 60000)}m ago`
      : "",
    s.index.last_error ? `  ERROR: ${s.index.last_error}` : "",
    s.index.status === "complete"
      ? `POST-INDEX: public=${s.post_index?.hotel_public_rows ?? 0} | nbhd_vibes=${s.neighborhoods.with_vibe}/${s.neighborhoods.count}` +
        (state.postIndexComplete ? " | ✓ pipeline done" : state.postIndexSpawnedAt ? " | running…" : " | pending")
      : "",
    `NBHD: ${s.neighborhoods.count} rows | ${s.neighborhoods.with_vibe} with vibes`,
    s.neighborhoods.names.length
      ? `  areas: ${s.neighborhoods.names.join(", ")}`
      : "  (none in DB yet)",
    ...actions.map((a) => `  >>> ${a}`),
  ].filter(Boolean);
  return lines.join("\n");
}

/**
 * @returns {Promise<string[]>} human-readable actions taken
 */
async function checkPostIndexPipeline(s, { city, logPath, state, mode = "cost", now = Date.now() }) {
  const actions = [];
  if (state.postIndexComplete) return actions;

  const postPids = findCityLaunchPids(city, "post-index");
  const nbhdReady = s.neighborhoods.count >= 5 && s.neighborhoods.with_vibe >= s.neighborhoods.count;
  const publicReady = (s.post_index?.hotel_public_rows || 0) > 100;

  if (nbhdReady && publicReady && s.index.search_lag < SEARCH_LAG_MIN) {
    state.postIndexComplete = true;
    actions.push("POST-INDEX: readiness signals OK — pipeline complete");
    return actions;
  }

  if (!state.postIndexSpawnedAt && postPids.length === 0) {
    spawnDetached(
      ["scripts/city-launch.js", `--city=${city}`, `--mode=${mode}`, "--phase=post-index"],
      logPath,
    );
    state.postIndexSpawnedAt = now;
    actions.push(
      "AUTO-POST-INDEX: spawned classify-public → neighborhoods → repair-fences → coverage → readiness",
    );
    return actions;
  }

  if (state.postIndexSpawnedAt && postPids.length === 0 && now - state.postIndexSpawnedAt > 30 * 60 * 1000) {
    if (!state.postIndexRetriedAt || now - state.postIndexRetriedAt > 60 * 60 * 1000) {
      spawnDetached(
        ["scripts/city-launch.js", `--city=${city}`, `--mode=${mode}`, "--phase=post-index"],
        logPath,
      );
      state.postIndexRetriedAt = now;
      actions.push("AUTO-POST-INDEX-RETRY: previous post-index chain exited — respawning");
    }
  } else if (postPids.length) {
    actions.push(`POST-INDEX: running (pid ${postPids.join(",")})`);
  }

  return actions;
}

async function checkAndFix(s, { city, logPath, statePath, autoFix = true, mode = "cost" }) {
  if (!autoFix) return [];

  const state = loadState(statePath);
  const now = Date.now();
  const actions = [];

  if (s.index.status === "complete") {
    actions.push(...await checkPostIndexPipeline(s, { city, logPath, state, mode, now }));
    if (actions.length) saveState(statePath, state);
    return actions;
  }

  const stale = (s.index.heartbeat_ms || 0) > STALE_MS;
  dedupeIndexProcesses(city, logPath);
  dedupeWatchProcesses(city, logPath);
  const indexPids = findIndexPids(city);
  const batchParts = String(s.index.batch?.ingest || "0/0").split("/");
  const batchOffset = Number(batchParts[0]) || 0;
  const batchTotal = Number(batchParts[1]) || 0;
  const batchIncomplete = s.index.batch?.phase === "batch" && batchTotal > 0 && batchOffset < batchTotal;

  if (batchIncomplete && indexPids.length > 0) {
    actions.push(`BATCH-INGEST: ${s.index.batch.ingest} — index pid ${indexPids.join(",")} (alive, no resume)`);
  } else if (
    batchIncomplete &&
    !indexPids.length &&
    stale &&
    now - state.lastResumeAt > COOLDOWN_MS
  ) {
    const r = spawnIndexResume(city, mode, logPath, state, now, "batch ingest incomplete, stale heartbeat, no index process", s.index.cap);
    if (r) actions.push(`AUTO-RESUME: ${r}`);
  } else if (batchIncomplete && !indexPids.length && !stale) {
    actions.push(`BATCH-INGEST: ${s.index.batch.ingest} — pid lookup empty but heartbeat fresh (${Math.round((s.index.heartbeat_ms || 0) / 60000)}m), skip resume`);
  } else if (s.index.status === "indexing" && stale && !batchIncomplete && now - state.lastResumeAt > COOLDOWN_MS) {
    if (indexPids.length) killPids(indexPids, logPath);
    const r = spawnIndexResume(city, mode, logPath, state, now,
      `stale heartbeat ${Math.round((s.index.heartbeat_ms || 0) / 60000)}m`, s.index.cap);
    if (r) {
      actions.push(`AUTO-RESUME: ${r}` + (indexPids.length ? ` (killed ${indexPids.length} process(es))` : ""));
    }
  }

  if (
    s.index.status === "indexing" &&
    s.index.search_lag >= SEARCH_LAG_MIN &&
    s.index.hotels > 0 &&
    now - state.lastRebuildAt > COOLDOWN_MS
  ) {
    const db = getDb();
    const ok = await rebuildV2RoomTypesIndex(db, city, {
      label: `watchdog lag=${s.index.search_lag}`,
    });
    if (ok) {
      actions.push(`AUTO-REBUILD-SEARCH: cache=${s.index.hotels} search=${s.index.search_hotels}`);
      state.lastRebuildAt = now;
      state.lastFixAt = now;
    }
  }

  if (actions.length) saveState(statePath, state);
  return actions;
}

module.exports = {
  snapshot,
  formatReport,
  checkAndFix,
  listNodeProcesses,
  findCityLaunchPids,
  findIndexPids,
  findWatchPids,
  dedupeIndexProcesses,
  dedupeWatchProcesses,
  killPids,
  STALE_MS,
  SEARCH_LAG_MIN,
};
