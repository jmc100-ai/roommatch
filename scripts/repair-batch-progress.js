#!/usr/bin/env node
/** Realign batch progress after chunk-size change — uses on-disk queue + inventory. */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const city = process.argv[2] || "Tokyo";
const chunkSize = Number(process.argv[3] || process.env.V2_BATCH_CHUNK_SIZE || "200");

function photoBatchKey(hotelId, photoUrl) {
  return crypto.createHash("sha256").update(`${hotelId}|${photoUrl}`).digest("hex").slice(0, 20);
}

function readPendingQueue(queuePath) {
  if (!fs.existsSync(queuePath)) return [];
  return fs.readFileSync(queuePath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

async function loadInventoriedPhotoKeys(db, cityName, photoUrls) {
  const keys = new Set();
  for (let i = 0; i < photoUrls.length; i += 100) {
    const slice = photoUrls.slice(i, i + 100);
    const { data } = await db.from("v2_room_inventory").select("hotel_id, photo_url")
      .eq("city", cityName).in("photo_url", slice);
    for (const row of data || []) {
      keys.add(photoBatchKey(String(row.hotel_id), row.photo_url));
    }
  }
  return keys;
}

async function main() {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const slug = city.toLowerCase().replace(/\s+/g, "-");
  const queuePath = path.join(process.cwd(), "logs", `batch-${slug}`, "pending.jsonl");
  const pending = readPendingQueue(queuePath);
  if (!pending.length) throw new Error(`no queue at ${queuePath}`);

  const totalChunks = Math.ceil(pending.length / chunkSize);
  const ingestedChunks = [];
  let offset = 0;

  for (let c = 1; c <= totalChunks; c++) {
    const start = (c - 1) * chunkSize;
    const slice = pending.slice(start, start + chunkSize);
    const keys = await loadInventoriedPhotoKeys(db, city, slice.map((p) => p.photo_url));
    const done = slice.every((p) => keys.has(p.key || photoBatchKey(p.hotel_id, p.photo_url)));
    if (!done) break;
    ingestedChunks.push(c);
    offset = start + slice.length;
  }

  const { count } = await db.from("v2_room_inventory")
    .select("*", { count: "exact", head: true })
    .eq("city", city)
    .neq("room_name", "__hotel_public__");

  const { data: row } = await db.from("v2_indexed_cities")
    .select("index_progress")
    .eq("city", city)
    .single();

  const prog = { ...(row?.index_progress || {}) };
  const jobs = ingestedChunks.map((c) => ({
    chunk: c,
    state: "ingested",
    requested: Math.min(chunkSize, pending.length - (c - 1) * chunkSize),
    ingested: Math.min(chunkSize, pending.length - (c - 1) * chunkSize),
    failed: 0,
  }));

  const patch = {
    ...prog,
    batch_phase: "batch",
    batch_queue_file: queuePath,
    batch_total: pending.length,
    batch_offset: offset,
    batch_ingested: count,
    batch_chunk_size: chunkSize,
    batch_jobs: jobs,
    photos_done: count,
  };

  await db.from("v2_indexed_cities").update({
    index_progress: patch,
    photo_count: count,
    updated_at: new Date().toISOString(),
  }).eq("city", city);

  console.log(`[repair-batch] ${city}: offset=${offset}/${pending.length} photos=${count} chunks_done=${ingestedChunks.length}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
