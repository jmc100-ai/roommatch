"use strict";

const store = require("./store");

function findNewTrendCandidates(previousSnapshot, rankedShows, settings, nowIso = new Date().toISOString()) {
  const threshold = settings.alertScoreThreshold ?? 62;
  const prevIds = new Set((previousSnapshot?.showIds || []).map(String));
  const prevById = previousSnapshot?.byId || {};
  const today = nowIso.slice(0, 10);
  const fresh = [];

  for (const show of rankedShows) {
    if (show.rankScore < threshold) continue;
    if (show.watchStatus === "watched" || show.watchStatus === "not_for_us") continue;
    const id = String(show.tmdbId);
    const wasMissing = !prevIds.has(id);
    const jumped =
      prevById[id] &&
      (show.rankScore - (prevById[id].rankScore || 0) >= 12 ||
        (prevById[id].rank || 99) - show.rank >= 8);
    if (wasMissing || jumped) {
      fresh.push({
        id: `${id}-${today}`,
        tmdbId: show.tmdbId,
        name: show.name,
        rank: show.rank,
        rankScore: show.rankScore,
        reason: wasMissing
          ? `New high-fit trend: ${show.why?.[0] || "strong multi-source score"}`
          : `Rising fast (now #${show.rank}, score ${show.rankScore})`,
        providers: show.providers || [],
        releaseState: show.releaseState,
        createdAt: nowIso,
        acknowledged: false,
      });
    }
  }
  return fresh;
}

function detectNewTrends(previousSnapshot, rankedShows, settings) {
  const fresh = findNewTrendCandidates(previousSnapshot, rankedShows, settings);
  const alerts = store.getAlerts();
  const existingKeys = new Set(
    [...(alerts.pending || []), ...(alerts.history || [])].map((a) => a.id)
  );
  const newOnes = fresh.filter((a) => !existingKeys.has(a.id));
  alerts.pending = [...newOnes, ...(alerts.pending || [])].slice(0, 50);
  store.saveAlerts(alerts);

  return {
    pending: alerts.pending.filter((a) => !a.acknowledged),
    newCount: newOnes.length,
    lastNotifiedDate: alerts.lastNotifiedDate || null,
  };
}

function acknowledgeAlert(alertId) {
  const alerts = store.getAlerts();
  const idx = (alerts.pending || []).findIndex((a) => a.id === alertId);
  if (idx >= 0) {
    const [a] = alerts.pending.splice(idx, 1);
    a.acknowledged = true;
    a.acknowledgedAt = new Date().toISOString();
    alerts.history = [a, ...(alerts.history || [])].slice(0, 100);
  }
  store.saveAlerts(alerts);
  return alerts;
}

function acknowledgeAll() {
  const alerts = store.getAlerts();
  const moved = (alerts.pending || []).map((a) => ({
    ...a,
    acknowledged: true,
    acknowledgedAt: new Date().toISOString(),
  }));
  alerts.history = [...moved, ...(alerts.history || [])].slice(0, 100);
  alerts.pending = [];
  store.saveAlerts(alerts);
  return alerts;
}

function markNotifiedToday() {
  const alerts = store.getAlerts();
  alerts.lastNotifiedDate = new Date().toISOString().slice(0, 10);
  store.saveAlerts(alerts);
  return alerts;
}

function shouldNotifyBrowser() {
  const alerts = store.getAlerts();
  const today = new Date().toISOString().slice(0, 10);
  const pending = (alerts.pending || []).filter((a) => !a.acknowledged);
  if (!pending.length) return { notify: false, alerts: [] };
  if (alerts.lastNotifiedDate === today) return { notify: false, alerts: pending };
  return { notify: true, alerts: pending };
}

module.exports = {
  findNewTrendCandidates,
  detectNewTrends,
  acknowledgeAlert,
  acknowledgeAll,
  markNotifiedToday,
  shouldNotifyBrowser,
};
