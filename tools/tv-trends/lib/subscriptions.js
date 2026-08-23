"use strict";

const crypto = require("crypto");

const PROVIDER_CATALOG = [
  { key: "netflix", name: "Netflix", suggestedCents: 1799 },
  { key: "max", name: "HBO Max", suggestedCents: 1699 },
  { key: "apple-tv", name: "Apple TV", suggestedCents: 1299 },
  { key: "prime-video", name: "Prime Video", suggestedCents: 1499 },
  { key: "disney-plus", name: "Disney Plus", suggestedCents: 1699 },
  { key: "paramount-plus", name: "Paramount Plus", suggestedCents: 1299 },
  { key: "hulu", name: "Hulu", suggestedCents: 1899 },
  { key: "peacock", name: "Peacock", suggestedCents: 1399 },
  { key: "starz", name: "Starz", suggestedCents: 1099 },
  { key: "amc-plus", name: "AMC+", suggestedCents: 999 },
  { key: "mgm-plus", name: "MGM+", suggestedCents: 699 },
  { key: "britbox", name: "BritBox", suggestedCents: 999 },
  { key: "showtime", name: "Showtime", suggestedCents: 1299 },
  { key: "youtube-tv", name: "YouTube TV", suggestedCents: 8299 },
  { key: "fubo", name: "fuboTV", suggestedCents: 7999 },
  { key: "crunchyroll", name: "Crunchyroll", suggestedCents: 1199 },
  { key: "other", name: "Other…", suggestedCents: 0 },
];

const BILLING_PATHS = new Set(["direct", "amazon", "apple", "other"]);
const CYCLES = new Set(["month", "year", "prepaid"]);
const STATUSES = new Set(["active", "cancel_pending", "cancelled"]);
const DEFAULT_REMIND_DAYS = [7, 1];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMPTY_DOC = {
  notifyEmail: "",
  subscriptions: [],
};

function parseNotifyEmails(...values) {
  const found = [];
  const seen = new Set();
  for (const value of values) {
    const parts = Array.isArray(value)
      ? value
      : String(value || "").split(/[,;\n]+/);
    for (const part of parts) {
      const email = String(part || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || seen.has(email)) continue;
      seen.add(email);
      found.push(email);
    }
  }
  return found.slice(0, 8);
}

function formatNotifyEmails(emails) {
  return parseNotifyEmails(emails).join(", ");
}

function todayISO(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseISODate(value) {
  const text = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

function toISODate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return todayISO(date);
}

function daysBetween(fromISO, toISO) {
  const from = parseISODate(fromISO);
  const to = parseISODate(toISO);
  if (!from || !to) return null;
  return Math.round((to.getTime() - from.getTime()) / 86400000);
}

function addCycle(iso, cycle) {
  const date = parseISODate(iso);
  if (!date) return null;
  if (cycle === "year") date.setFullYear(date.getFullYear() + 1);
  else date.setMonth(date.getMonth() + 1);
  return toISODate(date);
}

function catalogEntry(key) {
  return PROVIDER_CATALOG.find((row) => row.key === key) || null;
}

function normalizeRemindDays(value) {
  const list = Array.isArray(value)
    ? value
    : String(value || "")
        .split(/[,\s]+/)
        .filter(Boolean);
  const days = [...new Set(
    list
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 90)
  )].sort((a, b) => b - a);
  return days.length ? days : [...DEFAULT_REMIND_DAYS];
}

function normalizeLast4(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 4 ? digits : "";
}

function dollarsToCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

function centsToDollars(cents) {
  return (Number(cents) || 0) / 100;
}

function formatMoney(cents, currency = "USD") {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(centsToDollars(cents));
  } catch {
    return `$${(centsToDollars(cents)).toFixed(2)}`;
  }
}

function nextChargeDate(sub, today = todayISO()) {
  if (!sub || sub.status === "cancelled") return null;
  if (sub.cycle === "prepaid") return sub.expiresOn || null;
  if (!sub.startedAt) return null;
  if (sub.startedAt > today) return sub.startedAt;
  let cursor = sub.startedAt;
  for (let i = 0; i < 240; i += 1) {
    const next = addCycle(cursor, sub.cycle === "year" ? "year" : "month");
    if (!next) return null;
    if (next > today) return next;
    cursor = next;
  }
  return null;
}

function reminderDeadline(sub, today = todayISO()) {
  if (sub?.cancelBy) return sub.cancelBy;
  if (sub?.expiresOn) return sub.expiresOn;
  return nextChargeDate(sub, today);
}

function monthlyEquivalentCents(sub) {
  const amount = Number(sub?.amountCents) || 0;
  if (sub?.cycle === "year") return Math.round(amount / 12);
  if (sub?.cycle === "prepaid") {
    const months = daysBetween(sub.startedAt, sub.expiresOn);
    if (months != null && months > 0) {
      return Math.round(amount / Math.max(1, months / 30.4375));
    }
  }
  return amount;
}

function billingLabel(path) {
  if (path === "amazon") return "Amazon";
  if (path === "apple") return "Apple";
  if (path === "other") return "Other";
  return "Direct";
}

function urgency(daysLeft) {
  if (daysLeft == null) return null;
  if (daysLeft < 0) return "overdue";
  if (daysLeft === 0) return "today";
  if (daysLeft <= 3) return "soon";
  if (daysLeft <= 7) return "week";
  return null;
}

function decorateSubscription(sub, today = todayISO()) {
  const nextCharge = nextChargeDate(sub, today);
  const deadline = reminderDeadline(sub, today);
  const daysLeft = deadline ? daysBetween(today, deadline) : null;
  const catalog = catalogEntry(sub.providerKey);
  return {
    ...sub,
    displayName:
      sub.providerKey === "other"
        ? sub.customName || "Other"
        : catalog?.name || sub.customName || sub.providerKey,
    nextCharge,
    deadline,
    daysLeft,
    monthlyCents: monthlyEquivalentCents(sub),
    urgency: sub.status === "cancelled" ? null : urgency(daysLeft),
  };
}

function newId() {
  return crypto.randomUUID();
}

function normalizeSubscription(raw, { keepId = true } = {}) {
  const row = raw && typeof raw === "object" ? raw : {};
  const providerKey = PROVIDER_CATALOG.some((p) => p.key === row.providerKey)
    ? row.providerKey
    : "other";
  const customName = String(row.customName || row.name || "").trim();
  const catalog = catalogEntry(providerKey);
  const amountCents = Number.isFinite(Number(row.amountCents))
    ? Math.max(0, Math.round(Number(row.amountCents)))
    : dollarsToCents(row.amount);
  const cycle = CYCLES.has(row.cycle) ? row.cycle : "month";
  const status = STATUSES.has(row.status) ? row.status : "active";
  const startedAt = parseISODate(row.startedAt) ? String(row.startedAt).slice(0, 10) : todayISO();
  const expiresOn = parseISODate(row.expiresOn) ? String(row.expiresOn).slice(0, 10) : "";
  const cancelBy = parseISODate(row.cancelBy) ? String(row.cancelBy).slice(0, 10) : "";
  const remindDays = row.remind === false ? [] : normalizeRemindDays(row.remindDays);
  return {
    id: keepId && row.id ? String(row.id) : newId(),
    providerKey,
    customName: providerKey === "other" ? customName : "",
    billingThrough: BILLING_PATHS.has(row.billingThrough) ? row.billingThrough : "direct",
    startedAt,
    amountCents,
    currency: String(row.currency || "USD").toUpperCase().slice(0, 3),
    cycle,
    expiresOn,
    cancelBy,
    cardLast4: normalizeLast4(row.cardLast4),
    status,
    notes: String(row.notes || "").trim().slice(0, 500),
    remind: row.remind !== false && remindDays.length > 0,
    remindDays: row.remind === false ? [] : remindDays,
    remindersSent: Array.isArray(row.remindersSent)
      ? [...new Set(row.remindersSent.map(String))].slice(-40)
      : [],
    createdAt: row.createdAt || new Date().toISOString(),
    updatedAt: row.updatedAt || new Date().toISOString(),
    name: providerKey === "other" ? customName || "Other" : catalog?.name || customName,
  };
}

function normalizeDoc(raw) {
  const doc = raw && typeof raw === "object" ? raw : {};
  const email = formatNotifyEmails(doc.notifyEmail || doc.notifyEmails);
  const subscriptions = Array.isArray(doc.subscriptions)
    ? doc.subscriptions.map((row) => normalizeSubscription(row))
    : [];
  return {
    notifyEmail: email,
    subscriptions,
  };
}

function knownCards(subscriptions) {
  return [...new Set(
    (subscriptions || []).map((row) => row.cardLast4).filter(Boolean)
  )];
}

function payingMonthlyCents(subscriptions) {
  return (subscriptions || [])
    .filter((row) => row.status === "active" || row.status === "cancel_pending")
    .reduce((sum, row) => sum + monthlyEquivalentCents(row), 0);
}

function reminderKey(sub, deadline, offsetDays) {
  return `${sub.id}:${deadline}:${offsetDays}`;
}

function findDueReminders(doc, today = todayISO()) {
  const due = [];
  for (const raw of doc.subscriptions || []) {
    const sub = decorateSubscription(raw, today);
    if (!sub.remind || !sub.deadline) continue;
    if (sub.status === "cancelled") continue;
    if (sub.daysLeft == null || sub.daysLeft < 0) continue;
    const offsets = (sub.remindDays || []).length ? sub.remindDays : DEFAULT_REMIND_DAYS;
    const sent = new Set(sub.remindersSent || []);
    for (const offset of offsets) {
      if (sub.daysLeft > offset) continue;
      const key = reminderKey(sub, sub.deadline, offset);
      if (sent.has(key)) continue;
      due.push({
        key,
        offset,
        deadline: sub.deadline,
        daysLeft: sub.daysLeft,
        subscription: sub,
      });
    }
  }
  return due;
}

function markReminderSent(doc, key) {
  const next = normalizeDoc(doc);
  next.subscriptions = next.subscriptions.map((row) => {
    if (!key.startsWith(`${row.id}:`)) return row;
    const remindersSent = [...new Set([...(row.remindersSent || []), key])].slice(-40);
    return { ...row, remindersSent, updatedAt: new Date().toISOString() };
  });
  return next;
}

function inAppReminders(doc, today = todayISO()) {
  return (doc.subscriptions || [])
    .map((row) => decorateSubscription(row, today))
    .filter((row) =>
      row.remind &&
      row.status !== "cancelled" &&
      row.daysLeft != null &&
      row.daysLeft >= 0 &&
      row.daysLeft <= Math.max(7, ...(row.remindDays || DEFAULT_REMIND_DAYS))
    )
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

function payloadFromDoc(doc, today = todayISO()) {
  const normalized = normalizeDoc(doc);
  const decorated = normalized.subscriptions.map((row) => decorateSubscription(row, today));
  return {
    notifyEmail: normalized.notifyEmail,
    subscriptions: decorated,
    cards: knownCards(normalized.subscriptions),
    catalog: PROVIDER_CATALOG,
    payingMonthlyCents: payingMonthlyCents(normalized.subscriptions),
    reminders: inAppReminders(normalized, today),
  };
}

function emailBody(item, dashboardUrl) {
  const sub = item.subscription;
  const when =
    item.daysLeft === 0
      ? "today"
      : item.daysLeft === 1
        ? "tomorrow"
        : `in ${item.daysLeft} days`;
  const lines = [
    `${sub.displayName} (${billingLabel(sub.billingThrough)})`,
    `Amount: ${formatMoney(sub.amountCents, sub.currency)} / ${sub.cycle}`,
    sub.nextCharge ? `Next charge: ${sub.nextCharge}` : null,
    `Cancel by: ${item.deadline} (${when})`,
    sub.cardLast4 ? `Card ending ${sub.cardLast4}` : null,
    dashboardUrl ? `Open dashboard: ${dashboardUrl}` : null,
  ].filter(Boolean);
  return lines.join("\n");
}

module.exports = {
  PROVIDER_CATALOG,
  DEFAULT_REMIND_DAYS,
  EMPTY_DOC,
  todayISO,
  parseISODate,
  daysBetween,
  addCycle,
  nextChargeDate,
  reminderDeadline,
  monthlyEquivalentCents,
  decorateSubscription,
  normalizeSubscription,
  normalizeDoc,
  knownCards,
  payingMonthlyCents,
  findDueReminders,
  markReminderSent,
  inAppReminders,
  payloadFromDoc,
  emailBody,
  formatMoney,
  centsToDollars,
  dollarsToCents,
  billingLabel,
  newId,
  parseNotifyEmails,
  formatNotifyEmails,
};
