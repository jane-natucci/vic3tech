// js/header.js: the open country's name, flag and headline numbers.
import { html, fire, until, element } from "./test_helper.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { state } from "../js/state.js";
import { render } from "../js/page.js";
import "../js/application.js";

await until(() => state.data && html("current"));
const text = h => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const statsTitle = () => /class="cstats" title="([^"]*)"/.exec(html("current"))[1];

test("the header: name, tech counts by category, battalions, ships, and the starting-tech tier", () => {
  assert.equal(text(html("current")), "Great Britain Tech 1 / 4 / 1 · 12 battalions · 8 ships Tech tier 1");
  assert.equal(statsTitle(), "1 production · 4 military · 1 society techs · 12 battalions · 8 ships (tech: production / military / society)");
  assert.match(html("current"), /<span class="pill" title="Which starting-tech package the game gives this country">Tech tier 1<\/span>/);
});

test("a country from a save: no tier, and its prestige and GDP", () => {
  const gbr = state.byTag.GBR;
  Object.assign(gbr, { tier: null, prestige: 1234.4, gdp: 98_760_000 });
  try {
    render();
    assert.equal(text(html("current")), "Great Britain Tech 1 / 4 / 1 · 12 battalions · 8 ships · 1,234 prestige · £98.8M");
    assert.match(statsTitle(), /8 ships · 1,234 prestige · £98\.8M GDP \(tech:/);
  } finally {
    Object.assign(gbr, { tier: 1 }); delete gbr.prestige; delete gbr.gdp;
    render();
  }
});

test("hovering a country in the sidebar previews it in the header, until the pointer leaves", () => {
  fire("aside", "mouseover", { matches: [".country"], dataset: { tag: "FRA" } });
  assert.equal(state.preview, "FRA");
  assert.match(text(html("current")), /^France .* preview$/);
  fire("aside", "mouseleave");
  assert.equal(state.preview, null);
  assert.match(text(html("current")), /^Great Britain/);
});

test("clicking the corner flag, or Enter on it, opens the Flags page on that country", () => {
  location.hash = "";
  fire("cornerFlag", "click");
  assert.equal(location.hash, "#GBR/flags/country");

  location.hash = "";
  const keys = [];
  for (const fn of element("cornerFlag").listeners.keydown) {
    fn({ key: "Enter", preventDefault: () => keys.push("Enter") });
    fn({ key: "a", preventDefault: () => keys.push("a") });
  }
  assert.deepEqual(keys, ["Enter"]);
  assert.equal(location.hash, "#GBR/flags/country");
  location.hash = "";
});

test("Back from the Flags page returns to the tab the corner flag was clicked on", () => {
  location.hash = "#GBR";
  fire("cornerFlag", "click");
  const remembered = history.state;
  assert.deepEqual(remembered, { view: "techView" });
  fire("window", "hashchange");
  assert.ok(element("flagView").classList.contains("on"));

  // Back: the browser restores the earlier address and its remembered state.
  location.hash = "#GBR"; history.state = remembered;
  fire("window", "hashchange");
  assert.ok(element("techView").classList.contains("on"));
  assert.ok(!element("flagView").classList.contains("on"));
  history.state = null; location.hash = "";
});

test("the small flag in the country bar (phones) opens the Flags page too, the rest of the bar doesn't", () => {
  location.hash = "#GBR";
  fire("current", "click", { matches: [".flag"] });
  assert.equal(location.hash, "#GBR/flags/country");

  location.hash = "#GBR";
  fire("current", "click", { matches: [".cname"] });
  assert.equal(location.hash, "#GBR");
  history.state = null; location.hash = "";
});
