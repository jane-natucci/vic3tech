// js/views/map.js: the world map, each state coloured by its owner; hover a state to name it, click it to select it.
import { html, fire, until } from "../test_helper.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapPixels } from "../fixtures/data.js";
import { state } from "../../js/state.js";
import { showView, parseHash } from "../../js/page.js";
import { mapIO, loadMap, pieceAt, stateAt, rgbAt, hoverAt, clickAt, countryBox, fitZoom, MAX_ZOOM, WATER } from "../../js/views/map.js";
import { economy, loadEconomy } from "../../js/views/economy.js";
import "../../js/application.js";

// The picture itself needs a browser to decode; the tests hand over its pixels directly.
mapIO.pixels = async () => mapPixels();

await until(() => state.data && html("tree"));
showView("mapView");
const whileLoading = html("mapHover");
await loadMap();
await loadEconomy();

const light = ([r, g, b]) => r + g + b;

test("the tab says Loading… until the map arrives", () => {
  assert.match(whileLoading, /Loading…/);
});

test("each pixel belongs to a piece of a state, or to the water", () => {
  assert.equal(pieceAt(0, 0), 1);
  assert.equal(pieceAt(3, 1), 3);
  assert.equal(pieceAt(1, 1), 0);
  assert.equal(stateAt(2, 0), "STATE_BRETLAND");
  assert.equal(stateAt(3, 0), "STATE_BRETLAND");
  assert.equal(stateAt(2, 2), null);
  assert.equal(stateAt(-1, 0), null);
  assert.equal(stateAt(4, 0), null);
});

test("states are coloured by their owner, water in the water colour", () => {
  assert.deepEqual(rgbAt(0, 0), [0xc8, 0x1e, 0x1e]);
  assert.deepEqual(rgbAt(1, 1), WATER);
});

test("a border between two states is drawn darker, and darker still between two countries", () => {
  const inside = rgbAt(0, 0), stateBorder = rgbAt(1, 0), countryBorder = rgbAt(2, 0);
  assert.ok(light(stateBorder) < light(inside), "Avalon | Bretland, both British");
  assert.ok(stateBorder[0] > stateBorder[2], "still Britain's red");
  assert.ok(light(countryBorder) < light(stateBorder), "British Bretland | French Bretland");
});

test("hovering a state names it and its owners, and lights it up", () => {
  const before = light(rgbAt(3, 1));
  hoverAt(3, 1);
  assert.match(html("mapHover"), /Bretland/);
  assert.match(html("mapHover"), /Great Britain, France/);
  assert.ok(light(rgbAt(3, 1)) > before);
  hoverAt(1, 1);
  assert.doesNotMatch(html("mapHover"), /Bretland/);
  assert.equal(light(rgbAt(3, 1)), before);
});

test("clicking a state selects it: the panel names it and each owner", () => {
  clickAt(0, 2);
  assert.equal(state.mapState, "STATE_KYUSHU");
  assert.match(html("mapPanel"), /<h2>Kyushu<\/h2>/);
  assert.match(html("mapPanel"), /data-tag="JAP"/);
  assert.match(html("mapPanel"), /Japan/);
  assert.match(location.hash, /\/map$/);

  clickAt(2, 0);
  assert.match(html("mapPanel"), /Bretland/);
  assert.match(html("mapPanel"), /data-tag="GBR"[\s\S]*data-tag="FRA"/);
});

test("the selected state stays lit after the mouse leaves it", () => {
  clickAt(0, 0);
  const selected = light(rgbAt(0, 0));
  hoverAt(1, 1);
  assert.equal(light(rgbAt(0, 0)), selected);
  assert.ok(selected > light([0xc8, 0x1e, 0x1e]));
});

test("the panel shows the state's traits with their bonuses, and what ends a bad one", () => {
  clickAt(0, 0);
  const panel = html("mapPanel");
  assert.match(panel, /Good Soils/);
  assert.match(panel, /Agriculture Throughput[\s\S]*\+10%/);
  assert.match(panel, /Malaria[\s\S]*Quinine/);
  assert.match(panel, /traits\/good_soils\.png/);
});

test("the panel shows the state's resources: arable land, crops, caps and undiscovered amounts", () => {
  clickAt(0, 0);
  const panel = html("mapPanel");
  assert.match(panel, /Arable land[\s\S]*>40</);
  assert.match(panel, /Wheat Farms/);
  assert.match(panel, /Iron Mines[\s\S]*>20</);
  assert.match(panel, /Gold Mines[\s\S]*1[\s\S]*\+4/);
});

test("the panel shows the 1836 population by culture, biggest first, with shares", () => {
  clickAt(0, 0);
  const panel = html("mapPanel");
  assert.match(panel, /400,000/);
  assert.match(panel, /Avalonian[\s\S]*75%[\s\S]*Welsh[\s\S]*25%/);

  clickAt(2, 0); // Bretland: Britain's and France's Bretons add up
  assert.match(html("mapPanel"), /Breton[\s\S]*200,000[\s\S]*French/);
});

test("the panel shows each owner's 1836 buildings in the state", () => {
  clickAt(0, 0);
  assert.match(html("mapPanel"), /Textile Mills[\s\S]*>5</);
  clickAt(2, 0);
  const panel = html("mapPanel");
  assert.match(panel, /Great Britain[\s\S]*Iron Mines[\s\S]*>4<[\s\S]*France[\s\S]*Wheat Farms[\s\S]*>6</);
});

test("owners of a split state with no buildings there share one line", () => {
  const ecoGbr = economy.countries.GBR.states.find(st => st.id === "STATE_BRETLAND");
  const saved = ecoGbr.buildings; ecoGbr.buildings = {};
  clickAt(2, 0);
  ecoGbr.buildings = saved;
  assert.match(html("mapPanel"), /None built by Great Britain/);
  assert.doesNotMatch(html("mapPanel"), /<h4>Great Britain/);
});

test("clicking an owner in the panel pins that country", () => {
  clickAt(2, 0);
  fire("mapPanel", "click", { dataset: { tag: "FRA" }, matches: ["data-tag"] });
  assert.equal(state.pinned, "FRA");
});

test("clicking the water clears the selection", () => {
  clickAt(0, 0);
  clickAt(1, 1);
  assert.equal(state.mapState, null);
  assert.match(html("mapPanel"), /Click a state/);
});

test("a country's box: its own pieces in its home region, not its colonies", () => {
  // Britain: Avalon (0,0 0,1 1,0) and its part of Bretland (2,0); France: its part of Bretland (3,0 3,1).
  assert.deepEqual(countryBox("GBR"), { x0: 0, y0: 0, x1: 2, y1: 1 });
  assert.deepEqual(countryBox("FRA"), { x0: 3, y0: 0, x1: 3, y1: 1 });
  assert.equal(countryBox("XXX"), null);
  // Japan's home region is Asia, where Kyushu is; with no state there, all its land counts.
  assert.deepEqual(countryBox("JAP"), { x0: 0, y0: 2, x1: 1, y1: 2 });
  state.data.countries.find(c => c.tag === "JAP").region = "europe";
  assert.deepEqual(countryBox("JAP"), { x0: 0, y0: 2, x1: 1, y1: 2 });
  state.data.countries.find(c => c.tag === "JAP").region = "asia";
});

test("the zoom that fits a box: as close as it fits, between 1x and 16x", () => {
  // A 4096x1808 map shown 1000 px wide at 1x: 0.244 screen px per map px.
  const view = { mapW: 4096, viewW: 1000, viewH: 600 };
  const z = fitZoom({ x0: 1500, y0: 300, x1: 2499, y1: 799 }, view); // 1000 x 500 map px: 244 x 122 screen px at 1x
  assert.ok(z > 3 && z < 4.2, `zoomed in about as far as the width allows (${z})`);
  assert.ok(1000 * z * 1000 / 4096 <= 1000 && 500 * z * 1000 / 4096 <= 600, "and it still fits");
  assert.equal(fitZoom({ x0: 0, y0: 0, x1: 4095, y1: 1807 }, view), 1, "never below 1x");
  assert.equal(fitZoom({ x0: 10, y0: 10, x1: 12, y1: 12 }, view), MAX_ZOOM, "never above the most it zooms");
  assert.equal(MAX_ZOOM, 16);
});

test("the address #TAG/map opens the Map tab", () => {
  location.hash = "#JAP/map";
  assert.equal(parseHash().view, "mapView");
});
