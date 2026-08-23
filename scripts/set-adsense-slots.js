#!/usr/bin/env node
/**
 * Validate AdSense slot IDs and print Render env values to set after approval.
 *
 * Usage:
 *   node scripts/set-adsense-slots.js --home=123 --marketing=456 --hotel=789
 *
 * Does not call Render itself — paste the printed values into Render (or tell
 * the agent to set them via update_environment_variables).
 */
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    return m ? [m[1], m[2]] : [a, true];
  })
);

function slot(name) {
  const v = String(args[name] || "").replace(/\D/g, "");
  if (!v) {
    console.error(`Missing --${name}=<numeric slot id>`);
    process.exit(1);
  }
  return v;
}

const home = slot("home");
const marketing = slot("marketing");
const hotel = slot("hotel");

const env = {
  ADSENSE_CLIENT: "ca-pub-1676426360650922",
  ADSENSE_SLOT_HOME: home,
  ADSENSE_SLOT_MARKETING: marketing,
  ADSENSE_SLOT_HOTEL: hotel,
  ADSENSE_ADS_ENABLED: "1",
};

console.log("Set these on Render service roommatch (srv-d6s27b75r7bs738737fg), then restart:\n");
for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`);
console.log("\nAfter deploy, check:");
console.log("  curl -s https://www.travelbyvibe.com/api/adsense-status");
console.log('  (expect units_enabled:true and all slots:true)');
