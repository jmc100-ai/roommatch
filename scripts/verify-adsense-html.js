#!/usr/bin/env node
/**
 * Smoke-check AdSense HTML builders.
 * Proves units stay empty without slots, and render correctly when slots are set.
 */
const assert = require("assert");
const {
  adsenseUnitsEnabled,
  adsenseHeadInjectHtml,
  homeAdBannerHtml,
  marketingAdModuleHtml,
  injectMarketingAdModule,
  adsenseStatus,
} = require("./adsense-html");

const PUB = "ca-pub-1676426360650922";
const emptyEnv = {
  ADSENSE_CLIENT: PUB,
  ADSENSE_SLOT_HOME: "",
  ADSENSE_SLOT_MARKETING: "",
  ADSENSE_SLOT_HOTEL: "",
};
const filledEnv = {
  ADSENSE_CLIENT: PUB,
  ADSENSE_SLOT_HOME: "1111111111",
  ADSENSE_SLOT_MARKETING: "2222222222",
  ADSENSE_SLOT_HOTEL: "3333333333",
  ADSENSE_ADS_ENABLED: "1",
};

assert.strictEqual(adsenseUnitsEnabled(emptyEnv), false);
assert.strictEqual(homeAdBannerHtml(emptyEnv), "");
assert.strictEqual(marketingAdModuleHtml("/mexico-city-hotels", emptyEnv), "");
assert.strictEqual(marketingAdModuleHtml("/stays/foo", emptyEnv), "");

assert.strictEqual(adsenseUnitsEnabled(filledEnv), true);
assert.ok(adsenseHeadInjectHtml(filledEnv).includes(PUB));

const home = homeAdBannerHtml(filledEnv);
assert.ok(home.includes('id="home-ad-banner"'));
assert.ok(home.includes('data-ad-slot="1111111111"'));
assert.ok(home.includes("tb-ad--home"));
assert.ok(home.includes('data-ad-pending="1"'), "home defers adsbygoogle.push until visible");
assert.ok(!home.includes(".push({})"), "home HTML must not push while hidden");

const mkt = marketingAdModuleHtml("/mexico-city-hotels", filledEnv);
assert.ok(mkt.includes('data-ad-slot="2222222222"'));
assert.ok(mkt.includes("tb-ad--incontent"));
assert.ok(mkt.includes(".push({})"), "marketing pushes immediately (in-flow, visible)");

const stay = marketingAdModuleHtml("/stays/downtown-mexico-mexico-city", filledEnv);
assert.ok(stay.includes('data-ad-slot="3333333333"'), "stay pages prefer hotel slot");

const stayFallback = marketingAdModuleHtml("/stays/x", {
  ...filledEnv,
  ADSENSE_SLOT_HOTEL: "",
});
assert.ok(stayFallback.includes('data-ad-slot="2222222222"'), "stay falls back to marketing slot");

const oneSlot = {
  ADSENSE_CLIENT: PUB,
  ADSENSE_SLOT_MARKETING: "2222222222",
  ADSENSE_ADS_ENABLED: "1",
};
assert.ok(homeAdBannerHtml(oneSlot).includes('data-ad-slot="2222222222"'), "home falls back to marketing");
assert.ok(
  marketingAdModuleHtml("/mexico-city-hotels", oneSlot).includes('data-ad-slot="2222222222"'),
  "marketing uses sole slot"
);
assert.ok(
  marketingAdModuleHtml("/stays/x", oneSlot).includes('data-ad-slot="2222222222"'),
  "stay falls back to sole marketing slot"
);

const page = "<html><body><main>hi</main><footer>f</footer></body></html>";
const injected = injectMarketingAdModule(page, "/mexico-city-hotels", filledEnv);
assert.ok(injected.indexOf("tb-ad--incontent") < injected.indexOf("<footer"));

const disabled = homeAdBannerHtml({ ...filledEnv, ADSENSE_ADS_ENABLED: "0" });
assert.strictEqual(disabled, "");

const st = adsenseStatus(filledEnv);
assert.strictEqual(st.units_enabled, true);
assert.strictEqual(st.slots.home, true);
assert.strictEqual(adsenseStatus(emptyEnv).units_enabled, false);
assert.ok(adsenseStatus(emptyEnv).next_step, "empty env should include next_step guidance");
assert.strictEqual(adsenseStatus(filledEnv).next_step, null);

console.log("adsense-html ok");
