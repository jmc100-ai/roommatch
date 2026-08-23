#!/usr/bin/env node
/**
 * Validate AdSense slot IDs and print Render env values to set after approval.
 *
 * Usage (one unit covers all surfaces via fallback):
 *   node scripts/set-adsense-slots.js --marketing=456
 *
 * Or three dedicated units:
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

function optionalSlot(name) {
  const raw = args[name];
  if (raw == null || raw === true || String(raw).trim() === "") return "";
  const v = String(raw).replace(/\D/g, "");
  if (!v) {
    console.error(`Invalid --${name}= (digits only)`);
    process.exit(1);
  }
  return v;
}

const home = optionalSlot("home");
const marketing = optionalSlot("marketing");
const hotel = optionalSlot("hotel");

if (!home && !marketing && !hotel) {
  console.error("Need at least one of --marketing= / --home= / --hotel= <numeric slot id>");
  process.exit(1);
}

const env = {
  ADSENSE_CLIENT: "ca-pub-1676426360650922",
  ADSENSE_ADS_ENABLED: "1",
};
if (marketing) env.ADSENSE_SLOT_MARKETING = marketing;
if (home) env.ADSENSE_SLOT_HOME = home;
if (hotel) env.ADSENSE_SLOT_HOTEL = hotel;

console.log("Set these on Render service roommatch (srv-d6s27b75r7bs738737fg), then restart:\n");
for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`);
console.log("\nAfter deploy, check:");
console.log("  curl -s https://www.travelbyvibe.com/api/adsense-status");
console.log("  (expect units_enabled:true; one marketing slot is enough for home + /stays/)");
