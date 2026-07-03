#!/usr/bin/env node
/**
 * Gemini Batch API client (REST) — 50% off vision captioning at async SLA.
 * https://ai.google.dev/gemini-api/docs/batch-api
 */

const BATCH_MODEL = process.env.V2_BATCH_MODEL || "gemini-2.5-flash-lite";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

const TERMINAL_STATES = new Set([
  "JOB_STATE_SUCCEEDED",
  "JOB_STATE_FAILED",
  "JOB_STATE_CANCELLED",
  "JOB_STATE_EXPIRED",
  "BATCH_STATE_SUCCEEDED",
  "BATCH_STATE_FAILED",
  "BATCH_STATE_CANCELLED",
  "BATCH_STATE_EXPIRED",
]);

function normalizeBatchState(state) {
  if (!state) return "";
  return String(state).replace(/^BATCH_STATE_/, "JOB_STATE_");
}

function isTerminalBatchState(state) {
  const s = String(state || "");
  return TERMINAL_STATES.has(s) || TERMINAL_STATES.has(normalizeBatchState(s));
}

function isBatchSuccess(state) {
  const s = String(state || "");
  return s === "JOB_STATE_SUCCEEDED" || s === "BATCH_STATE_SUCCEEDED";
}

function getApiKey() {
  const key = process.env.GEMINI_KEY || "";
  if (!key) throw new Error("Missing GEMINI_KEY");
  return key;
}

function batchState(job) {
  return job?.metadata?.state || job?.state?.name || job?.state || "";
}

function responsesFileName(job) {
  return job?.response?.responsesFile
    || job?.dest?.fileName
    || job?.dest?.file_name
    || null;
}

function buildBatchRequestLine(key, { b64, mime }, prompt) {
  return {
    key,
    request: {
      contents: [{
        parts: [
          { inline_data: { mime_type: mime, data: b64 } },
          { text: prompt },
        ],
        role: "user",
      }],
      generationConfig: { maxOutputTokens: 700, temperature: 0.1 },
    },
  };
}

function extractCaptionFromBatchLine(line) {
  if (line?.error) return null;
  const resp = line?.response;
  if (!resp) return null;
  const text = resp?.candidates?.[0]?.content?.parts?.[0]?.text
    || resp?.text
    || null;
  return typeof text === "string" ? text.trim() || null : null;
}

async function uploadJsonlBuffer(buffer, displayName, apiKey = getApiKey()) {
  const numBytes = buffer.length;
  const startRes = await fetch(`${API_BASE.replace("/v1beta", "")}/upload/v1beta/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(numBytes),
      "X-Goog-Upload-Header-Content-Type": "application/jsonl",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
    signal: AbortSignal.timeout(120000),
  });
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`Batch file upload start failed ${startRes.status}: ${txt.slice(0, 200)}`);
  }
  const uploadUrl = startRes.headers.get("X-Goog-Upload-URL");
  if (!uploadUrl) throw new Error("Batch file upload missing X-Goog-Upload-URL");

  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(numBytes),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: buffer,
    signal: AbortSignal.timeout(300000),
  });
  if (!uploadRes.ok) {
    const txt = await uploadRes.text();
    throw new Error(`Batch file upload failed ${uploadRes.status}: ${txt.slice(0, 200)}`);
  }
  const fileInfo = await uploadRes.json();
  const name = fileInfo?.file?.name;
  if (!name) throw new Error("Batch file upload missing file.name");
  return name;
}

async function createBatchJob(inputFileName, displayName, apiKey = getApiKey()) {
  const url = `${API_BASE}/models/${BATCH_MODEL}:batchGenerateContent`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      batch: {
        display_name: displayName,
        input_config: { file_name: inputFileName },
      },
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`batchGenerateContent failed ${r.status}: ${txt.slice(0, 300)}`);
  }
  const job = await r.json();
  const name = job?.name;
  if (!name) throw new Error("batchGenerateContent missing job name");
  return job;
}

async function getBatchJob(jobName, apiKey = getApiKey()) {
  const r = await fetch(`${API_BASE}/${jobName}`, {
    headers: { "x-goog-api-key": apiKey, accept: "application/json" },
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`getBatchJob ${jobName} failed ${r.status}: ${txt.slice(0, 200)}`);
  }
  return r.json();
}

async function cancelBatchJob(jobName, apiKey = getApiKey()) {
  const r = await fetch(`${API_BASE}/${jobName}:cancel`, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`cancelBatchJob ${jobName} failed ${r.status}: ${txt.slice(0, 200)}`);
  }
  return r.json();
}

async function awaitBatchJobResults(jobName, {
  pollMs = 30000,
  onPoll = null,
  expectedCount = null,
} = {}) {
  const finished = await pollBatchJob(jobName, { pollMs, onPoll });
  return downloadBatchJobResults(finished, jobName, expectedCount);
}

async function downloadBatchJobResults(finished, jobName, expectedCount = null) {
  const state = batchState(finished);
  if (!isBatchSuccess(state)) {
    const err = finished?.error || finished?.metadata?.error || state;
    throw new Error(`Batch job ${jobName} ended ${state}: ${JSON.stringify(err).slice(0, 300)}`);
  }
  const resultFile = responsesFileName(finished);
  if (!resultFile) {
    throw new Error(`Batch job ${jobName} succeeded but no responses file`);
  }
  console.log(`[gemini-batch] downloading results ${resultFile}…`);
  const resultBuf = await downloadResponsesFile(resultFile);
  const byKey = parseResultJsonl(resultBuf);
  const expect = expectedCount ?? "?";
  console.log(`[gemini-batch] parsed ${byKey.size}/${expect} responses`);
  return { byKey, jobName, state, resultFile };
}

/** Submit only — returns jobName without polling. */
async function submitBatchCaptionJob(items, { displayName } = {}) {
  if (!items.length) throw new Error("submitBatchCaptionJob: empty items");
  const lines = items.map((it) => JSON.stringify(buildBatchRequestLine(it.key, { b64: it.b64, mime: it.mime }, it.prompt)));
  const buffer = Buffer.from(`${lines.join("\n")}\n`, "utf8");
  const inputFile = await uploadJsonlBuffer(buffer, displayName || `v2-caption-${items.length}`);
  console.log(`[gemini-batch] uploaded ${items.length} requests → ${inputFile}`);
  const created = await createBatchJob(inputFile, displayName || `v2-caption-${items.length}`);
  const jobName = created.name;
  console.log(`[gemini-batch] submitted ${jobName}`);
  return { jobName, submitted: items.length };
}

/** One poll tick — null if still running. */
async function tryCompleteBatchJob(jobName, { expectedCount = null } = {}) {
  const job = await getBatchJob(jobName);
  const state = batchState(job);
  if (!isTerminalBatchState(state)) return { done: false, state, jobName };
  const result = await downloadBatchJobResults(job, jobName, expectedCount);
  return { done: true, state, jobName, ...result };
}

async function pollBatchJob(jobName, {
  pollMs = 30000,
  logEvery = 1,
  onPoll = null,
} = {}) {
  let polls = 0;
  for (;;) {
    const job = await getBatchJob(jobName);
    const state = batchState(job);
    polls++;
    if (onPoll) onPoll(job, state, polls);
    else if (polls === 1 || polls % logEvery === 0) {
      console.log(`[gemini-batch] ${jobName} state=${state} (poll ${polls})`);
    }
    if (isTerminalBatchState(state)) return job;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function downloadResponsesFile(fileName, apiKey = getApiKey()) {
  const url = `https://generativelanguage.googleapis.com/download/v1beta/${fileName}:download?alt=media`;
  const r = await fetch(url, {
    headers: { "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(600000),
  });
  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`downloadResponsesFile failed ${r.status}: ${txt.slice(0, 200)}`);
  }
  return Buffer.from(await r.arrayBuffer());
}

function parseResultJsonl(bufferOrText) {
  const text = Buffer.isBuffer(bufferOrText) ? bufferOrText.toString("utf8") : bufferOrText;
  const byKey = new Map();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row?.key) byKey.set(row.key, row);
    } catch (_) {
      /* skip malformed lines */
    }
  }
  return byKey;
}

/**
 * Build JSONL buffer, upload, submit batch, poll, download results.
 * @param {Array<{key, b64, mime, prompt}>} items
 */
async function runBatchCaptionJob(items, {
  displayName,
  pollMs = 30000,
  onPoll = null,
  existingJobName = null,
} = {}) {
  if (!items.length && !existingJobName) return { byKey: new Map(), jobName: null, state: "EMPTY" };

  let jobName = existingJobName;
  if (!jobName) {
    const lines = items.map((it) => JSON.stringify(buildBatchRequestLine(it.key, { b64: it.b64, mime: it.mime }, it.prompt)));
    const buffer = Buffer.from(`${lines.join("\n")}\n`, "utf8");
    const inputFile = await uploadJsonlBuffer(buffer, displayName || `v2-caption-${items.length}`);
    console.log(`[gemini-batch] uploaded ${items.length} requests → ${inputFile}`);

    const created = await createBatchJob(inputFile, displayName || `v2-caption-${items.length}`);
    jobName = created.name;
    console.log(`[gemini-batch] submitted ${jobName}`);
  } else {
    console.log(`[gemini-batch] resuming in-flight job ${jobName}`);
  }

  return awaitBatchJobResults(jobName, {
    pollMs,
    onPoll,
    expectedCount: items.length || undefined,
  });
}

module.exports = {
  BATCH_MODEL,
  buildBatchRequestLine,
  extractCaptionFromBatchLine,
  uploadJsonlBuffer,
  createBatchJob,
  getBatchJob,
  cancelBatchJob,
  pollBatchJob,
  awaitBatchJobResults,
  downloadBatchJobResults,
  submitBatchCaptionJob,
  tryCompleteBatchJob,
  downloadResponsesFile,
  parseResultJsonl,
  runBatchCaptionJob,
  batchState,
  responsesFileName,
  isTerminalBatchState,
  isBatchSuccess,
};
