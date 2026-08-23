"use strict";

const THEME_LABELS = {
  thriller: "Thriller",
  sci_fi: "Sci-Fi",
  fantasy: "Fantasy",
  horror: "Horror",
  mystery: "Mystery",
  crime: "Crime",
  gangster: "Gangster",
  espionage: "Espionage",
  survival: "Survival",
  post_apocalyptic: "Post-apocalyptic",
  historical: "Historical / Period",
  samurai: "Samurai",
  romance: "Romance",
  western: "Western",
  political: "Political",
  psychological: "Psychological",
  medical: "Medical",
  action: "Action",
  dark_comedy: "Dark Comedy",
  comedy: "Comedy",
  family: "Family",
};

const FAITH_BASED_PATTERN =
  /\b(?:christianity|christian faith|jesus christ|jesus|bible|biblical|gospel|apostle|messiah|nazareth|new testament|old testament|sermon on the mount|belief in god|religion|religious film|disciple|salvation|parables|pharisee|jerusalem|galilee|faith)\b/i;

function looksFaithBased(show) {
  const overview = String(show?.overview || show?.synopsis || "");
  const keywords = normalizeKeywords(show?.keywords).join(" ");
  const blob = `${overview} ${keywords}`;
  const hits = blob.match(
    /\b(?:christianity|christian|jesus|bible|biblical|gospel|apostle|messiah|nazareth|testament|sermon|religion|religious|disciple|salvation|parable|pharisee|jerusalem|galilee|faith)\b/gi
  );
  return (hits?.length || 0) >= 2 || FAITH_BASED_PATTERN.test(blob);
}

const RULES = {
  thriller: [
    [/\brace against time\b|\bdeadly conspiracy\b|\bdangerous conspiracy\b|\bruthless killers?\b|\bserial killers?\b|\bhunted by\b|\bfight for (?:his|her|their) life\b/i, 0.72],
    [/\bconspirac(?:y|ies)\b|\bkillers?\b|\bassassin(?:ation)?\b|\bhostage\b|\bterrorist\b|\bdisappearance\b|\bdeadly secret\b/i, 0.5],
    [/\bdangerous secret\b|\bcat[- ]and[- ]mouse\b|\bcover[- ]up\b|\bdesperate escape\b/i, 0.5],
  ],
  sci_fi: [
    [/\bscience fiction\b|\bsci[- ]fi\b|\bspace colony\b|\bspace station\b|\binterstellar\b|\btime travel\b|\balternate reality\b|\bparallel universe\b/i, 0.78],
    [/\b(?:android|alien|extraterrestrial|spaceship|cyborg|clon(?:e|ing)|terraform(?:ing)?)s?\b|\bartificial intelligence\b/i, 0.62],
    [/\bswept back in time\b|\bmemories (?:have been|are) surgically (?:divided|altered)\b|\bmemory implantation\b/i, 0.68],
    [/\bdystopi(?:a|an)\b|\bfuturistic\b|\bpost[- ]apocalyptic\b|\bpost[- ]pandemic\b/i, 0.52],
  ],
  fantasy: [
    [/\b(?:magic|magical|dragon|witch|wizard|sorcerer|faerie|fairy|enchanted|mythical)\b/i, 0.68],
    [/\bkingdom of\b|\bancient prophecy\b|\bchosen one\b|\bdemons? and gods?\b/i, 0.58],
  ],
  horror: [
    [/\b(?:zombie|undead|infected|possessed|demonic|haunted|exorcism|vampire|werewolf)s?\b/i, 0.72],
    [/\bsupernatural terror\b|\bterrifying creature\b|\bbody horror\b|\bnightmare(?:ish)?\b|\bslasher\b/i, 0.68],
    [/\bdeadly virus\b|\bmutant fungus\b|\bmonstrous\b|\bmacabre\b/i, 0.5],
  ],
  mystery: [
    [/\bunsolved (?:murder|case|mystery)\b|\bmysterious disappearance\b|\bunexplained (?:event|death|phenomenon)\b/i, 0.72],
    [/\bmystery\b|\binvestigat(?:e|es|ing|ion)\b|\bwhodunnit\b|\benigma\b|\bdie mysteriously\b|\buncover (?:shocking |dark )?secrets\b/i, 0.5],
  ],
  crime: [
    [/\borganized crime\b|\bdrug cartel\b|\bcrime family\b|\bcriminal underworld\b|\bheist\b/i, 0.72],
    [/\bdetective\b|\bmurder investigation\b|\bgangster\b|\bmafia\b|\bcriminal\b/i, 0.5],
  ],
  gangster: [
    [/\bcrime family\b|\bmob family\b|\bmob war\b|\bgang war\b|\bgangster war\b|\borganized crime\b|\bcriminal underworld\b/i, 0.9],
    [/\b(?:mafia|mobsters?|gangsters?|cartel)\b|\bdrug trafficking\b/i, 0.78],
    [/\bmob\b|\bcapo\b|\bconsigliere\b|\bfixer\b/i, 0.55],
  ],
  espionage: [
    [/\b(?:CIA|MI6|KGB|MI5)\b|\bintelligence agency\b|\bsecret agent\b|\bdouble agent\b/i, 0.82],
    [/\bspy\b|\bespionage\b|\bundercover agent\b|\bcovert operation\b|\bintelligence officer\b/i, 0.7],
  ],
  survival: [
    [/\bfight to survive\b|\bstruggle to survive\b|\bsurvival\b|\bstranded\b|\bshipwrecked\b/i, 0.72],
    [/\bpost[- ]apocalyptic\b|\bpost[- ]pandemic\b|\bcivilization (?:has )?(?:collapsed|fallen|been destroyed)\b/i, 0.62],
    [/\bscarce resources\b|\bhostile wilderness\b|\bbrutal circumstances\b/i, 0.48],
  ],
  post_apocalyptic: [
    [/\bpost[- ]apocalyptic\b|\bpost[- ]pandemic\b|\bafter the apocalypse\b/i, 0.9],
    [/\bcivilization (?:has )?(?:collapsed|fallen|been destroyed)\b|\bcollapse of civilization\b|\bworld after (?:a|the) (?:pandemic|catastrophe|war)\b/i, 0.78],
    [/\bruined and (?:toxic|deadly) future\b|\btoxic future\b|\blast survivors? (?:on|of) earth\b/i, 0.68],
    [/\bpandemic\b|\bglobal catastrophe\b|\bapocalyptic\b/i, 0.46],
  ],
  historical: [
    [/\bperiod drama\b|\bhistorical drama\b|\b(?:victorian|regency|georgian|medieval) (?:era|england|society)\b/i, 0.78],
    [/\b(?:18th|19th|early 20th) century\b|\bworld war (?:i|ii|one|two)\b|\bduring the reign of\b/i, 0.64],
    [/\b(?:in|from|to) 1[5-8]\d{2}\b/i, 0.54],
  ],
  samurai: [
    [/\bsamurai\b|\bjidaigeki\b|\bsengoku period\b|\bfeudal japan\b|\bshogun\b|\bshōgun\b/i, 0.9],
    [/\bbushido\b|\broning?\b|\bdaimyo\b|\bshogunate\b|\bedo period\b/i, 0.72],
  ],
  romance: [
    [/\bfall(?:s|ing)? in love\b|\blove story\b|\bromantic relationship\b|\bforbidden love\b/i, 0.7],
    [/\bromance\b|\bromantic\b|\bsoulmate\b|\blovers?\b|\bpassionate affair\b/i, 0.5],
  ],
  western: [
    [/\bwild west\b|\bamerican frontier\b|\bfrontier family\b|\bwestern\b|\bneo[- ]western\b|\bgunslinger\b|\bcowboy\b|\bcattle ranch\b|\brange war\b/i, 0.74],
    [/\branch(?:er|ing)?\b/i, 0.24],
    [/\bcattle\b/i, 0.24],
    [/\boutlaws?\b/i, 0.24],
    [/\bhomestead(?:er|ing)?\b/i, 0.24],
    [/\bfrontier\b|\bmountain west\b/i, 0.24],
  ],
  political: [
    [/\bpolitical intrigue\b|\bpresidential campaign\b|\bwhite house\b|\bparliament\b|\bprime minister\b/i, 0.7],
    [/\bgovernment conspiracy\b|\bpolitical power\b|\belection campaign\b|\bdiplomat(?:ic)?\b/i, 0.54],
  ],
  psychological: [
    [/\bpsychological thriller\b|\bfractured psyche\b|\bunreliable narrator\b|\bmental breakdown\b|\bobsession\b/i, 0.72],
    [/\bidentity crisis\b|\bmanipulation\b|\bparanoia\b|\bmemory loss\b|\bpsychological trauma\b|\bchildhood trauma\b|\bemotional trauma\b/i, 0.46],
  ],
  medical: [
    [/\bmedical drama\b|\btrauma (?:medical )?center\b|\bemeragency department\b|\bemeragency room\b|\bteaching hospital\b/i, 0.88],
    [/\bmedical procedural\b|\bclinical\b|\battending physician\b|\bmedical residency\b|\bintensiv(?:e care|ist)\b/i, 0.78],
    [/\bhospital\b|\bsurgeons?\b|\bphysicians?\b|\bparamedics?\b|\bER\b|\bICU\b/i, 0.52],
  ],
  action: [
    [/\baction[- ]packed\b|\bcombat\b|\bbattle\b|\bmercenar(?:y|ies)\b|\bspecial forces\b/i, 0.62],
    [/\bwarrior\b|\brelentless pursuit\b|\brescue mission\b/i, 0.48],
  ],
  dark_comedy: [
    [/\bdark comedy\b|\bblack comedy\b|\bwickedly funny\b|\bsatirical thriller\b/i, 0.88],
    [/\bsatir(?:e|ical)\b|\bmorbid humor\b|\bcomic violence\b/i, 0.52],
  ],
  comedy: [
    // Bare "hilarious" is a noisy TMDB keyword on non-comedies (Landman, HotD).
    [/\bcomedy\b|\bcomedic\b|\bsitcom\b|\bstand-?up comedy\b/i, 0.62],
    [/\bsketch comedy\b|\bromantic comedy\b|\bcomedy series\b/i, 0.55],
  ],
  family: [
    [/\bfamily adventure\b|\bfor the whole family\b|\bcoming[- ]of[- ]age\b/i, 0.58],
  ],
};

const GENRE_MAP = {
  Mystery: [["mystery", 0.82]],
  Crime: [["crime", 0.82]],
  Comedy: [["comedy", 0.82]],
  Family: [["family", 0.82]],
  Western: [["western", 0.86]],
  Romance: [["romance", 0.78]],
  History: [["historical", 0.82]],
  "War & Politics": [["political", 0.6], ["action", 0.32]],
  "Action & Adventure": [["action", 0.62]],
  "Sci-Fi & Fantasy": [["sci_fi", 0.3], ["fantasy", 0.3]],
};

function normalizeKeywords(values) {
  const source = Array.isArray(values)
    ? values
    : Array.isArray(values?.results)
      ? values.results.map((row) => row?.name)
      : [];
  return [...new Set(source.map((value) => String(value || "").trim().toLowerCase()).filter(Boolean))];
}

function inferThemes(show, options = {}) {
  const threshold = Number(options.threshold ?? 0.45);
  const overview = String(show?.overview || show?.synopsis || "");
  const title = String(show?.name || "");
  const keywords = normalizeKeywords(show?.keywords);
  const keywordText = keywords.join(" · ");
  const rows = new Map();

  function add(key, amount, evidence) {
    if (!THEME_LABELS[key] || !(amount > 0)) return;
    const row = rows.get(key) || { key, label: THEME_LABELS[key], strength: 0, evidence: [] };
    row.strength += amount;
    if (evidence && !row.evidence.includes(evidence)) row.evidence.push(evidence);
    rows.set(key, row);
  }

  for (const genre of show?.genres || []) {
    for (const [key, weight] of GENRE_MAP[genre] || []) {
      // TMDB tags faith dramas like The Chosen as Action & Adventure; that
      // falsely links them to school-action shows (Weak Hero) via Action theme.
      if (key === "action" && looksFaithBased(show)) continue;
      add(key, weight, `genre: ${genre}`);
    }
  }

  for (const [key, rules] of Object.entries(RULES)) {
    for (const [pattern, weight] of rules) {
      const overviewMatch = overview.match(pattern);
      if (overviewMatch) add(key, weight, `synopsis: ${overviewMatch[0]}`);
      const keywordMatch = keywordText.match(pattern);
      if (keywordMatch) add(key, Math.min(0.9, weight + 0.14), `keyword: ${keywordMatch[0]}`);
      // Titles are supporting evidence only and cannot independently clear the threshold.
      const titleMatch = title.match(pattern);
      if (titleMatch) add(key, Math.min(0.22, weight * 0.3), `title: ${titleMatch[0]}`);
    }
  }

  const westernKeyword = keywords.find((keyword) =>
    /^(?:western|neo[- ]western|contemporary western|wild west|american frontier|frontier|cowboy|outlaw|cattle ranch|range war|homestead)$/.test(keyword)
  );
  if (westernKeyword) {
    const current = rows.get("western")?.strength || 0;
    add("western", Math.max(0, 0.6 - current), `keyword: ${westernKeyword}`);
  }

  const medicalKeyword = keywords.find((keyword) =>
    /^(?:medical drama|medical procedural|hospital|emergency department|emergency room|trauma center|clinical|surgeon|physician|residency)$/.test(keyword)
  );
  if (medicalKeyword) {
    const current = rows.get("medical")?.strength || 0;
    add("medical", Math.max(0, 0.7 - current), `keyword: ${medicalKeyword}`);
  }

  const gangsterKeyword = keywords.find((keyword) =>
    /^(?:crime family|mob family|gangster|mafia|mob war|gang war|organized crime|drug trafficking|cartel)$/.test(keyword)
  );
  if (gangsterKeyword) {
    const current = rows.get("gangster")?.strength || 0;
    add("gangster", Math.max(0, 0.72 - current), `keyword: ${gangsterKeyword}`);
  }

  const samuraiKeyword = keywords.find((keyword) =>
    /^(?:samurai|jidaigeki|sengoku period|feudal japan|shogun|shōgun|edo period|bushido)$/.test(keyword)
  );
  if (samuraiKeyword) {
    const current = rows.get("samurai")?.strength || 0;
    add("samurai", Math.max(0, 0.75 - current), `keyword: ${samuraiKeyword}`);
  }

  if (looksFaithBased(show)) {
    const current = rows.get("historical")?.strength || 0;
    add("historical", Math.max(0, 0.7 - current), "derived: faith / biblical setting");
  }

  // Deterministic implications only after a source theme has enough direct evidence.
  if ((rows.get("post_apocalyptic")?.strength || 0) >= threshold) {
    add("survival", 0.5, "derived: post-apocalyptic setting");
    add("sci_fi", 0.48, "derived: speculative collapsed world");
  }
  if (
    (rows.get("post_apocalyptic")?.strength || 0) >= threshold &&
    (rows.get("survival")?.strength || 0) >= threshold
  ) {
    add("thriller", 0.46, "derived: post-apocalyptic survival stakes");
  }
  if ((rows.get("espionage")?.strength || 0) >= threshold) {
    add("thriller", 0.48, "derived: espionage stakes");
  }
  if ((rows.get("dark_comedy")?.strength || 0) >= threshold) {
    add("comedy", 0.46, "derived: dark comedy");
  }

  return [...rows.values()]
    .map((row) => ({
      key: row.key,
      label: row.label,
      confidence: Math.round(Math.min(1, row.strength) * 100) / 100,
      evidence: row.evidence.slice(0, 4),
    }))
    .filter((row) => row.confidence >= threshold)
    .sort((a, b) => b.confidence - a.confidence || a.label.localeCompare(b.label));
}

function themeKeys(show, options) {
  return inferThemes(show, options).map((theme) => theme.key);
}

module.exports = {
  THEME_LABELS,
  inferThemes,
  looksFaithBased,
  themeKeys,
  normalizeKeywords,
};
