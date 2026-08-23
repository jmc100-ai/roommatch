/**
 * AdSense HTML builders (env-gated). Used by server.js and scripts/verify-adsense-html.js.
 * Units render only when slot env vars are set (after you create ad units in AdSense).
 * You can create units and set slots before the site shows Ready — ads fill once Google approves.
 */

function adsenseClientId(env = process.env) {
  return String(env.ADSENSE_CLIENT || "ca-pub-1676426360650922").trim();
}

function adsenseSlotId(envKey, env = process.env) {
  return String(env[envKey] || "").trim();
}

/** True when filled ad units should render (slot IDs set). */
function adsenseUnitsEnabled(env = process.env) {
  const v = String(env.ADSENSE_ADS_ENABLED || "").trim().toLowerCase();
  if (v === "0" || v === "false" || v === "no") return false;
  return !!(
    adsenseSlotId("ADSENSE_SLOT_HOME", env) ||
    adsenseSlotId("ADSENSE_SLOT_MARKETING", env) ||
    adsenseSlotId("ADSENSE_SLOT_HOTEL", env)
  );
}

/** Public readiness snapshot — booleans only (no slot IDs). */
function adsenseStatus(env = process.env) {
  const units_enabled = adsenseUnitsEnabled(env);
  const slots = {
    home: !!adsenseSlotId("ADSENSE_SLOT_HOME", env),
    marketing: !!adsenseSlotId("ADSENSE_SLOT_MARKETING", env),
    hotel: !!adsenseSlotId("ADSENSE_SLOT_HOTEL", env),
  };
  let next_step = null;
  if (!units_enabled) {
    next_step =
      "Create 3 Display ad units in AdSense (home, marketing, hotel), then set ADSENSE_SLOT_HOME / _MARKETING / _HOTEL on Render and restart.";
  }
  return {
    client_configured: /^ca-pub-\d+$/.test(adsenseClientId(env)),
    units_enabled,
    slots,
    next_step,
  };
}

function adsenseHeadInjectHtml(env = process.env) {
  const client = adsenseClientId(env).replace(/[\\"']/g, "");
  if (!client || !/^ca-pub-\d+$/.test(client)) return "";
  return (
    `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${client}" ` +
    `crossorigin="anonymous"></script>`
  );
}

function injectAdsenseHead(html, env = process.env) {
  const inj = adsenseHeadInjectHtml(env);
  if (!inj || !html) return html;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, inj + "\n</head>");
  return inj + html;
}

function adsenseUnitBlock({ slot, variant, deferPush = false }, env = process.env) {
  const client = adsenseClientId(env).replace(/[\\"']/g, "");
  const slotSafe = String(slot || "").replace(/[^\d]/g, "");
  if (!client || !slotSafe || !adsenseUnitsEnabled(env)) return "";
  const cls = variant === "home" ? "tb-ad tb-ad--home" : "tb-ad tb-ad--incontent";
  const push = deferPush
    ? ""
    : `<script>(window.adsbygoogle = window.adsbygoogle || []).push({});</script>`;
  return (
    `<aside class="${cls}" aria-label="Advertisement">` +
    `<p class="tb-ad-label">Advertisement</p>` +
    `<ins class="adsbygoogle" style="display:block" data-ad-client="${client}" ` +
    `data-ad-slot="${slotSafe}" data-ad-format="auto" data-full-width-responsive="true"></ins>` +
    push +
    `</aside>`
  );
}

function homeAdBannerHtml(env = process.env) {
  const slot = adsenseSlotId("ADSENSE_SLOT_HOME", env);
  // Defer adsbygoogle.push until the client shows the banner (city step).
  // Pushing while hidden often leaves an empty slot.
  const unit = adsenseUnitBlock({ slot, variant: "home", deferPush: true }, env);
  if (!unit) return "";
  return `<div id="home-ad-banner" class="home-ad-banner" hidden aria-hidden="true" data-ad-pending="1">${unit}</div>`;
}

/** In-content module for marketing hubs + /stays hotel landings. */
function marketingAdModuleHtml(pathname, env = process.env) {
  const isStay = /^\/stays\//i.test(String(pathname || ""));
  const slot = isStay
    ? adsenseSlotId("ADSENSE_SLOT_HOTEL", env) || adsenseSlotId("ADSENSE_SLOT_MARKETING", env)
    : adsenseSlotId("ADSENSE_SLOT_MARKETING", env);
  return adsenseUnitBlock({ slot, variant: "marketing" }, env);
}

function injectMarketingAdModule(html, pathname, env = process.env) {
  const unit = marketingAdModuleHtml(pathname, env);
  if (!unit || !html) return html;
  if (/<footer[\s>]/i.test(html)) return html.replace(/<footer[\s>]/i, unit + "\n$&");
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, unit + "\n</body>");
  return html + unit;
}

module.exports = {
  adsenseClientId,
  adsenseSlotId,
  adsenseUnitsEnabled,
  adsenseStatus,
  adsenseHeadInjectHtml,
  injectAdsenseHead,
  adsenseUnitBlock,
  homeAdBannerHtml,
  marketingAdModuleHtml,
  injectMarketingAdModule,
};
