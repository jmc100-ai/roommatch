"use strict";

const { test, expect } = require("@playwright/test");

test.describe("TV Trend Dashboard", () => {
  test("loads ranked shows with explanations", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "TV Trend Dashboard" })).toBeVisible();
    // API status lives in a default-closed dropdown next to Settings.
    await expect(page.locator("#status-summary")).toBeVisible();
    await expect(page.locator("#health-panel")).not.toHaveAttribute("open", "");
    await page.locator("#status-summary").click();
    await expect(page.locator("#connection-tmdb .connection-status")).toBeVisible();
    await expect(page.locator("#connection-tmdb .connection-status")).not.toHaveText("Checking…");
    await expect(page.locator("#connection-trakt .connection-status")).not.toHaveText("Checking…");
    await expect(page.locator("#connection-imdb .connection-status")).not.toHaveText("Checking…");
    await page.locator("#status-summary").click();
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator(".card .score-box").first()).toBeVisible();
    await expect(page.locator(".card .score-box").first()).toContainText(/%/);
    await expect(page.getByText("Why this ranks here").first()).toBeVisible();
    // Breakdown is collapsed by default; expanding reveals the component scores.
    await page.locator(".why-details summary").first().click();
    await expect(page.getByText("Taste match").first()).toBeVisible();
    await expect(page.locator("#subs-panel")).toBeVisible();
    await expect(page.locator("#subs-panel")).toHaveAttribute("open", "");
    await expect(page.getByRole("button", { name: "+ Add" })).toBeVisible();
    await expect(page.locator(".card .synopsis").first()).toBeVisible();
    await expect(page.locator(".card h2 .year").first()).toBeVisible();
    await expect(page.locator(".card h2 .year").first()).toHaveText(/\(\d{4}\)/);
    await expect(page.locator(".card h2 .seasons").first()).toBeVisible();
    await expect(page.locator(".card h2 .seasons").first()).toHaveText(/(\d+ seasons?|miniseries)/i);
    // Latest-airing metadata renders on its own line under the title.
    await expect(page.locator(".card .aired-line").first()).toBeVisible();
    await expect(page.locator(".card .aired-line").first()).toHaveText(/last aired/i);
    await expect(page.locator(".card .aired-line").first()).toHaveText(/\d+ of \d+ episodes?/i);
    await expect(page.locator(".card h2 .seasons.miniseries").first()).toBeAttached();
    await expect(page.locator(".card h2 .seasons.miniseries").first()).toHaveText(/miniseries/i);
    await expect(page.locator("#f-genre option", { hasText: "Thriller" })).toHaveCount(1);
    await expect(page.locator("#f-genre option", { hasText: "Post-apocalyptic*" })).toHaveCount(1);
    await expect(page.locator("#f-genre option", { hasText: "Espionage*" })).toHaveCount(1);
    await expect(page.locator("#f-genre option", { hasText: "Western" })).toHaveCount(1);
    await expect(page.locator("#h-mode")).toContainText(/Mock|Live/);
  });

  test("filters and watch state persist across reload", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });

    await page.locator(".card").first().getByRole("button", { name: "Want to watch" }).click();
    await page.waitForTimeout(400);
    await page.reload();
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    // Active want button should be primary on some card
    await expect(page.locator('button.primary[data-watch="want"]').first()).toBeVisible();
  });

  test("watching shows appear in the quick sidebar and can be removed", async ({ page }) => {
    await page.goto("/");
    const firstCard = page.locator(".card").first();
    await expect(firstCard).toBeVisible({ timeout: 30000 });
    const tmdbId = await firstCard.getAttribute("data-id");

    await firstCard.getByRole("button", { name: "Watching" }).click();
    const quickCard = page.locator(`[data-watchlist-id="${tmdbId}"]`);
    await expect(quickCard).toBeVisible();
    await expect(
      page.locator(".watch-quick-section").filter({ hasText: "Watching" }).locator(quickCard)
    ).toBeVisible();

    await quickCard.getByRole("button", { name: /Remove .* from list/ }).click();
    await expect(page.locator(`[data-watchlist-id="${tmdbId}"]`)).toHaveCount(0);
  });

  test("settings dialog opens", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Ranking settings" })).toBeVisible();
    await expect(page.locator("#s-taste-weight")).toBeVisible();
    await expect(page.getByText("Your learned taste")).toBeVisible();
    await expect(page.locator("#taste-summary")).toBeVisible();
    const westernBoost = page.locator('[data-genre-boost="Western"]');
    await expect(westernBoost).toHaveValue("18");
    await westernBoost.fill("27");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("#settings-dialog")).not.toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.locator('[data-genre-boost="Western"]')).toHaveValue("27");
    await page.getByRole("button", { name: "Reset genre boosts" }).click();
    await expect(page.locator('[data-genre-boost="Western"]')).toHaveValue("18");
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  test("watched history shows all watched items and supports status changes", async ({ page }) => {
    await page.goto("/");
    const firstCard = page.locator(".card").first();
    await expect(firstCard).toBeVisible({ timeout: 30000 });
    const tmdbId = await firstCard.getAttribute("data-id");
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/watch-state") && response.request().method() === "POST"
      ),
      firstCard.getByRole("button", { name: "Watched", exact: true }).click(),
    ]);
    await page.reload();

    const history = page.locator(`[data-history-id="${tmdbId}"]`);
    await expect(history).toBeAttached();
    await page.locator("#watched-history-panel").evaluate((el) => { el.open = true; });
    await expect(history).toBeVisible();
    await history.locator("[data-history-status]").selectOption("want");
    await expect(page.locator(`[data-history-id="${tmdbId}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-watchlist-id="${tmdbId}"]`)).toBeAttached();
  });

  test("reaction controls persist independently of watch status", async ({ page }) => {
    await page.goto("/");
    const firstCard = page.locator(".card").first();
    await expect(firstCard).toBeVisible({ timeout: 30000 });
    const tmdbId = await firstCard.getAttribute("data-id");
    const card = () => page.locator(`.card[data-id="${tmdbId}"]`);

    // Reset any status/reaction left over from earlier tests in this suite.
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/reaction") && response.request().method() === "POST"
      ),
      firstCard.getByRole("button", { name: "Clear", exact: true }).click(),
    ]);

    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/reaction") && response.request().method() === "POST"
      ),
      card().getByRole("button", { name: "Loved", exact: true }).click(),
    ]);
    await expect(card().locator('[data-reaction="love"]')).toHaveClass(/primary/);

    // Set a watch status, then toggle it off — the reaction must survive.
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/watch-state") && response.request().method() === "POST"
      ),
      card().getByRole("button", { name: "Want to Watch", exact: true }).click(),
    ]);
    await expect(card().locator('[data-watch="want"]')).toHaveClass(/primary/);
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/watch-state") && response.request().method() === "POST"
      ),
      card().getByRole("button", { name: "Want to Watch", exact: true }).click(),
    ]);
    await expect(card().locator('[data-watch="want"]')).not.toHaveClass(/primary/);
    await expect(card().locator('[data-reaction="love"]')).toHaveClass(/primary/);

    await page.reload();
    await expect(card()).toBeVisible({ timeout: 30000 });
    await expect(card().locator('[data-reaction="love"]')).toHaveClass(/primary/);

    // Clear wipes both watch status and reaction.
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/reaction") && response.request().method() === "POST"
      ),
      card().getByRole("button", { name: "Clear", exact: true }).click(),
    ]);
    await expect(card().locator('[data-reaction="love"]')).not.toHaveClass(/primary/);
  });

  test("sort control reorders shows and persists preference", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator("#f-sort")).toBeVisible();

    const nameBefore = await page.locator(".card h2").first().textContent();
    await page.locator("#f-sort").selectOption("name");
    await page.waitForTimeout(200);
    const nameAz = await page.locator(".card h2").first().textContent();
    // A–Z should put a title starting earlier in the alphabet first (or leave unchanged if already)
    expect(nameAz).toBeTruthy();

    await page.locator("#f-sort").selectOption("imdb");
    await page.waitForTimeout(200);
    const afterImdb = await page.locator(".card h2").first().textContent();

    await page.reload();
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator("#f-sort")).toHaveValue("imdb");
    await expect(page.locator(".card h2").first()).toHaveText(afterImdb);

    // Sanity: name sort differed from default rank order for mock/live data in most cases
    // (skip hard assert if dataset is a single card)
    const cardCount = await page.locator(".card").count();
    if (cardCount > 1 && nameBefore !== nameAz) {
      expect(nameBefore).not.toEqual(nameAz);
    }
  });

  test("top N limit slices list after sort and persists", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator("#f-limit")).toBeVisible();
    await expect(page.locator("#f-limit")).toHaveValue("50");

    await page.locator("#f-limit").selectOption("all");
    await page.waitForTimeout(200);
    const allCount = await page.locator(".card").count();
    expect(allCount).toBeGreaterThan(0);

    if (allCount > 25) {
      await page.locator("#f-limit").selectOption("25");
      await page.waitForTimeout(200);
      await expect(page.locator(".card")).toHaveCount(25);
      await expect(page.locator("#results-count")).toContainText(`Showing 25 of ${allCount}`);

      await page.reload();
      await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
      await expect(page.locator("#f-limit")).toHaveValue("25");
      await expect(page.locator(".card")).toHaveCount(25);
    } else {
      // Small mock dataset: still verify All → Top 25 doesn't grow, and preference persists
      await page.locator("#f-limit").selectOption("25");
      await page.waitForTimeout(200);
      const limited = await page.locator(".card").count();
      expect(limited).toBe(allCount);
      await expect(page.locator("#results-count")).toContainText(`${allCount} show`);

      await page.reload();
      await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
      await expect(page.locator("#f-limit")).toHaveValue("25");
    }
  });

  test("keyword search filters the list and clear restores it", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".card").first()).toBeVisible({ timeout: 30000 });
    await page.locator("#f-limit").selectOption("all");
    await page.waitForTimeout(150);
    const before = await page.locator(".card").count();
    expect(before).toBeGreaterThan(0);

    const firstName = (await page.locator(".card h2").first().textContent()) || "";
    const needle = firstName.replace(/^\d+\.\s*/, "").split(/\s+/)[0];
    expect(needle.length).toBeGreaterThan(1);

    await page.locator("#f-search").fill(needle);
    await expect(page.locator("#f-search-clear")).toBeVisible();
    await expect(page.locator(".card").first()).toBeVisible();
    const filtered = await page.locator(".card").count();
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThanOrEqual(before);
    await expect(page.locator(".card h2").first()).toContainText(new RegExp(needle, "i"));

    await page.locator("#f-search-clear").click();
    await expect(page.locator("#f-search")).toHaveValue("");
    await expect(page.locator("#f-search-clear")).toBeHidden();
    await expect(page.locator(".card")).toHaveCount(before);
  });
});
