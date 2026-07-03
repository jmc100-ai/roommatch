#!/usr/bin/env node
/** Dedupe launch processes; --restart kills all supervisors+watches then exits. */
require("dotenv").config();
const { execSync } = require("child_process");
const path = require("path");
const {
  dedupeIndexProcesses,
  dedupeWatchProcesses,
  findIndexPids,
  findWatchPids,
  listNodeProcesses,
  killPids,
} = require("./launch-watchdog");

const city = process.argv[2] || "Tokyo";
const restart = process.argv.includes("--restart");
const slug = city.toLowerCase().replace(/\s+/g, "-");
const logPath = path.join("logs", `${slug}-supervisor.log`);
const cityNeedle = slug.replace(/-/g, "");

function rolePids(roleNeedle) {
  return listNodeProcesses()
    .filter(({ cmd }) => {
      const lc = cmd.toLowerCase();
      return lc.includes(roleNeedle) && lc.includes(cityNeedle);
    })
    .map(({ pid }) => pid)
    .sort((a, b) => a - b);
}

if (restart) {
  const sups = rolePids("launch-supervisor.js");
  const watches = rolePids("--phase=watch");
  if (sups.length) killPids(sups, logPath);
  if (watches.length) killPids(watches, logPath);
  console.log(`[restart] killed supervisors [${sups.join(",")}] watches [${watches.join(",")}]`);
} else {
  dedupeIndexProcesses(city, logPath);
  dedupeWatchProcesses(city, logPath);
  const sups = rolePids("launch-supervisor.js");
  if (sups.length > 1) killPids(sups.slice(1), logPath);
}

console.log("index pids:", findIndexPids(city));
console.log("watch pids:", findWatchPids(city));
console.log("supervisor pids:", rolePids("launch-supervisor.js"));
