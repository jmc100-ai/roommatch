#!/usr/bin/env node
/** Fix fabricated/broken Tokyo Wikimedia thumb paths across marketing HTML. */
const fs = require("fs");
const path = require("path");

const IMG = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "client", "marketing", "city-marketing-images.json"), "utf8")
).tokyo;

const HERO = IMG.hero;
const REPLACEMENTS = [
  // Wrong file reused Eiffel hash path
  ["8/85/Shibuya_Scramble_Crossing_2018.jpg", "c/c5/Tokyo_Shibuya_Scramble_Crossing_2018-10-09.jpg"],
  ["Shibuya_Scramble_Crossing_2018.jpg", "Tokyo_Shibuya_Scramble_Crossing_2018-10-09.jpg"],
  ["9/9e/Shinjuku_night.jpg", null],
  ["3/3f/Ginza_Wako_clock_tower.jpg", null],
  ["8/83/Sensoji-Temple_Thunder_Gate_%281520%29.jpg", null],
  ["b/b2/Akihabara_Electric_Town_entrance.jpg", null],
  ["4/4e/Tokyo_Station_Marunouchi_Square.jpg", "6/64/Tokyo_Station_Marunouchi_Building.jpg"],
  ["Tokyo_Station_Marunouchi_Square.jpg", "Tokyo_Station_Marunouchi_Building.jpg"],
  ["f/f1/Ueno_Park_-_Sakura_%282019%29.jpg", "6/65/Ueno_tokyo_line_E231.JPG"],
  ["Ueno_Park_-_Sakura_%282019%29.jpg", "Ueno_tokyo_line_E231.JPG"],
  ["6/6e/Tsukiji_outer_market_2018.jpg", "6/6e/Oweston_sting_fish_for_sale_at_Tsukiji_Fishmarket%2C_Tokyo-30.jpg"],
  ["Tsukiji_outer_market_2018.jpg", "Oweston_sting_fish_for_sale_at_Tsukiji_Fishmarket%2C_Tokyo-30.jpg"],
  ["5/5e/Rainbow_Bridge_%28Tokyo%29_at_night.jpg", null],
  ["4/4c/Shinjuku_Station_East_Exit_2019.jpg", "6/65/Ueno_tokyo_line_E231.JPG"],
  ["Shinjuku_Station_East_Exit_2019.jpg", "Ueno_tokyo_line_E231.JPG"],
  ["4/4a/Yanaka_Ginza_shopping_street_Tokyo.jpg", "9/9d/Teramachi_Art_Museum_2020-01-12.jpg"],
  ["Yanaka_Ginza_shopping_street_Tokyo.jpg", "Teramachi_Art_Museum_2020-01-12.jpg"],
];

const FULL_URL = {
  "9/9e/Shinjuku_night.jpg": IMG.shinjuku["960"],
  "3/3f/Ginza_Wako_clock_tower.jpg": IMG.ginza["960"],
  "8/83/Sensoji-Temple_Thunder_Gate_%281520%29.jpg": IMG.asakusa["960"],
  "b/b2/Akihabara_Electric_Town_entrance.jpg": IMG.akihabara["960"],
  "5/5e/Rainbow_Bridge_%28Tokyo%29_at_night.jpg": IMG.odaiba["960"],
};

const DIR = path.join(__dirname, "..", "client", "marketing");

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const fp = path.join(dir, name);
    if (fs.statSync(fp).isDirectory()) walk(fp, out);
    else if (name.endsWith(".html")) out.push(fp);
  }
  return out;
}

function patchHtml(html) {
  let out = html;
  for (const [from, to] of REPLACEMENTS) {
    if (to === null) {
      const full = FULL_URL[from];
      if (!full) continue;
      const re = new RegExp(
        `https://upload\\.wikimedia\\.org/wikipedia/commons/thumb/${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^"'\\s)]+`,
        "g"
      );
      out = out.replace(re, full.replace(/&/g, "&amp;"));
      continue;
    }
    out = out.split(`/commons/thumb/${from}/`).join(`/commons/thumb/${to}/`);
  }
  return out;
}

function patchDestinations(html) {
  const tokyoCard = `<img src="${HERO["960"].replace(/&/g, "&amp;")}" alt="Shibuya Crossing, Tokyo" loading="lazy" style="width:100%;height:100%;object-fit:cover" />`;
  return html.replace(
    /<img src="[^"]+" alt="Shibuya Crossing, Tokyo"[^>]+\/>/,
    tokyoCard
  );
}

let files = 0;
let touched = 0;
for (const fp of walk(DIR)) {
  files++;
  const before = fs.readFileSync(fp, "utf8");
  let after = patchHtml(before);
  if (path.basename(fp) === "destinations.html") after = patchDestinations(after);
  if (after !== before) {
    fs.writeFileSync(fp, after);
    touched++;
    console.log("patched", path.relative(DIR, fp));
  }
}
console.log(`\n${files} HTML files, ${touched} patched`);
