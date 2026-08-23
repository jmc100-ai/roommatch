"use strict";

const { getConfig } = require("./config");
const { emailBody, formatMoney, parseNotifyEmails } = require("./subscriptions");

function mailConfig() {
  const cfg = getConfig();
  return {
    apiKey: cfg.resendApiKey,
    from: cfg.subscriptionFrom,
    fallbackTo: cfg.subscriptionNotifyEmail,
    dashboardUrl: `http://${cfg.host}:${cfg.port}/`,
  };
}

function mailStatus(notifyEmail) {
  const { apiKey, fallbackTo } = mailConfig();
  const to = parseNotifyEmails(notifyEmail, fallbackTo);
  if (!apiKey) {
    return {
      configured: false,
      ready: false,
      message: "Add RESEND_API_KEY to tools/tv-trends/.env, then restart",
    };
  }
  if (!to.length) {
    return {
      configured: true,
      ready: false,
      message: "Set one or two notify emails in the subscriptions panel",
    };
  }
  return {
    configured: true,
    ready: true,
    message: `Email reminders → ${to.join(", ")} while this server is running`,
  };
}

function resendErrorMessage(status, text) {
  try {
    const body = JSON.parse(text);
    if (body && body.message) return String(body.message);
  } catch {
    /* use raw body */
  }
  const snippet = String(text || "").slice(0, 200);
  return snippet || `HTTP ${status} from Resend`;
}

async function sendResendEmail({ to, subject, text }) {
  const { apiKey, from } = mailConfig();
  const recipients = parseNotifyEmails(to);
  if (!apiKey) throw new Error("RESEND_API_KEY missing");
  if (!recipients.length) throw new Error("notify email missing");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: recipients, subject, text }),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(resendErrorMessage(res.status, raw));
  try {
    return JSON.parse(raw);
  } catch {
    return { ok: true };
  }
}

async function sendSubscriptionReminder(item, notifyEmail) {
  const { dashboardUrl, fallbackTo } = mailConfig();
  const to = parseNotifyEmails(notifyEmail, fallbackTo);
  const sub = item.subscription;
  const subject =
    item.daysLeft === 0
      ? `Cancel ${sub.displayName} today`
      : `Cancel ${sub.displayName} by ${item.deadline}`;
  return sendResendEmail({
    to,
    subject,
    text: emailBody(item, dashboardUrl),
  });
}

async function sendTestEmail(notifyEmail) {
  const { dashboardUrl, fallbackTo } = mailConfig();
  const to = parseNotifyEmails(notifyEmail, fallbackTo);
  return sendResendEmail({
    to,
    subject: "TV Trends subscription reminder test",
    text: `If you got this, cancel reminders will work while the dashboard is running.\n\nOpen ${dashboardUrl}`,
  });
}

module.exports = {
  mailConfig,
  mailStatus,
  sendResendEmail,
  sendSubscriptionReminder,
  sendTestEmail,
  formatMoney,
};
