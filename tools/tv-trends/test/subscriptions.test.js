"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  nextChargeDate,
  reminderDeadline,
  monthlyEquivalentCents,
  findDueReminders,
  markReminderSent,
  normalizeSubscription,
  normalizeDoc,
  payloadFromDoc,
} = require("../lib/subscriptions");

describe("subscription billing dates", () => {
  it("advances monthly from start until the next charge after today", () => {
    assert.equal(
      nextChargeDate(
        { startedAt: "2026-01-17", cycle: "month", status: "active" },
        "2026-08-18"
      ),
      "2026-09-17"
    );
  });

  it("prepaid with no expire date is ongoing and has no charge date", () => {
    assert.equal(
      nextChargeDate(
        {
          startedAt: "2026-01-01",
          cycle: "prepaid",
          expiresOn: "",
          status: "active",
        },
        "2026-08-18"
      ),
      null
    );
  });

  it("uses expiresOn for prepaid instead of a charge date", () => {
    assert.equal(
      nextChargeDate(
        {
          startedAt: "2026-01-01",
          cycle: "prepaid",
          expiresOn: "2026-10-01",
          status: "active",
        },
        "2026-08-18"
      ),
      "2026-10-01"
    );
  });

  it("prefers cancel-by over next charge as the reminder deadline", () => {
    const sub = {
      startedAt: "2026-01-17",
      cycle: "month",
      cancelBy: "2026-09-14",
      status: "active",
    };
    assert.equal(reminderDeadline(sub, "2026-08-18"), "2026-09-14");
    assert.equal(
      reminderDeadline({ ...sub, cancelBy: "" }, "2026-08-18"),
      "2026-09-17"
    );
  });

  it("keeps an expire date on monthly subscriptions", () => {
    const sub = normalizeSubscription({
      providerKey: "netflix",
      cycle: "month",
      expiresOn: "2026-12-01",
      startedAt: "2026-01-01",
    });
    assert.equal(sub.expiresOn, "2026-12-01");
    assert.equal(reminderDeadline(sub, "2026-08-18"), "2026-12-01");
  });

  it("converts yearly cost to a monthly equivalent", () => {
    assert.equal(monthlyEquivalentCents({ amountCents: 12000, cycle: "year" }), 1000);
    assert.equal(monthlyEquivalentCents({ amountCents: 1299, cycle: "month" }), 1299);
  });
});

describe("subscription reminder catch-up", () => {
  it("fires 7-day and 1-day offsets once per deadline", () => {
    const sub = normalizeSubscription({
      id: "abc",
      providerKey: "paramount-plus",
      startedAt: "2026-01-17",
      cycle: "month",
      cancelBy: "2026-08-25",
      remind: true,
      remindDays: [7, 1],
      status: "active",
      amountCents: 1299,
    });
    let doc = normalizeDoc({ subscriptions: [sub] });
    const weekOut = findDueReminders(doc, "2026-08-18");
    assert.equal(weekOut.length, 1);
    assert.equal(weekOut[0].offset, 7);
    assert.equal(weekOut[0].key, "abc:2026-08-25:7");

    doc = markReminderSent(doc, weekOut[0].key);
    assert.equal(findDueReminders(doc, "2026-08-18").length, 0);

    const dayBefore = findDueReminders(doc, "2026-08-24");
    assert.equal(dayBefore.length, 1);
    assert.equal(dayBefore[0].offset, 1);

    doc = markReminderSent(doc, dayBefore[0].key);
    assert.equal(findDueReminders(doc, "2026-08-24").length, 0);
    assert.equal(findDueReminders(doc, "2026-08-25").length, 0);
  });

  it("catches up a missed 7-day reminder while still inside the window", () => {
    const sub = normalizeSubscription({
      id: "abc",
      providerKey: "netflix",
      startedAt: "2026-01-01",
      cycle: "month",
      cancelBy: "2026-08-20",
      remindDays: [7, 1],
      status: "active",
    });
    const due = findDueReminders(normalizeDoc({ subscriptions: [sub] }), "2026-08-18");
    assert.equal(due.length, 1);
    assert.equal(due[0].offset, 7);
    assert.equal(due[0].daysLeft, 2);
  });

  it("skips cancelled subscriptions", () => {
    const sub = normalizeSubscription({
      id: "abc",
      providerKey: "max",
      startedAt: "2026-01-01",
      cycle: "month",
      cancelBy: "2026-08-20",
      status: "cancelled",
    });
    assert.deepEqual(findDueReminders(normalizeDoc({ subscriptions: [sub] }), "2026-08-18"), []);
  });

  it("payload reports active monthly spend and drops cancelled from the total", () => {
    const payload = payloadFromDoc({
      notifyEmail: "me@example.com",
      subscriptions: [
        {
          providerKey: "netflix",
          amountCents: 1799,
          cycle: "month",
          startedAt: "2026-01-01",
          status: "active",
        },
        {
          providerKey: "max",
          amountCents: 1699,
          cycle: "month",
          startedAt: "2026-01-01",
          status: "cancelled",
        },
      ],
    });
    assert.equal(payload.payingMonthlyCents, 1799);
    assert.equal(payload.notifyEmail, "me@example.com");
  });

  it("accepts two notify emails in one field", () => {
    const { parseNotifyEmails, formatNotifyEmails } = require("../lib/subscriptions");
    assert.deepEqual(
      parseNotifyEmails("alpha@example.com, Beta@example.com; alpha@example.com"),
      ["alpha@example.com", "beta@example.com"]
    );
    assert.equal(
      formatNotifyEmails("one@x.com, two@y.com"),
      "one@x.com, two@y.com"
    );
  });
});

describe("subscription from address", () => {
  const { resolveSubscriptionFrom } = require("../lib/config");

  it("uses SUBSCRIPTION_FROM when set", () => {
    assert.equal(
      resolveSubscriptionFrom({ SUBSCRIPTION_FROM: "TV Trends <a@b.com>" }),
      "TV Trends <a@b.com>"
    );
  });

  it("reuses a verified BETA_FROM domain instead of Resend's test sender", () => {
    assert.equal(
      resolveSubscriptionFrom({
        BETA_FROM: "TravelByVibe Beta <beta@example.com>",
      }),
      "TV Trends <beta@example.com>"
    );
  });
});
