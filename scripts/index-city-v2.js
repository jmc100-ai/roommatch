#!/usr/bin/env node
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const {
  parseStructuredCaption,
  buildHotelPublicClassifierPrompt,
  parseHotelPublicReply,
  AREA_FACT_KEYS,
  VISUAL_STYLE_FACT_KEYS,
} = require("./fact-catalog");
const { buildRoomCaptionPrompt } = require("./v2-caption-prompt");
const {
  extractCaptionFromBatchLine,
  getBatchJob,
  batchState,
  isTerminalBatchState,
  isBatchSuccess,
  submitBatchCaptionJob,
  tryCompleteBatchJob,
} = require("./gemini-batch");

// How many of `v2_hotels_cache.hotel_photos` to caption per hotel. LiteAPI
// returns up to ~30 near-duplicates for chain hotels; the first 12 cover
// lobby + bar + pool + facade with diminishing returns after that.
const HOTEL_PUBLIC_PHOTOS_PER_HOTEL = Math.max(
  1,
  Number(process.env.V2_HOTEL_PUBLIC_CAP || process.env.HP_PHOTOS_PER_HOTEL) || 12,
);
const MAX_PHOTOS_PER_ROOM = Math.max(
  1,
  Number(process.env.V2_MAX_PHOTOS_PER_ROOM) || 8,
);
// Extractor version stamp on hotel-public fact rows. Bump on prompt changes.
const HOTEL_PUBLIC_EXTRACTOR_VERSION = "v2-hp-1";
const HOTEL_PUBLIC_ROOM_NAME    = "__hotel_public__";
// Non-NULL sentinel for room_type_id on the pseudo-room. See
// scripts/classify-hotel-public.js for the rationale (Postgres treats NULLs
// as distinct in unique constraints, so a NULL room_type_id breaks both the
// ON CONFLICT spec and re-run idempotency).
const HOTEL_PUBLIC_ROOM_TYPE_ID = "__public__";

const LITEAPI_KEY = process.env.LITEAPI_PROD_KEY || process.env.LITEAPI_KEY || "";
const GEMINI_KEY = process.env.GEMINI_KEY || "";
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY || "";

// Throughput knobs. Bottleneck is Gemini vision calls (~0.5–1.5 s each).
// Memory on Render Starter (512 MB): cap simultaneous in-flight image buffers
// via V2_MAX_INFLIGHT_PHOTOS (each fetch ≈ 1–3 MB base64). Hotel-public photos
// are skipped during bulk index by default on Render — run classify-hotel-public
// after the city completes.
function createSemaphore(max) {
  let active = 0;
  const queue = [];
  return async function run(fn) {
    if (active >= max) await new Promise((resolve) => queue.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const BATCH_SIZE = Math.max(
  1,
  Number(process.env.V2_BATCH_SIZE) || (process.env.RENDER ? 10 : 25),
);
const HOTEL_CONCURRENCY = Math.max(
  1,
  Number(process.env.V2_HOTEL_CONCURRENCY) || (process.env.RENDER ? 2 : 3),
);
// Legacy alias; global pool uses V2_MAX_INFLIGHT_PHOTOS.
const PHOTO_CONCURRENCY = Math.max(
  1,
  Number(process.env.V2_PHOTO_CONCURRENCY) || (process.env.RENDER ? 4 : 6),
);
const MAX_INFLIGHT_PHOTOS = Math.max(
  1,
  Number(process.env.V2_MAX_INFLIGHT_PHOTOS)
    || Math.min(PHOTO_CONCURRENCY * HOTEL_CONCURRENCY, process.env.RENDER ? 10 : 24),
);
const _photoGeminiSlot = createSemaphore(MAX_INFLIGHT_PHOTOS);
const SKIP_HOTEL_PUBLIC = process.env.V2_SKIP_HOTEL_PUBLIC === "1"
  || (process.env.V2_SKIP_HOTEL_PUBLIC !== "0" && !!process.env.RENDER);
const PROGRESS_EVERY_HOTELS = Math.max(5, Number(process.env.V2_PROGRESS_EVERY) || 25);
const CAPTION_RATE_PER_MIN = Math.max(100, Number(process.env.V2_CAPTION_RATE_PER_MIN) || 1500);
const CAPTION_MODE = (process.env.V2_CAPTION_MODE || "sync").toLowerCase();
const BATCH_CHUNK_SIZE = Math.max(10, Number(process.env.V2_BATCH_CHUNK_SIZE) || 200);
const BATCH_PARALLEL = Math.max(1, Number(process.env.V2_BATCH_PARALLEL) || 1);
const BATCH_IMAGE_CONCURRENCY = Math.max(2, Number(process.env.V2_BATCH_IMAGE_CONCURRENCY) || 8);
const BATCH_POLL_MS = Math.max(5000, Number(process.env.V2_BATCH_POLL_MS) || 30000);
const BATCH_INGEST_CONCURRENCY = Math.max(1, Number(process.env.V2_BATCH_INGEST_CONCURRENCY) || 4);
const MAX_IMAGE_BYTES = Math.max(400_000, Number(process.env.V2_MAX_IMAGE_BYTES) || 1_800_000);
let _capWindow = Date.now();
let _capCount = 0;
const _imageB64Cache = new Map();
const IMAGE_CACHE_MAX = 120;

async function fetchImageB64(imageUrl) {
  const cached = _imageB64Cache.get(imageUrl);
  if (cached) return cached;
  const imgRes = await fetch(imageUrl, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(12000),
  });
  if (!imgRes.ok) return null;
  const len = Number(imgRes.headers.get("content-length") || 0);
  if (len > MAX_IMAGE_BYTES) {
    console.warn(`[v2-index] skip oversized image (${len} B): ${imageUrl.slice(0, 80)}…`);
    return null;
  }
  const buf = Buffer.from(await imgRes.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) {
    console.warn(`[v2-index] skip oversized image (${buf.length} B): ${imageUrl.slice(0, 80)}…`);
    return null;
  }
  const out = {
    b64: buf.toString("base64"),
    mime: imgRes.headers.get("content-type")?.split(";")[0] || "image/jpeg",
  };
  if (_imageB64Cache.size >= IMAGE_CACHE_MAX) {
    const first = _imageB64Cache.keys().next().value;
    if (first) _imageB64Cache.delete(first);
  }
  _imageB64Cache.set(imageUrl, out);
  return out;
}

const {
  resolveCityConfig,
  passesCatalogFilter,
  listLiteapiCatalogCities,
} = require("./city-registry");
const {
  isInGeoZone,
  hotelListLatLng,
  passesRoomQuality,
} = require("./geo-index-helpers");
const { listGeoQuotaFences } = require("./neighborhood-fence-overrides");

function getDb() {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing Supabase env");
  return createClient(SUPABASE_URL, SUPABASE_KEY);
}

async function liteGet(path, timeoutMs = 45000) {
  const url = `https://api.liteapi.travel/v3.0${path}`;
  const r = await fetch(url, {
    headers: { "X-API-Key": LITEAPI_KEY, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try { data = await r.json(); } catch (_) {}
  return { ok: r.ok, status: r.status, data };
}

function classifyPhoto(photo, roomName = "") {
  const desc = [
    photo.imageDescription || "", photo.caption || "", photo.tag || "", photo.category || "", roomName || "",
  ].join(" ").toLowerCase();
  if (/bath|shower|sink|toilet|vanity|wc|jacuzzi|tub/.test(desc)) return "bathroom";
  if (/bed|sleep|pillow|duvet|headboard|bedroom/.test(desc)) return "bedroom";
  if (/living|lounge|sofa|sitting|couch/.test(desc)) return "living area";
  if (/view|balcony|terrace|panoram/.test(desc)) return "view";
  return "other";
}

/** Gemini vision call (no semaphore — caller must acquire _photoGeminiSlot). */
async function geminiCaptionInner(imageUrl, photoContext = {}, retries = 5) {
  if (!GEMINI_KEY) return null;
  try {
    const now = Date.now();
    if (now - _capWindow > 60000) { _capWindow = now; _capCount = 0; }
    if (_capCount >= CAPTION_RATE_PER_MIN) {
      const wait = 61000 - (now - _capWindow);
      await new Promise((resolve) => setTimeout(resolve, Math.max(500, wait)));
      _capWindow = Date.now();
      _capCount = 0;
    }
    _capCount++;

    const img = await fetchImageB64(imageUrl);
    if (!img) return null;
    const { b64, mime } = img;
    const prompt = buildRoomCaptionPrompt(photoContext);
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${GEMINI_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: prompt }] }],
        generationConfig: { maxOutputTokens: 700, temperature: 0.1 },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) {
      const txt = await r.text();
      if ((r.status === 429 || r.status === 503) && retries > 0) {
        const attempt = 6 - retries; // 1..5
        const delay = Math.min(attempt * attempt * 3000, 60000); // 3s, 12s, 27s, 48s, 60s cap
        await new Promise((resolve) => setTimeout(resolve, delay));
        return geminiCaptionInner(imageUrl, photoContext, retries - 1);
      }
      console.warn(`[v2-index] caption HTTP ${r.status}: ${txt.slice(0, 120)}`);
      return null;
    }
    const d = await r.json();
    const cap = d?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    return cap;
  } catch (_) {
    if (retries > 0) return geminiCaptionInner(imageUrl, photoContext, retries - 1);
    return null;
  }
}

async function geminiCaption(imageUrl, photoContext = {}, retries = 5) {
  return _photoGeminiSlot(() => geminiCaptionInner(imageUrl, photoContext, retries));
}

function extractFeatureSummary(caption) {
  if (!caption) return null;
  // New format: every line is FIELD: yes|no|unknown — pass through all of them.
  // Also handles old format (PHOTO TYPE / SINKS / BATHTUB…) as a fallback.
  const keep = caption
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((l) => /^[A-Z_]+:\s+\S/.test(l));
  return keep.length ? keep.join("\n") : caption.trim() || null;
}

async function upsertV2Facts(db, rows) {
  if (!rows.length) return;
  // Deduplicate by conflict key before upserting — same photo_url+fact_key in one batch
  // causes "ON CONFLICT DO UPDATE command cannot affect row a second time" in Postgres.
  const seen = new Set();
  const deduped = rows.filter(r => {
    const k = `${r.hotel_id}|${r.room_type_id}|${r.photo_url}|${r.fact_key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const { error } = await db.from("v2_room_feature_facts").upsert(deduped, {
    onConflict: "hotel_id,room_type_id,photo_url,fact_key",
  });
  if (error) throw error;
}

function citySlug(city) {
  return String(city).toLowerCase().replace(/\s+/g, "-");
}

function getBatchQueuePath(city) {
  const dir = path.join(process.cwd(), "logs", `batch-${citySlug(city)}`);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "pending.jsonl");
}

function photoBatchKey(hotelId, photoUrl) {
  return crypto.createHash("sha256").update(`${hotelId}|${photoUrl}`).digest("hex").slice(0, 20);
}

function readPendingQueue(queuePath) {
  if (!fs.existsSync(queuePath)) return [];
  const lines = fs.readFileSync(queuePath, "utf8").split("\n");
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try { out.push(JSON.parse(trimmed)); } catch (_) { /* skip */ }
  }
  return out;
}

function appendPendingPhotos(queuePath, rows) {
  if (!rows.length) return;
  const payload = rows.map((r) => `${JSON.stringify(r)}\n`).join("");
  fs.appendFileSync(queuePath, payload, "utf8");
}

async function applyPhotoCaptionResult(db, {
  hotelId, city, cc, photo, caption,
}) {
  if (!caption) return 0;
  const detectedType = (caption.match(/PHOTO[_ ]TYPE:\s*([^\n\r]+)/i)?.[1] || photo.type || "other")
    .toLowerCase()
    .trim();
  const facts = parseStructuredCaption(caption);
  await db.from("v2_room_inventory").upsert({
    hotel_id: hotelId,
    city,
    country_code: cc,
    room_name: photo.roomName,
    room_type_id: photo.roomTypeId || null,
    photo_url: photo.url,
    photo_type: detectedType,
    source: "vision",
  }, { onConflict: "hotel_id,room_type_id,photo_url" });
  const stamp = new Date().toISOString();
  const factRows = facts.map((f) => ({
    hotel_id: hotelId,
    room_type_id: photo.roomTypeId || null,
    city,
    country_code: cc,
    room_name: photo.roomName,
    photo_url: photo.url,
    fact_key: f.fact_key,
    fact_value: f.fact_value,
    confidence: f.confidence,
    source: f.source || "vision",
    extractor_version: "v2-facts-1",
    updated_at: stamp,
  }));
  if (factRows.length) await upsertV2Facts(db, factRows);
  return 1;
}

async function fetchImagesForBatch(items, concurrency = BATCH_IMAGE_CONCURRENCY) {
  const slot = createSemaphore(concurrency);
  const ready = [];
  let skipped = 0;
  await Promise.all(items.map((meta) => slot(async () => {
    const img = await fetchImageB64(meta.photo_url);
    if (!img) {
      skipped++;
      return;
    }
    ready.push({
      key: meta.key,
      b64: img.b64,
      mime: img.mime,
      prompt: buildRoomCaptionPrompt({ type: meta.photo_type, roomName: meta.room_name }),
      meta,
    });
  })));
  return { ready, skipped };
}

async function ingestBatchChunk(db, displayCity, cc, chunkMeta, byKey) {
  const slot = createSemaphore(BATCH_INGEST_CONCURRENCY);
  const results = await Promise.all(chunkMeta.map((meta) => slot(async () => {
    const row = byKey.get(meta.key);
    const caption = row ? extractCaptionFromBatchLine(row) : null;
    const photo = {
      roomName: meta.room_name,
      roomTypeId: meta.room_type_id,
      url: meta.photo_url,
      type: meta.photo_type,
    };
    if (!caption) return { ingested: 0, failed: 1 };
    const n = await applyPhotoCaptionResult(db, {
      hotelId: meta.hotel_id,
      city: meta.city || displayCity,
      cc: meta.country_code || cc,
      photo,
      caption,
    });
    return { ingested: n, failed: 0 };
  })));
  return results.reduce(
    (acc, r) => ({ ingested: acc.ingested + r.ingested, failed: acc.failed + r.failed }),
    { ingested: 0, failed: 0 },
  );
}

function contiguousBatchOffset(pendingLen, chunkSize, ingestedChunks) {
  const totalChunks = Math.ceil(pendingLen / chunkSize);
  let offset = 0;
  for (let c = 1; c <= totalChunks; c++) {
    if (!ingestedChunks.has(c)) break;
    offset += Math.min(chunkSize, pendingLen - (c - 1) * chunkSize);
  }
  return offset;
}

function chunkMetaSlice(pending, chunkNum, chunkSize) {
  const offset = (chunkNum - 1) * chunkSize;
  return pending.slice(offset, offset + chunkSize);
}

async function pollUntilBatchDone(jobName, { pollMs, onPoll, expectedCount }) {
  for (;;) {
    const tick = await tryCompleteBatchJob(jobName, { expectedCount });
    if (tick.done) return tick;
    if (onPoll) onPoll(tick.state);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function processBatchChunk({
  db,
  displayCity,
  cc,
  pending,
  chunkNum,
  existingJobName,
  shared,
  writeProgress,
  queuePath,
}) {
  const chunkMeta = chunkMetaSlice(pending, chunkNum, BATCH_CHUNK_SIZE);
  const alreadyDone = await loadInventoriedPhotoKeys(
    db,
    displayCity,
    chunkMeta.map((m) => m.photo_url),
  );
  const todoMeta = chunkMeta.filter((m) => !alreadyDone.has(m.key));
  console.log(
    `[v2-batch] chunk ${chunkNum}: ${chunkMeta.length} photos, ${todoMeta.length} to caption…`,
  );

  if (!todoMeta.length) {
    await shared.lock(async () => {
      shared.ingestedChunks.add(chunkNum);
      shared.offset = contiguousBatchOffset(pending.length, BATCH_CHUNK_SIZE, shared.ingestedChunks);
      if (writeProgress) {
        await writeProgress(shared.progressPatch(queuePath, pending.length));
      }
    });
    return { ingested: 0, failed: 0, chunkNum };
  }

  let jobName = existingJobName;
  let skipped = 0;
  let submittedCount = 0;
  let submittedKeys = null;

  if (existingJobName) {
    try {
      const live = await getBatchJob(existingJobName);
      const liveState = batchState(live);
      if (isTerminalBatchState(liveState) && !isBatchSuccess(liveState)) {
        console.warn(`[v2-batch] stale job ${existingJobName} ended ${liveState} — submitting fresh`);
        jobName = null;
      }
    } catch {
      jobName = null;
    }
  }

  const onPoll = () => {
    if (writeProgress) {
      writeProgress(shared.progressPatch(queuePath, pending.length)).catch(() => {});
    }
  };

  if (!jobName) {
    const fetched = await fetchImagesForBatch(todoMeta);
    const ready = fetched.ready;
    skipped = fetched.skipped;
    if (skipped) console.warn(`[v2-batch] chunk ${chunkNum}: skipped ${skipped} images (fetch/size)`);
    if (!ready.length) {
      await shared.lock(async () => {
        shared.totalFailed += chunkMeta.length;
        shared.ingestedChunks.add(chunkNum);
        shared.offset = contiguousBatchOffset(pending.length, BATCH_CHUNK_SIZE, shared.ingestedChunks);
        shared.jobs.push({
          chunk: chunkNum,
          name: null,
          requested: chunkMeta.length,
          submitted: 0,
          ingested: 0,
          failed: chunkMeta.length,
          state: "ingested",
        });
        if (writeProgress) await writeProgress(shared.progressPatch(queuePath, pending.length));
      });
      return { ingested: 0, failed: chunkMeta.length, chunkNum };
    }

    submittedCount = ready.length;
    submittedKeys = new Set(ready.map((r) => r.key));

    await shared.lock(async () => {
      shared.jobs.push({
        chunk: chunkNum,
        name: null,
        requested: chunkMeta.length,
        submitted: ready.length,
        state: "submitting",
      });
      if (writeProgress) await writeProgress(shared.progressPatch(queuePath, pending.length));
    });

    const submitted = await submitBatchCaptionJob(ready, {
      displayName: `v2-${citySlug(displayCity)}-chunk-${chunkNum}`,
    });
    jobName = submitted.jobName;

    await shared.lock(async () => {
      const idx = shared.jobs.findIndex((j) => j.chunk === chunkNum && j.state === "submitting");
      const row = {
        chunk: chunkNum,
        name: jobName,
        requested: chunkMeta.length,
        submitted: submitted.submitted,
        state: "submitted",
      };
      if (idx >= 0) shared.jobs[idx] = row;
      else shared.jobs.push(row);
      if (writeProgress) await writeProgress(shared.progressPatch(queuePath, pending.length));
    });
  }

  const result = await pollUntilBatchDone(jobName, {
    pollMs: BATCH_POLL_MS,
    onPoll,
    expectedCount: submittedCount || undefined,
  });

  const metaForIngest = submittedKeys
    ? todoMeta.filter((m) => submittedKeys.has(m.key))
    : todoMeta;
  const { ingested, failed } = await ingestBatchChunk(
    db,
    displayCity,
    cc,
    metaForIngest,
    result.byKey,
  );
  const chunkFailed = failed + skipped + Math.max(0, todoMeta.length - ingested - failed);

  await shared.lock(async () => {
    shared.totalIngested += ingested;
    shared.totalFailed += chunkFailed;
    shared.ingestedChunks.add(chunkNum);
    shared.offset = contiguousBatchOffset(pending.length, BATCH_CHUNK_SIZE, shared.ingestedChunks);
    const ingestedJob = {
      chunk: chunkNum,
      name: jobName,
      requested: chunkMeta.length,
      submitted: existingJobName ? null : (shared.jobs.find((j) => j.chunk === chunkNum)?.submitted ?? null),
      ingested,
      failed: chunkFailed,
      state: "ingested",
    };
    const priorIdx = shared.jobs.findIndex((j) => j.chunk === chunkNum && (j.name === jobName || !j.name));
    if (priorIdx >= 0) shared.jobs[priorIdx] = { ...shared.jobs[priorIdx], ...ingestedJob };
    else shared.jobs.push(ingestedJob);
    if (writeProgress) await writeProgress(shared.progressPatch(queuePath, pending.length));
  });

  console.log(
    `[v2-batch] chunk ${chunkNum} done: ingested=${ingested} failed=${chunkFailed} ` +
    `total=${shared.totalIngested}/${pending.length} offset=${shared.offset}`,
  );
  return { ingested, failed: chunkFailed, chunkNum };
}

async function runBatchIngestPipeline(db, displayCity, cc, queuePath, progress, writeProgress) {
  const pending = readPendingQueue(queuePath);
  if (!pending.length) {
    console.log(`[v2-batch] no pending photos in ${queuePath}`);
    return { ingested: 0, failed: 0, chunks: 0 };
  }

  const savedChunkSize = progress?.batch_chunk_size;
  if (savedChunkSize && savedChunkSize !== BATCH_CHUNK_SIZE) {
    throw new Error(
      `[v2-batch] chunk size mismatch: progress=${savedChunkSize} env=${BATCH_CHUNK_SIZE} — ` +
      `set V2_BATCH_CHUNK_SIZE=${savedChunkSize} to resume`,
    );
  }

  const jobs = Array.isArray(progress?.batch_jobs) ? [...progress.batch_jobs] : [];
  const ingestedChunks = new Set(jobs.filter((j) => j.state === "ingested").map((j) => j.chunk));
  const submittedByChunk = new Map(
    jobs.filter((j) => j.state === "submitted" && j.name).map((j) => [j.chunk, j.name]),
  );
  const totalChunks = Math.ceil(pending.length / BATCH_CHUNK_SIZE);
  const pendingChunkNums = [];
  for (let c = 1; c <= totalChunks; c++) {
    if (!ingestedChunks.has(c)) pendingChunkNums.push(c);
  }

  const shared = {
    jobs,
    totalIngested: progress?.batch_ingested || 0,
    totalFailed: progress?.batch_failed || 0,
    ingestedChunks,
    offset: progress?.batch_offset || contiguousBatchOffset(pending.length, BATCH_CHUNK_SIZE, ingestedChunks),
    lock: createSemaphore(1),
    progressPatch(queuePath, total) {
      return {
        batch_phase: "batch",
        batch_queue_file: queuePath,
        batch_total: total,
        batch_offset: this.offset,
        batch_ingested: this.totalIngested,
        batch_failed: this.totalFailed,
        batch_jobs: this.jobs,
        batch_parallel: BATCH_PARALLEL,
        batch_chunk_size: BATCH_CHUNK_SIZE,
        photos_done: this.totalIngested,
      };
    },
  };

  console.log(
    `[v2-batch] ingest pipeline ${displayCity}: ${pending.length} queued, offset=${shared.offset} ` +
    `chunk=${BATCH_CHUNK_SIZE} parallel=${BATCH_PARALLEL} pending_chunks=${pendingChunkNums.length}`,
  );

  const resumeChunks = pendingChunkNums.filter((c) => submittedByChunk.has(c));
  const freshChunks = pendingChunkNums.filter((c) => !submittedByChunk.has(c));
  const workQueue = [...resumeChunks, ...freshChunks];
  let queueIdx = 0;

  async function batchWorker(workerId) {
    for (;;) {
      const idx = queueIdx++;
      if (idx >= workQueue.length) return;
      const chunkNum = workQueue[idx];
      try {
        await processBatchChunk({
          db,
          displayCity,
          cc,
          pending,
          chunkNum,
          existingJobName: submittedByChunk.get(chunkNum) || null,
          shared,
          writeProgress,
          queuePath,
        });
      } catch (e) {
        console.error(`[v2-batch] worker ${workerId} chunk ${chunkNum} failed: ${e.message}`);
        throw e;
      }
    }
  }

  const nWorkers = Math.min(BATCH_PARALLEL, Math.max(1, workQueue.length));
  await Promise.all(Array.from({ length: nWorkers }, (_, i) => batchWorker(i + 1)));

  return { ingested: shared.totalIngested, failed: shared.totalFailed, chunks: shared.jobs.length };
}

async function loadInventoriedPhotoKeys(db, city, photoUrls) {
  if (!photoUrls.length) return new Set();
  const keys = new Set();
  const chunk = 100;
  for (let i = 0; i < photoUrls.length; i += chunk) {
    const slice = photoUrls.slice(i, i + chunk);
    const { data } = await db
      .from("v2_room_inventory")
      .select("hotel_id, photo_url")
      .eq("city", city)
      .in("photo_url", slice);
    for (const row of data || []) {
      keys.add(photoBatchKey(String(row.hotel_id), row.photo_url));
    }
  }
  return keys;
}

// ── Hotel public-area photo classifier (lobby/pool/bar/...) ─────────────────
// Re-uses the indexer's caption rate-gate by sharing the _capWindow/_capCount
// variables. Returns the parsed { areas, visualStyle } object or
// { areas: [], visualStyle: null } on permanent failure.
async function geminiClassifyPublicPhotoInner(imageUrl, retries = 4) {
  if (!GEMINI_KEY) return { areas: [], visualStyle: null };
  try {
    const now = Date.now();
    if (now - _capWindow > 60000) { _capWindow = now; _capCount = 0; }
    if (_capCount >= CAPTION_RATE_PER_MIN) {
      const wait = 61000 - (now - _capWindow);
      await new Promise((r) => setTimeout(r, Math.max(500, wait)));
      _capWindow = Date.now();
      _capCount = 0;
    }
    _capCount++;

    const img = await fetchImageB64(imageUrl);
    if (!img) return { areas: [], visualStyle: null };
    const { b64, mime } = img;
    const prompt = buildHotelPublicClassifierPrompt({
      roomName: HOTEL_PUBLIC_ROOM_NAME,
      type:     "other",
    });

    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${GEMINI_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: prompt }] }],
          generationConfig: { maxOutputTokens: 64, temperature: 0 },
        }),
        signal: AbortSignal.timeout(20000),
      }
    );
    if (!r.ok) {
      if ((r.status === 429 || r.status === 503) && retries > 0) {
        const attempt = 5 - retries;
        const delay = Math.min(attempt * attempt * 3000, 60000);
        await new Promise((res) => setTimeout(res, delay));
        return geminiClassifyPublicPhotoInner(imageUrl, retries - 1);
      }
      return { areas: [], visualStyle: null };
    }

    const d   = await r.json();
    const txt = d?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
    return parseHotelPublicReply(txt);
  } catch (_err) {
    if (retries > 0) return geminiClassifyPublicPhotoInner(imageUrl, retries - 1);
    return { areas: [], visualStyle: null };
  }
}

async function geminiClassifyPublicPhoto(imageUrl, retries = 4) {
  return _photoGeminiSlot(() => geminiClassifyPublicPhotoInner(imageUrl, retries));
}

/**
 * Classify up to HOTEL_PUBLIC_PHOTOS_PER_HOTEL hotel-public photos for the
 * given hotel and persist inventory + fact rows. Per-hotel best-effort: a
 * single Gemini failure does not abort hotel indexing.
 */
async function processHotelPublicPhotos(db, { hotelId, city, cc, hotelPhotoUrls }) {
  const urls = (hotelPhotoUrls || []).slice(0, HOTEL_PUBLIC_PHOTOS_PER_HOTEL);
  if (!urls.length) return 0;
  let processed = 0;
  await Promise.all(urls.map(async (url) => {
    const { areas, visualStyle } = await geminiClassifyPublicPhoto(url);
    const stamp = new Date().toISOString();
    const dominantArea = areas.length > 0 ? areas[0].replace(/^area_/, "") : "other";

    await db.from("v2_room_inventory").upsert({
      hotel_id:        hotelId,
      city,
      country_code:    cc,
      room_name:       HOTEL_PUBLIC_ROOM_NAME,
      room_type_id:    HOTEL_PUBLIC_ROOM_TYPE_ID,
      photo_url:       url,
      photo_type:      dominantArea,
      caption:         null,
      feature_summary: null,
      source:          "hotel_public_classifier",
    }, { onConflict: "hotel_id,room_type_id,photo_url" });

    const factRows = [];
    for (const areaKey of AREA_FACT_KEYS) {
      factRows.push({
        hotel_id:          hotelId,
        room_type_id:      HOTEL_PUBLIC_ROOM_TYPE_ID,
        city,
        country_code:      cc,
        room_name:         HOTEL_PUBLIC_ROOM_NAME,
        photo_url:         url,
        fact_key:          areaKey,
        fact_value:        areas.includes(areaKey) ? 1 : 0,
        confidence:        0.85,
        source:            "hotel_public_classifier",
        extractor_version: HOTEL_PUBLIC_EXTRACTOR_VERSION,
        updated_at:        stamp,
      });
    }
    if (visualStyle) {
      for (const styleKey of VISUAL_STYLE_FACT_KEYS) {
        factRows.push({
          hotel_id:          hotelId,
          room_type_id:      HOTEL_PUBLIC_ROOM_TYPE_ID,
          city,
          country_code:      cc,
          room_name:         HOTEL_PUBLIC_ROOM_NAME,
          photo_url:         url,
          fact_key:          styleKey,
          fact_value:        styleKey === visualStyle ? 1 : 0,
          confidence:        0.85,
          source:            "hotel_public_classifier",
          extractor_version: HOTEL_PUBLIC_EXTRACTOR_VERSION,
          updated_at:        stamp,
        });
      }
    }
    if (factRows.length) await upsertV2Facts(db, factRows);
    processed++;
  }));
  return processed;
}

async function clearCityV2Data(db, city) {
  await db.from("v2_room_feature_facts").delete().eq("city", city);
  await db.from("v2_room_inventory").delete().eq("city", city);
  await db.from("v2_room_types_index").delete().eq("city", city);
  await db.from("v2_hotels_cache").delete().eq("city", city);
  const queuePath = getBatchQueuePath(city);
  if (fs.existsSync(queuePath)) fs.unlinkSync(queuePath);
}

async function writeIndexProgress(db, city, progress) {
  const patch = {
    hotel_count: progress.indexed_in_cache ?? 0,
    photo_count: progress.photos_done ?? null,
    index_progress: progress,
    updated_at: new Date().toISOString(),
  };
  if (patch.photo_count == null) delete patch.photo_count;
  const { error } = await db.from("v2_indexed_cities").update(patch).eq("city", city);
  if (error) console.warn(`[v2-index] progress update failed: ${error.message}`);
}

/** Rebuild v2_room_types_index so /api/vsearch Phase A sees newly indexed hotels. */
async function rebuildV2RoomTypesIndex(db, city, { label = "final" } = {}) {
  console.log(`[v2-index] rebuilding v2_room_types_index for "${city}" (${label})…`);
  try {
    const { data: rebuildCount, error: rebuildErr } = await db.rpc(
      "rebuild_v2_room_types_index_city",
      { p_city: city },
    );
    if (rebuildErr) {
      console.error("[v2-index] rebuild index error:", rebuildErr.message);
      return false;
    }
    console.log(`[v2-index] rebuilt ${rebuildCount} room types in v2_room_types_index (${label})`);
    return true;
  } catch (rebuildEx) {
    console.error("[v2-index] rebuild index exception:", rebuildEx.message);
    return false;
  }
}

/**
 * Index one catalog hotel. Returns photos added; indexed=false when quality-filtered or detail fetch failed.
 * When captionMode=batch, queues photos to pending.jsonl instead of calling Gemini sync.
 */
async function processOneHotel(db, {
  hotel, city, cc, minRoomPhotos: minRoomPhotosArg = 2, geoQuality = null,
  captionMode = CAPTION_MODE, queuePath = null,
}) {
  const hotelId = String(hotel.id || hotel.hotelId);
  const detailRes = await liteGet(`/data/hotel?hotelId=${hotelId}`);
  if (!detailRes.ok) return { indexed: false, photosAdded: 0, skippedQuality: false };

  const detail = detailRes.data?.data || {};
  const minRoomPhotos = Math.max(1, Number(minRoomPhotosArg) || 2);
  if (!passesRoomQuality(detail, minRoomPhotos, geoQuality)) {
    return { indexed: false, photosAdded: 0, skippedQuality: true };
  }

  const mainPhoto = detail.main_photo || detail.mainPhoto || "";
  const hotelPhotos = (detail.hotelImages || [])
    .map((p) => p?.urlHd || p?.url || "")
    .filter(Boolean)
    .filter((u) => u !== mainPhoto)
    .slice(0, 8);

  const HOSTEL_RE = /\b(hostel|dormitory|dorm|bunk bed)\b/i;
  const VILLA_RE = /\bvilla\b/i;
  const VACHOME_RE = /\b(vacation home|vacation rental|house)\b/i;
  const ANY_RENTAL_RE = /\b(apartment|vacation home|vacation rental|house|villa|hostel|dormitory|dorm|bunk bed)\b/i;

  let property_type = "hotel";
  const liteApiType = detail.propertyType || detail.accommodationType || null;
  if (liteApiType) {
    const lt = liteApiType.toLowerCase();
    if (HOSTEL_RE.test(lt)) property_type = "hostel";
    else if (/\bvilla\b/.test(lt)) property_type = "villa";
    else if (/vacation home|vacation rental|house/.test(lt)) property_type = "vacation_home";
    else if (/apartment|rental/.test(lt)) property_type = "apartment";
  } else {
    const rooms = detail.rooms || [];
    if (rooms.length > 0) {
      const names = rooms.map((r) => r.roomName || r.name || "");
      if (names.some((n) => HOSTEL_RE.test(n))) property_type = "hostel";
      else {
        const rentalCount = names.filter((n) => ANY_RENTAL_RE.test(n)).length;
        if (rentalCount === rooms.length) {
          if (names.some((n) => VILLA_RE.test(n))) property_type = "villa";
          else if (names.some((n) => VACHOME_RE.test(n))) property_type = "vacation_home";
          else property_type = "apartment";
        }
      }
    }
  }

  await db.from("v2_hotels_cache").upsert({
    hotel_id: hotelId,
    city,
    country_code: cc,
    hotel_photos: hotelPhotos,
    lat: detail.location?.latitude ?? detail.lat ?? null,
    lng: detail.location?.longitude ?? detail.lng ?? null,
    property_type,
    cached_at: new Date().toISOString(),
  }, { onConflict: "hotel_id" });

  const chosen = [];
  for (const room of detail.rooms || []) {
    const roomName = room.roomName || room.name || "Room";
    const roomTypeId = room.id || room.roomId || room.roomTypeId || null;
    const seenInRoom = new Set();
    let roomPhotoCount = 0;
    for (const p of room.photos || []) {
      if (roomPhotoCount >= MAX_PHOTOS_PER_ROOM) break;
      const url = p.url || p.hd_url || "";
      if (!url || seenInRoom.has(url)) continue;
      seenInRoom.add(url);
      chosen.push({ roomName, roomTypeId, url, type: classifyPhoto(p, roomName) });
      roomPhotoCount++;
    }
  }

  if (captionMode === "batch") {
    if (!queuePath) throw new Error("batch caption mode requires queuePath");
    const pendingRows = chosen.map((photo) => ({
      key: photoBatchKey(hotelId, photo.url),
      hotel_id: hotelId,
      city,
      country_code: cc,
      room_name: photo.roomName,
      room_type_id: photo.roomTypeId || null,
      photo_url: photo.url,
      photo_type: photo.type,
    }));
    appendPendingPhotos(queuePath, pendingRows);
    return { indexed: true, photosAdded: 0, photosQueued: pendingRows.length, skippedQuality: false };
  }

  const captionCache = new Map();
  const getCaptionFor = (photo) => {
    const existing = captionCache.get(photo.url);
    if (existing) return existing;
    const p = (async () => {
      const cap = await geminiCaption(photo.url, { type: photo.type, roomName: photo.roomName });
      const detectedType = (cap?.match(/PHOTO[_ ]TYPE:\s*([^\n\r]+)/i)?.[1] || photo.type || "other").toLowerCase().trim();
      const facts = parseStructuredCaption(cap);
      return { caption: cap, detectedType, facts };
    })();
    captionCache.set(photo.url, p);
    return p;
  };

  let photosAdded = 0;
  const allFactRows = [];
  await Promise.all(chosen.map(async (photo) => {
    const { detectedType, facts } = await getCaptionFor(photo);
    await db.from("v2_room_inventory").upsert({
      hotel_id: hotelId, city, country_code: cc, room_name: photo.roomName,
      room_type_id: photo.roomTypeId || null, photo_url: photo.url, photo_type: detectedType, source: "vision",
    }, { onConflict: "hotel_id,room_type_id,photo_url" });
    const stamp = new Date().toISOString();
    for (const f of facts) {
      allFactRows.push({
        hotel_id: hotelId,
        room_type_id: photo.roomTypeId || null,
        city,
        country_code: cc,
        room_name: photo.roomName,
        photo_url: photo.url,
        fact_key: f.fact_key,
        fact_value: f.fact_value,
        confidence: f.confidence,
        source: f.source || "vision",
        extractor_version: "v2-facts-1",
        updated_at: stamp,
      });
    }
    photosAdded++;
  }));
  if (allFactRows.length) await upsertV2Facts(db, allFactRows);

  if (!SKIP_HOTEL_PUBLIC) {
    try {
      photosAdded += await processHotelPublicPhotos(db, { hotelId, city, cc, hotelPhotoUrls: hotelPhotos });
    } catch (e) {
      console.warn(`[v2-index] hotel-public classify failed for ${hotelId}: ${e.message}`);
    }
  }

  return { indexed: true, photosAdded, skippedQuality: false };
}

const LITEAPI_PAGE_SIZE = 1000;

async function fetchOneCityCatalogPage(cityName, cc, offset, pageSize) {
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  if (cc) {
    params.set("countryCode", cc);
    params.set("cityName", cityName);
  } else {
    params.set("city", cityName);
  }
  let hotelsRes = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    hotelsRes = await liteGet(`/data/hotels?${params}`);
    if (hotelsRes.ok) break;
    const wait = Math.min(15000, 2000 * (attempt + 1));
    console.warn(
      `[v2-index] catalog ${cityName} offset=${offset} attempt ${attempt + 1} failed (${hotelsRes.status}) — retry in ${wait}ms`,
    );
    await new Promise((r) => setTimeout(r, wait));
  }
  if (!hotelsRes?.ok) throw new Error(`LiteAPI /data/hotels failed ${hotelsRes?.status} for ${cityName} at offset ${offset}`);
  return hotelsRes.data?.data || [];
}

/**
 * Merge primary + satellite LiteAPI city lists (deduped by hotel id).
 * @param {import('./city-registry').CityConfig & object} cityCfg
 */
async function fetchMergedLiteapiCatalog(cityCfg, opts = {}) {
  const cc = cityCfg.countryCode;
  const catalogLimit = Math.max(1000, Number(opts.catalogLimit) || 50000);
  const minQueueSize = Math.max(0, Number(opts.minQueueSize) || 0);
  const fullScan = opts.fullScan === true;
  const cityNames = listLiteapiCatalogCities(cityCfg);
  const primary = cityCfg.liteapiCityName || cityCfg.displayName;
  const byId = new Map();
  let skippedStarFilter = 0;
  let catalogScanned = 0;

  for (const cityName of cityNames) {
    const isPrimary = cityName === primary;
    let offset = 0;
    const cityScanLimit = isPrimary ? catalogLimit : Math.min(catalogLimit, 5000);
    while (offset < cityScanLimit) {
      const pageSize = Math.min(LITEAPI_PAGE_SIZE, cityScanLimit - offset);
      const page = await fetchOneCityCatalogPage(cityName, cc, offset, pageSize);
      if (!page.length) break;
      for (const h of page) {
        catalogScanned++;
        if (passesCatalogFilter(h, cityCfg)) {
          if (!byId.has(h.id)) byId.set(h.id, h);
        } else {
          skippedStarFilter++;
        }
      }
      offset += page.length;
      if (page.length < pageSize) break;
      if (!fullScan && isPrimary && minQueueSize > 0 && byId.size >= minQueueSize) {
        console.log(
          `[v2-index] catalog scan early stop: queue=${byId.size} >= minQueueSize=${minQueueSize} at ${cityName} offset=${offset}`,
        );
        break;
      }
    }
    if (cityName !== primary) {
      console.log(`[v2-index] satellite catalog ${cityName}: merged total=${byId.size}`);
    }
  }

  return { hotels: [...byId.values()], skippedStarFilter, catalogScanned };
}

/** Walk LiteAPI catalog (primary + satellites), apply star filter, sort best-first. */
async function fetchAndSortCatalog(liteapiCity, cc, catalogLimit, cityCfg, opts = {}) {
  const { hotels, skippedStarFilter, catalogScanned } = await fetchMergedLiteapiCatalog(cityCfg, {
    catalogLimit,
    minQueueSize: opts.minQueueSize || 0,
    fullScan: false,
  });
  hotels.sort((a, b) => {
    const sa = Number(a.stars ?? a.starRating ?? 0);
    const sb = Number(b.stars ?? b.starRating ?? 0);
    if (sb !== sa) return sb - sa;
    return Number(b.rating ?? b.guestRating ?? 0) - Number(a.rating ?? a.guestRating ?? 0);
  });
  return { hotels, skippedStarFilter, catalogScanned };
}

/**
 * @param {string} city
 * @param {number} [limit] — max LiteAPI catalog rows to scan when building sorted queue
 * @param {boolean} [forceRebuild]
 * @param {{ indexCapOverride?: number }} [opts]
 */
async function reindexCityV2(city, limit = 200, forceRebuild = true, opts = {}) {
  if (!LITEAPI_KEY || !SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing required env vars");
  const cityCfg = resolveCityConfig(city);
  const displayCity = cityCfg.displayName;
  const liteapiCity = cityCfg.liteapiCityName;
  const cc = cityCfg.countryCode;
  const indexCap = Math.max(
    0,
    Number(opts.indexCapOverride ?? process.env.V2_INDEX_CAP ?? cityCfg.indexCap) || 0,
  );
  const minRoomPhotos = cityCfg.minRoomPhotos;
  const isBatch = CAPTION_MODE === "batch";
  const batchQueuePath = isBatch ? getBatchQueuePath(displayCity) : null;

  const db = getDb();
  const started = new Date().toISOString();
  let resumeProgress = null;
  const existing = new Set();

  if (!forceRebuild) {
    const { data: row } = await db
      .from("v2_indexed_cities")
      .select("index_progress, photo_count")
      .eq("city", displayCity)
      .maybeSingle();
    resumeProgress = row?.index_progress || null;
    const { data: existingRows } = await db
      .from("v2_hotels_cache")
      .select("hotel_id")
      .eq("city", displayCity);
    for (const r of existingRows || []) existing.add(String(r.hotel_id));
  }

  const resumeHotelCount = resumeProgress?.indexed_in_cache ?? existing.size;

  await db.from("v2_indexed_cities").upsert({
    city: displayCity,
    country_code: cc,
    status: "indexing",
    hotel_count: resumeHotelCount,
    photo_count: resumeProgress?.photos_done ?? undefined,
    started_at: forceRebuild ? started : undefined,
    updated_at: started,
    last_error: null,
    index_progress: resumeProgress,
  }, { onConflict: "city" });

  if (forceRebuild) {
    await clearCityV2Data(db, displayCity);
    resumeProgress = null;
    existing.clear();
  }

  const minQueueSize = indexCap > 0 ? indexCap + Math.max(50, Math.floor(indexCap * 0.25)) : 0;
  console.log(
    `[v2-index] building sorted catalog for ${displayCity} (liteapi=${liteapiCity}, scan_limit=${limit}` +
    `${minQueueSize ? `, min_queue=${minQueueSize}` : ""})…`,
  );
  const { hotels: sortedHotels, skippedStarFilter: skippedStarBuilt } = await fetchAndSortCatalog(
    liteapiCity, cc, limit, cityCfg, { minQueueSize },
  );
  let queueOffset = forceRebuild ? 0 : (resumeProgress?.queue_offset || 0);
  let catalogScanned = resumeProgress?.catalog_scanned || 0;
  let hotelsSkippedQuality = resumeProgress?.skipped_quality || 0;
  let hotelsSkippedExisting = resumeProgress?.skipped_existing || 0;
  let hotelsSkippedStarFilter = resumeProgress?.skipped_star_filter ?? skippedStarBuilt;
  let hotelsFailed = resumeProgress?.hotels_failed || 0;
  let photosDone = resumeProgress?.photos_done || 0;
  let photosQueued = resumeProgress?.photos_queued || 0;
  let stoppedAtCap = false;
  let lastHeartbeat = Date.now();
  const HEARTBEAT_MS = Math.max(60_000, Number(process.env.V2_PROGRESS_HEARTBEAT_MS) || 180_000);
  const REBUILD_SEARCH_EVERY = Math.max(
    10,
    Number(process.env.V2_REBUILD_SEARCH_EVERY) || 50,
  );
  let lastSearchRebuildCount = resumeProgress?.indexed_in_cache ?? existing.size;

  const snapshotProgress = (extra = {}) => ({
    queue_offset: queueOffset,
    queue_total: sortedHotels.length,
    catalog_limit: limit,
    index_cap: indexCap,
    indexed_in_cache: existing.size,
    skipped_quality: hotelsSkippedQuality,
    skipped_existing: hotelsSkippedExisting,
    skipped_star_filter: hotelsSkippedStarFilter,
    hotels_failed: hotelsFailed,
    photos_done: photosDone,
    photos_queued: photosQueued,
    catalog_scanned: catalogScanned,
    stopped_at_cap: stoppedAtCap,
    caption_mode: isBatch ? "batch" : "sync",
    ...(isBatch ? {
      batch_phase: extra.batch_phase || resumeProgress?.batch_phase || "collect",
      batch_queue_file: batchQueuePath,
      batch_total: extra.batch_total ?? resumeProgress?.batch_total ?? photosQueued,
      batch_offset: extra.batch_offset ?? resumeProgress?.batch_offset ?? 0,
      batch_ingested: extra.batch_ingested ?? resumeProgress?.batch_ingested ?? 0,
      batch_failed: extra.batch_failed ?? resumeProgress?.batch_failed ?? 0,
      batch_jobs: extra.batch_jobs ?? resumeProgress?.batch_jobs ?? [],
    } : {}),
    quality_policy: {
      minStars: cityCfg.minStars,
      minGuestRating: cityCfg.minGuestRating,
      minRoomPhotos,
      indexCap,
    },
    ...extra,
  });

  const hotelConcurrency = indexCap > 0 ? 1 : HOTEL_CONCURRENCY;

  console.log(
    `[v2-index] ${displayCity}: scan_limit=${limit} queue=${sortedHotels.length} ` +
    `index_cap=${indexCap || "none"} min_stars=${cityCfg.minStars} ` +
    `batch=${BATCH_SIZE} hotel_conc=${hotelConcurrency}${indexCap > 0 && HOTEL_CONCURRENCY > 1 ? `(cap-serialized from ${HOTEL_CONCURRENCY})` : ""} max_inflight_photos=${MAX_INFLIGHT_PHOTOS} ` +
    `caption_mode=${isBatch ? "batch" : "sync"}${isBatch ? ` chunk=${BATCH_CHUNK_SIZE} parallel=${BATCH_PARALLEL}` : ""} ` +
    `skip_hotel_public=${SKIP_HOTEL_PUBLIC} skip_star_filter=${hotelsSkippedStarFilter} ` +
    `resume_queue_offset=${queueOffset} indexed_cache=${existing.size}`
  );

  const skipCollect = isBatch
    && resumeProgress?.batch_phase === "batch"
    && queueOffset >= sortedHotels.length;

  if (skipCollect) {
    console.log(`[v2-batch] collect complete — resuming batch ingest from offset ${resumeProgress?.batch_offset || 0}`);
  }

  if (!skipCollect) {
  while (queueOffset < sortedHotels.length) {
    if (indexCap > 0 && existing.size >= indexCap) {
      stoppedAtCap = true;
      break;
    }

    const slice = [];
    while (slice.length < hotelConcurrency && queueOffset < sortedHotels.length) {
      if (indexCap > 0 && existing.size >= indexCap) {
        stoppedAtCap = true;
        break;
      }
      slice.push(sortedHotels[queueOffset++]);
    }
    if (!slice.length) break;

    await Promise.all(slice.map(async (hotel) => {
      catalogScanned++;
      const hotelId = String(hotel.id || hotel.hotelId);
      if (existing.has(hotelId)) {
        hotelsSkippedExisting++;
        return;
      }
      try {
        const result = await processOneHotel(db, {
          hotel,
          city: displayCity,
          cc,
          minRoomPhotos,
          captionMode: isBatch ? "batch" : "sync",
          queuePath: batchQueuePath,
        });
        if (result.skippedQuality) hotelsSkippedQuality++;
        else if (result.indexed) {
          existing.add(hotelId);
          photosDone += result.photosAdded || 0;
          photosQueued += result.photosQueued || 0;
        }
      } catch (e) {
        hotelsFailed++;
        console.warn(`[v2-index] hotel ${hotelId} failed: ${e.message}`);
      }
    }));

    const now = Date.now();
    if (catalogScanned % PROGRESS_EVERY_HOTELS === 0 || now - lastHeartbeat >= HEARTBEAT_MS) {
      lastHeartbeat = now;
      await writeIndexProgress(db, displayCity, snapshotProgress());
      if (existing.size - lastSearchRebuildCount >= REBUILD_SEARCH_EVERY) {
        const ok = await rebuildV2RoomTypesIndex(db, displayCity, {
          label: `incremental @ ${existing.size} hotels`,
        });
        if (ok) lastSearchRebuildCount = existing.size;
      }
      console.log(
        `[v2-index] progress ${displayCity}: queue=${queueOffset}/${sortedHotels.length} ` +
        `indexed=${existing.size}${indexCap ? `/${indexCap}` : ""} ` +
        `skip_star=${hotelsSkippedStarFilter} skip_quality=${hotelsSkippedQuality} ` +
        `skip_existing=${hotelsSkippedExisting} failed=${hotelsFailed}`
      );
    }
  }
  } // end collect loop

  if (isBatch) {
    const pendingCount = readPendingQueue(batchQueuePath).length;
    photosQueued = pendingCount;
    await writeIndexProgress(db, displayCity, snapshotProgress({
      batch_phase: "batch",
      batch_total: pendingCount,
      photos_queued: pendingCount,
    }));
    console.log(
      `[v2-batch] collect done ${displayCity}: ${existing.size} hotels, ${pendingCount} photos queued → starting batch ingest`,
    );

    const batchResult = await runBatchIngestPipeline(
      db,
      displayCity,
      cc,
      batchQueuePath,
      resumeProgress?.batch_phase === "batch" ? resumeProgress : { batch_offset: 0 },
      async (patch) => {
        await writeIndexProgress(db, displayCity, snapshotProgress(patch));
      },
    );
    photosDone = batchResult.ingested;
    console.log(
      `[v2-batch] ingest complete ${displayCity}: ingested=${batchResult.ingested} failed=${batchResult.failed} chunks=${batchResult.chunks}`,
    );
  }

  if (!stoppedAtCap && indexCap > 0 && existing.size >= indexCap) stoppedAtCap = true;

  await writeIndexProgress(db, displayCity, snapshotProgress());

  const hotelsDone = catalogScanned;
  console.log(
    `[v2-index] catalog pass done ${displayCity}: queue_processed=${catalogScanned}/${sortedHotels.length} ` +
    `indexed=${existing.size} stopped_at_cap=${stoppedAtCap} ` +
    `skipped_star=${hotelsSkippedStarFilter} skipped_quality=${hotelsSkippedQuality} ` +
    `failed=${hotelsFailed} photos=${photosDone}`
  );

  // Use a fresh client for all final steps — the long-lived `db` connection often expires
  // after multi-hour runs, causing silent failures on status updates and the index rebuild.
  const dbFinal = getDb();

  const [{ count: totalHotels }, { count: totalPhotos }] = await Promise.all([
    dbFinal.from("v2_hotels_cache").select("*", { count: "exact", head: true }).eq("city", displayCity),
    dbFinal.from("v2_room_inventory").select("*", { count: "exact", head: true }).eq("city", displayCity),
  ]);
  await dbFinal.from("v2_indexed_cities").update({
    status: "complete",
    hotel_count: totalHotels || 0,
    photo_count: totalPhotos || 0,
    completed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    last_error: null,
    index_progress: null,
  }).eq("city", displayCity);

  // Copy hotel spatial data to hotels_cache so neighbourhood RPC (get_primary_nbhds_for_hotels)
  // can assign hotels to neighbourhoods. Only copies hotel_id + coords — no LiteAPI content.
  try {
    const { data: v2Hotels } = await dbFinal.from("v2_hotels_cache")
      .select("hotel_id, city, country_code, lat, lng")
      .eq("city", displayCity)
      .not("lat", "is", null);
    if (v2Hotels?.length) {
      const rows = v2Hotels.map(h => ({ hotel_id: h.hotel_id, city: h.city, country_code: h.country_code, lat: h.lat, lng: h.lng }));
      const { error: cpErr } = await dbFinal.from("hotels_cache").upsert(rows, { onConflict: "hotel_id" });
      if (cpErr) console.error("[v2-index] hotels_cache copy error:", cpErr.message);
      else console.log(`[v2-index] copied ${rows.length} hotels to hotels_cache for neighbourhood matching`);
    }
  } catch (cpEx) {
    console.error("[v2-index] hotels_cache copy exception:", cpEx.message);
  }

  // Auto-rebuild v2_room_types_index (pre-aggregated per-room facts for fast Phase A search).
  await rebuildV2RoomTypesIndex(dbFinal, displayCity, { label: "final" });
  const { count: indexCount } = await dbFinal
    .from("v2_room_types_index")
    .select("*", { count: "exact", head: true })
    .eq("city", displayCity);
  console.log(`[v2-index] v2_room_types_index now has ${indexCount} rows for ${displayCity}`);
  if (!indexCount) console.error("[v2-index] WARNING: index count is 0 after rebuild — manual rebuild may be needed");

  console.log(
    `[v2-index] done: ${hotelsDone} processed, ${hotelsSkippedQuality} skipped (quality filter), ` +
    `${photosDone} photos captioned`
  );
  return {
    city: displayCity,
    hotelsDone,
    hotelsSkippedQuality,
    hotelsSkippedStarFilter,
    photosDone,
    stoppedAtCap,
    indexCap,
    totalHotels: totalHotels || 0,
    totalPhotos: totalPhotos || 0,
  };
}

/**
 * Post-cap geographic backfill — index hotels inside curated geoQuota zones
 * (e.g. Heathrow 3 mi from T5) without raising the global indexCap.
 */
async function geoBackfillCityV2(city, opts = {}) {
  if (!LITEAPI_KEY || !SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing required env vars");
  const cityCfg = resolveCityConfig(city);
  const displayCity = cityCfg.displayName;
  const cc = cityCfg.countryCode;
  const zones = listGeoQuotaFences(displayCity);
  if (!zones.length) {
    console.log(`[geo-backfill] ${displayCity}: no geoQuota fences configured`);
    return { city: displayCity, zones: [], totalIndexed: 0, totalPhotos: 0 };
  }

  const db = getDb();
  const { data: existingRows } = await db
    .from("v2_hotels_cache")
    .select("hotel_id")
    .eq("city", displayCity);
  const existing = new Set((existingRows || []).map((r) => String(r.hotel_id)));

  console.log(`[geo-backfill] ${displayCity}: loading merged catalog (full scan)…`);
  const { hotels: catalog, catalogScanned } = await fetchMergedLiteapiCatalog(cityCfg, { fullScan: true });
  console.log(`[geo-backfill] catalog=${catalog.length} rows scanned=${catalogScanned} already_indexed=${existing.size}`);

  const zoneResults = [];
  let totalIndexed = 0;
  let totalPhotos = 0;
  let totalSkippedQuality = 0;

  for (const zone of zones) {
    const quota = Math.max(1, Number(opts.quotaOverride ?? zone.geoQuota) || 50);
    const candidates = catalog.filter((h) => {
      const id = String(h.id);
      if (existing.has(id)) return false;
      if (!passesCatalogFilter(h, cityCfg)) return false;
      const { lat, lng } = hotelListLatLng(h);
      return isInGeoZone(lat, lng, zone);
    });
    candidates.sort(
      (a, b) => Number(b.rating ?? b.guestRating ?? 0) - Number(a.rating ?? a.guestRating ?? 0)
        || Number(b.stars ?? b.starRating ?? 0) - Number(a.stars ?? a.starRating ?? 0),
    );

    console.log(
      `[geo-backfill] ${zone.hoodName}: candidates=${candidates.length} quota=${quota} ` +
      `(radius=${zone.geoRadiusMi}mi from ${zone.geoAnchor.lat},${zone.geoAnchor.lng})`,
    );

    let indexed = 0;
    let skippedQuality = 0;
    let photosAdded = 0;
    const geoQuality = zone.airportQuality
      ? {
        geoAnchor: zone.geoAnchor,
        geoRadiusMi: zone.geoRadiusMi,
        minHotelImages: zone.minHotelImages || 6,
      }
      : null;

    for (const hotel of candidates) {
      if (indexed >= quota) break;
      const result = await processOneHotel(db, {
        hotel,
        city: displayCity,
        cc,
        minRoomPhotos: cityCfg.minRoomPhotos,
        geoQuality,
      });
      if (result.indexed) {
        indexed++;
        photosAdded += result.photosAdded;
        existing.add(String(hotel.id));
        console.log(`[geo-backfill]   + ${hotel.id} ${(hotel.name || "").slice(0, 50)} (${result.photosAdded} photos)`);
      } else if (result.skippedQuality) {
        skippedQuality++;
      }
    }

    totalIndexed += indexed;
    totalPhotos += photosAdded;
    totalSkippedQuality += skippedQuality;
    zoneResults.push({
      hoodName: zone.hoodName,
      candidates: candidates.length,
      quota,
      indexed,
      skippedQuality,
      photosAdded,
    });
    console.log(`[geo-backfill] ${zone.hoodName}: indexed=${indexed}/${quota} skip_quality=${skippedQuality}`);
  }

  if (totalIndexed > 0) {
    await rebuildV2RoomTypesIndex(db, displayCity, { label: "geo-backfill" });
  }

  return {
    city: displayCity,
    zones: zoneResults,
    totalIndexed,
    totalPhotos,
    totalSkippedQuality,
  };
}

/** @type {Map<string, Promise<unknown>>} */
const _reindexJobs = new Map();

function isV2ReindexActive(city) {
  const cfg = resolveCityConfig(city);
  return _reindexJobs.has(cfg.displayName) || _reindexJobs.has(String(city || "").trim());
}

async function reindexCityV2Guarded(city, limit, forceRebuild, opts = {}) {
  const cfg = resolveCityConfig(city);
  const key = cfg.displayName;
  const inFlight = _reindexJobs.get(key);
  if (inFlight) {
    console.log(`[v2-index] ${key}: joined in-flight reindex`);
    return inFlight;
  }
  const job = reindexCityV2(city, limit, forceRebuild, opts)
    .catch(async (e) => {
      try {
        const db = getDb();
        await db.from("v2_indexed_cities").update({
          status: "failed",
          last_error: e.message,
          updated_at: new Date().toISOString(),
        }).eq("city", key);
      } catch (_) { /* ignore */ }
      throw e;
    })
    .finally(() => {
      _reindexJobs.delete(key);
    });
  _reindexJobs.set(key, job);
  return job;
}

module.exports = {
  reindexCityV2: reindexCityV2Guarded,
  isV2ReindexActive,
  _reindexJobs,
  fetchAndSortCatalog,
  fetchMergedLiteapiCatalog,
  geoBackfillCityV2,
  rebuildV2RoomTypesIndex,
};
