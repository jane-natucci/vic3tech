// js/helpers.js: escaping, number formats, asset URLs and a country's army, navy and tech counts.
import { html, until } from "./test_helper.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { state } from "../js/state.js";
import { esc, fmtModifier, asset, flagHtml, flagFile, holds, battalions, ships, menOf, catCount } from "../js/helpers.js";
import { readFileSync, existsSync } from "node:fs";
import "../js/application.js";

await until(() => state.data && html("tree"));
const country = tag => state.byTag[tag];

test("esc makes text safe to put in HTML", () => {
  assert.equal(esc(`<b>"Tom" & Jerry</b>`), "&lt;b&gt;&quot;Tom&quot; &amp; Jerry&lt;/b&gt;");
  assert.equal(esc(null), "");
  assert.equal(esc(12), "12");
});

test("fmtModifier: multipliers, throughput and price impact as percentages, everything else as a signed number", () => {
  assert.equal(fmtModifier({ key: "unit_offense_mult", value: 0.1 }), "+10%");
  assert.equal(fmtModifier({ key: "unit_morale_loss_mult", value: -0.25 }), "-25%");
  assert.equal(fmtModifier({ key: "building_iron_mine_throughput_add", value: 0.15 }), "+15%", "throughput is a percentage, as in the game");
  assert.equal(fmtModifier({ key: "state_market_access_price_impact", value: 0.05 }), "+5%");
  assert.equal(fmtModifier({ key: "unit_offense_add", value: 20 }), "+20");
  assert.equal(fmtModifier({ key: "ship_armor_add", value: -5 }), "-5");
  assert.equal(fmtModifier({ key: "ship_speed_add", value: 0.333 }), "+0.33");
});

test("asset URLs: under /vic3/, with a version (a fresh one per page load in a local preview)", () => {
  assert.match(asset("data.json"), /^\/vic3\/data\.json\?v=\d+$/);
});

test("flagHtml: the country's flag picture, its name escaped", () => {
  const h = flagHtml({ tag: "GBR", name: `Britain "UK"` });
  assert.match(h, /src="\/vic3\/flags\/s\/GBR\.png\?v=/);
  assert.match(h, /title="Britain &quot;UK&quot;"/);
});

test("holds: law conditions, with and / or / not", () => {
  const laws = new Set(["law_council_republic", "law_anarchy"]);
  assert.equal(holds(true, laws), true);
  assert.equal(holds(false, laws), false);
  assert.equal(holds(["law", "law_council_republic"], laws), true);
  assert.equal(holds(["and", ["law", "law_council_republic"], ["law", "law_monarchy"]], laws), false);
  assert.equal(holds(["or", ["law", "law_monarchy"], ["law", "law_anarchy"]], laws), true);
  assert.equal(holds(["not", ["law", "law_monarchy"]], laws), true);
  assert.equal(holds(["type", "decentralized"], laws, "decentralized"), true);
  assert.equal(holds(["not", ["type", "decentralized"]], laws, "recognized"), true);
  assert.equal(holds(["type", "decentralized"], laws), false, "no type known");
});

test("flagFile: in a save, the flag a country flies by its laws; otherwise its 1836 picture", () => {
  const saved = { saveInfo: state.saveInfo, flagVariants: state.flagVariants };
  state.flagVariants = { UKR: { d: "UKR", v: [
    ["UKR", 1, true],
    ["UKR_communist", 1500, ["law", "law_council_republic"]],
    ["UKR_fascist", 1500, ["law", "law_corporate_state"]],
    ["UKR_free_state", 1600, ["and", ["law", "law_council_republic"], ["law", "law_anarchy"]]],
  ] } };
  try {
    const ukraine = laws => ({ tag: "UKR", name: "Ukraine", laws });
    assert.equal(flagFile(ukraine(["law_council_republic"])), "UKR", "no save open: the 1836 picture");
    state.saveInfo = { date: "1920.1.1" };
    assert.equal(flagFile(ukraine(["law_council_republic"])), "v/UKR_communist");
    assert.equal(flagFile(ukraine(["law_council_republic", "law_anarchy"])), "v/UKR_free_state", "the highest priority wins");
    assert.equal(flagFile(ukraine(["law_council_republic", "law_corporate_state"])), "v/UKR_communist", "the first on a tie");
    assert.equal(flagFile(ukraine(["law_monarchy"])), "UKR", "its own flag is the <TAG> picture");
    assert.equal(flagFile({ tag: "GBR", name: "Great Britain", laws: ["law_council_republic"] }), "GBR", "a country with one flag");
    state.flagVariants.NYM = { d: "NYM", t: "decentralized", v: [["NYM", 1, true], ["NYM_centralized", 100, ["not", ["type", "decentralized"]]]] };
    const nym = type => ({ tag: "NYM", name: "Unyamwezi", laws: [], type });
    assert.equal(flagFile(nym(null)), "NYM", "no type in the save: the one in the game files");
    assert.equal(flagFile(nym("recognized")), "v/NYM_centralized", "the save's own type");
    assert.match(flagHtml(ukraine(["law_council_republic"])), /src="\/vic3\/flags\/s\/v\/UKR_communist\.png\?v=/);
  } finally {
    Object.assign(state, saved);
  }
});

// The real rules (made by extract_flags.rb; the pictures and this file aren't in git, so not in CI): with the laws
// every country has at the start, each must fly exactly the flag drawn as its 1836 picture.
const variantsFile = new URL("../vic3/flags/variants.json", import.meta.url);
test("flag rules: every 1836 country flies its 1836 flag with its 1836 laws", { skip: !existsSync(variantsFile) && "no vic3/flags/variants.json" }, () => {
  const saved = { saveInfo: state.saveInfo, flagVariants: state.flagVariants };
  state.flagVariants = JSON.parse(readFileSync(variantsFile, "utf8"));
  state.saveInfo = { date: "1836.1.1" };
  try {
    const real = JSON.parse(readFileSync(new URL("../vic3/data.json", import.meta.url), "utf8")).countries;
    const wrong = real.filter(c => flagFile(c) !== c.tag).map(c => `${c.tag} -> ${flagFile(c)}`);
    assert.deepEqual(wrong, []);
    assert.ok(Object.keys(state.flagVariants).length > 100);
  } finally {
    Object.assign(state, saved);
  }
});

test("battalions, ships and men", () => {
  assert.equal(battalions(country("GBR")), 12);
  assert.equal(ships(country("GBR")), 8);
  assert.equal(menOf(country("GBR")), 12000, "1,000 men a battalion at the start");
  assert.equal(menOf({ ...country("GBR"), men: 9500 }), 9500, "a save's real manpower when it has one");
});

test("catCount: a country's techs in one category", () => {
  assert.equal(catCount(country("GBR"), "military"), 4);
  assert.equal(catCount(country("GBR"), "production"), 1);
  assert.equal(catCount(country("JAP"), "military"), 0);
});
