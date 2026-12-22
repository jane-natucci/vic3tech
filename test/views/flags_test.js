// js/views/flags.js: which flag the game picks, the conditions in words, the matrix and one country's flags.
import { html, fire, until } from "../test_helper.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { state } from "../../js/state.js";
import { showView } from "../../js/page.js";
import { winner, flagName, flagPath, flagsOf, condHtml, GOVERNMENTS } from "../../js/views/flags.js";
import "../../js/application.js";

await until(() => state.data && html("tree"));
showView("flagView");
await until(() => state.flagVariants && html("flagBody").includes("flag-matrix"));
const gbr = () => state.flagVariants.GBR;

test("winner: the valid flag with the highest priority", () => {
  assert.equal(winner(gbr(), ["law_monarchy"]), "GBR");
  assert.equal(winner(gbr(), ["law_parliamentary_republic"]), "GBR_republic");
  assert.equal(winner(gbr(), ["law_presidential_republic", "law_autocracy"]), "GBR_dictatorship", "16 beats 15");
  assert.equal(winner(gbr(), ["law_council_republic", "law_single_party_state"]), "GBR_communist");
});

test("flag names and pictures: the usual flag is <TAG>.png, the others v/", () => {
  assert.equal(flagName("GBR", "GBR"), "Standard flag");
  assert.equal(flagName("GBR", "GBR_republic"), "Republic");
  assert.equal(flagName("GER", "GBR"), "Flag of Great Britain");
  assert.equal(flagPath("GBR", "GBR"), "GBR.png");
  assert.equal(flagPath("GBR", "GBR_communist", true), "s/v/GBR_communist.png");
  assert.deepEqual(flagsOf("GBR"), ["GBR", "GBR_republic", "GBR_dictatorship", "GBR_communist"]);
});

test("conditions in words: brackets inside an 'and', known groups of laws by name", () => {
  assert.equal(condHtml(true), "Always: the flag to fall back on");
  assert.equal(condHtml(["law", "law_monarchy"]), "<b>Monarchy</b>");
  assert.equal(condHtml(["not", ["law", "law_monarchy"]]), "not <b>Monarchy</b>");
  assert.equal(condHtml(["and", ["or", ["law", "law_monarchy"], ["law", "law_x"]], ["law", "law_y"]]), "(<b>Monarchy</b> or <b>x</b>) and <b>y</b>");
  assert.equal(condHtml(["or", ["law", "law_monarchy"], ["law", "law_chiefdom"], ["law", "law_social_monarchy"]]), "<b>a monarchy or chiefdom</b>");
  assert.match(condHtml(["or", ["and", ["law", "law_a"], ["law", "law_b"]], ["law", "law_c"]]), /^any of:<ul><li><b>a<\/b> and <b>b<\/b><\/li><li><b>c<\/b><\/li><\/ul>$/);
});

test("the matrix: countries with more than one flag, the flag for each government", () => {
  assert.equal(location.hash, "#GBR/flags/matrix");
  const body = html("flagBody");
  assert.deepEqual([...body.matchAll(/data-flag-tag="(\w+)"/g)].map(m => m[1]), ["GBR", "GER"], "France has one flag, most flags first");
  const gbrRow = body.match(/<tr data-flag-tag="GBR">([\s\S]*?)<\/tr>/)[1];
  const flags = [...gbrRow.matchAll(/flags\/(s\/[\w/]+)\.png/g)].map(m => m[1]);
  assert.equal(flags.length, 1 + GOVERNMENTS.length);
  assert.deepEqual(flags, ["s/GBR", "s/GBR", "s/GBR", "s/v/GBR_republic", "s/v/GBR_dictatorship", "s/GBR", "s/v/GBR_communist", "s/GBR"]);
  assert.match(gbrRow, /class="alt" data-flag-name="Communist"/);
  assert.match(body, /<tr data-flag-tag="GER">[\s\S]*?class="none"[^>]*>—/, "no 1836 flag for a country formed later");
  assert.deepEqual([...html("countries").matchAll(/data-tag="(\w+)"/g)].map(m => m[1]), ["GBR", "FRA"], "sidebar ranked by different flags");
  assert.match(html("countries"), /by different flags/);
});

test("one country: its flags by priority, the one it flies marked", () => {
  fire("flagBody", "click", { matches: ["[data-flag-tag]"], dataset: { flagTag: "GBR" } });
  assert.equal(location.hash, "#GBR/flags/country");
  const body = html("flagBody");
  assert.deepEqual([...body.matchAll(/<figcaption><b>([^<]+)/g)].map(m => m[1]), ["Communist", "Dictatorship", "Republic", "Standard flag"]);
  assert.match(body, /<figure class="flag-card now">\s*<img src="\/vic3\/flags\/GBR\.png[^"]*" alt="Standard flag"/);
  assert.match(body, /Flies it in 1836/);
});

test("a country formed during a game opens from the matrix without changing the pinned one", () => {
  state.flagKind = "matrix";
  fire("flagBody", "click", { matches: ["[data-flag-tag]"], dataset: { flagTag: "GER" } });
  assert.equal(state.pinned, "GBR");
  assert.match(html("flagTabs"), /data-flag-kind="country" class="on">Germany</);
  assert.match(html("flagBody"), /<b>Germany<\/b> has 2 flags/);
  assert.match(html("flagBody"), /When not <b>Monarchy<\/b>/);
  assert.doesNotMatch(html("flagBody"), /Flies it/, "Germany doesn't exist in 1836");
});
