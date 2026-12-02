// Map tab: the world at the 1836 start, every state coloured by the country that owns it. Hover over a state to see
// its name and owners; click it to select it. The map is vic3/map.png and map.json (written by extract.rb, see
// write_map there), loaded the first time this tab opens.
//
// map.png isn't a picture to show as it is: each pixel's colour is a number, the piece of the world it belongs to
// (one owner's part of a state; 0 is water). The page reads those numbers once, paints its own picture from them,
// and repaints only around the states that change when the hovered or selected state changes.
import { state } from "../state.js";
import { asset, flagHtml, esc, viewOn, fmtModifier } from "../helpers.js";
import { pin, syncHash } from "../page.js";
import { economy, loadEconomy, bName, buildingIcon } from "./economy.js";

// This tab's own state: the selected state region ("STATE_SVEALAND"), or null.
state.mapState = null;

// --- The colours ---------------------------------------------------------------------------------------------------

export const WATER = [0x9d, 0xb9, 0xc6];
const COUNTRY_BORDER = [0x2b, 0x24, 0x1b];
const NO_COLOUR = [0x88, 0x88, 0x88]; // an owner without a colour of its own
const STATE_BORDER = 0.72;            // a border between two states of one country: its colour this much darker
const HOVER = 0.3, SELECTED = 0.55;   // how much white the hovered and the selected state are mixed with

const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const darker = (rgb, f) => rgb.map(c => Math.round(c * f));
const lighter = (rgb, f) => rgb.map(c => Math.round(c + (255 - c) * f));

// --- Loading -------------------------------------------------------------------------------------------------------

// Reads a picture's pixels exactly as stored (RGBA): no colour management, which would change the numbers.
// Replaced in the tests, which have no browser to decode pictures.
export const mapIO = {
  async pixels(url) {
    const blob = await fetch(url).then(r => r.blob());
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
  },
};

let map = null, mapPromise = null;

export function loadMap() {
  if (mapPromise) return mapPromise;
  return mapPromise = Promise.all([fetch(asset("map.json")).then(r => r.json()), mapIO.pixels(asset("map.png"))])
    .then(([info, rgba]) => {
      map = prepare(info, rgba);
      paint(0, 0, map.w - 1, map.h - 1);
      if (viewOn("mapView")) renderMap();
      return map;
    });
}

// The numbers out of the picture, each piece's state, owner and colour, and the rectangle around each state.
function prepare(info, rgba) {
  const w = info.width, h = info.height;
  const piece = new Uint16Array(w * h);
  for (let i = 0; i < w * h; i++) piece[i] = rgba[i * 4] | (rgba[i * 4 + 1] << 8);
  const colours = Object.fromEntries(Object.entries(info.colors).map(([tag, hex]) => [tag, hexRgb(hex)]));
  const pieces = [null, ...info.pieces.map(([id, owner]) => ({ state: id, owner, rgb: colours[owner] || NO_COLOUR }))];

  const box = {};
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const p = pieces[piece[i]];
      if (!p) continue;
      const b = box[p.state] ??= { x0: x, y0: y, x1: x, y1: y };
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
      b.y1 = y;
    }
  }
  return {
    w, h, piece, pieces, names: info.states, box, rgba: new Uint8ClampedArray(w * h * 4), hover: null,
    traitsOf: info.traits_of || {}, traits: info.traits || {}, pops: info.pops || {}, cultures: info.cultures || {},
  };
}

// --- What the tab works out ---------------------------------------------------------------------------------------

// The piece at a pixel of the map (0 for water, or outside it), and its state region.
export const pieceAt = (x, y) => map && x >= 0 && y >= 0 && x < map.w && y < map.h ? map.piece[y * map.w + x] : 0;
export const stateAt = (x, y) => map.pieces[pieceAt(x, y)]?.state ?? null;

// The countries that own a state (most split states have two), in the order of their pieces.
const ownersOf = id => [...new Set(map.pieces.filter(p => p?.state === id).map(p => p.owner))];
const countryName = tag => state.byTag[tag]?.name || state.data.country_names?.[tag] || tag;

// The rectangle around a country's land in its home region (the region the sidebar groups it under), so Britain's
// is the British Isles rather than the whole world with Canada and India in it; a country with no land there gets
// the rectangle around all of it. The 1% of its land furthest out on each side is left out, so specks like
// Gibraltar, Malta and Heligoland don't stretch Britain's rectangle down to the Mediterranean. null for a country with
// no land on the map.
const OUTLYING = 0.01;
export function countryBox(tag) {
  const home = state.byTag[tag]?.region, regionOf = state.data.state_regions || {};
  const pieces = new Set(), homePieces = new Set();
  map.pieces.forEach((p, n) => { if (p?.owner === tag) { pieces.add(n); if (regionOf[p.state] === home) homePieces.add(n); } });
  const wanted = homePieces.size ? homePieces : pieces;
  if (!wanted.size) return null;
  const xs = [], ys = [];
  for (let i = 0; i < map.piece.length; i++) {
    if (wanted.has(map.piece[i])) { xs.push(i % map.w); ys.push(Math.floor(i / map.w)); }
  }
  if (!xs.length) return null;
  const sorted = a => Uint16Array.from(a).sort();
  const cut = Math.floor(xs.length * OUTLYING), sx = sorted(xs), sy = sorted(ys);
  return { x0: sx[cut], x1: sx[sx.length - 1 - cut], y0: sy[cut], y1: sy[sy.length - 1 - cut] };
}

// The closest zoom (1x to MAX_ZOOM) at which a box of the map still fits the view, with a little room around it. At 1x the
// map is as wide as the view, so a map pixel is viewW / mapW screen pixels.
const FIT_MARGIN = 0.85;
// Far enough in that a small country (Belgium, Britain) fills the view; a map pixel is then a few screen pixels.
export const MAX_ZOOM = 16;
export function fitZoom(box, { mapW, viewW, viewH }) {
  const perPixel = viewW / mapW, w = box.x1 - box.x0 + 1, h = box.y1 - box.y0 + 1;
  return Math.min(Math.max(FIT_MARGIN * Math.min(viewW / (w * perPixel), viewH / (h * perPixel)), 1), MAX_ZOOM);
}

// --- Painting -----------------------------------------------------------------------------------------------------

// Paints the map's own picture within a rectangle: each state in its owner's colour, water, and the borders. A pixel
// is a border when the pixel to its right or below it belongs to another state, so a border is one pixel wide.
function paint(x0, y0, x1, y1) {
  const { w, h, piece, pieces, rgba } = map;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x, p = pieces[piece[i]];
      let rgb = WATER;
      if (p) {
        const right = x + 1 < w ? pieces[piece[i + 1]] : null, below = y + 1 < h ? pieces[piece[i + w]] : null;
        if ((right && right.owner !== p.owner) || (below && below.owner !== p.owner)) rgb = COUNTRY_BORDER;
        else if ((right && right.state !== p.state) || (below && below.state !== p.state)) rgb = darker(p.rgb, STATE_BORDER);
        else rgb = p.rgb;
        const lit = p.state === state.mapState ? SELECTED : p.state === map.hover ? HOVER : 0;
        if (lit && rgb !== COUNTRY_BORDER) rgb = lighter(rgb, lit);
      }
      rgba.set(rgb, i * 4); rgba[i * 4 + 3] = 255;
    }
  }
  draw(x0, y0, x1, y1);
}

// Repaints the states whose look changed (the one hovered or selected before, and the one now), plus a pixel
// around them: the border pixels just outside a state belong to its neighbours.
function repaint(...ids) {
  for (const id of new Set(ids)) {
    const b = id && map.box[id];
    if (b) paint(Math.max(b.x0 - 1, 0), Math.max(b.y0 - 1, 0), Math.min(b.x1 + 1, map.w - 1), Math.min(b.y1 + 1, map.h - 1));
  }
}

function draw(x0, y0, x1, y1) {
  const canvas = document.getElementById("mapCanvas");
  if (canvas.width !== map.w) { canvas.width = map.w; canvas.height = map.h; }
  canvas.getContext("2d").putImageData(new ImageData(map.rgba, map.w, map.h), 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
}

// A pixel of the painted picture, as [r, g, b].
export const rgbAt = (x, y) => [...map.rgba.subarray((y * map.w + x) * 4, (y * map.w + x) * 4 + 3)];

// --- Drawing the rest ---------------------------------------------------------------------------------------------

export function renderMap() {
  document.getElementById("mapNote").textContent = state.saveInfo
    ? "The map shows the 1836 start; it doesn't read your save's borders yet." : "";
  if (!map) {
    document.getElementById("mapHover").innerHTML = `<span class="muted">Loading…</span>`;
    loadMap();
    return;
  }
  loadEconomy(); // the panel's resources and buildings; draws the page again once it arrives
  renderHover(); renderPanel();
  zoomToCountry();
}

// When the tab opens, and whenever another country is picked while it's open: zoom in on that country.
let zoomedTo = null;
function zoomToCountry() {
  const tag = state.pinned;
  if (tag === zoomedTo || !wrap.clientWidth) return; // the same country, or the tab isn't showing yet
  zoomedTo = tag;
  const box = countryBox(tag);
  if (!box) return;
  setZoom(fitZoom(box, { mapW: map.w, viewW: wrap.clientWidth, viewH: wrap.clientHeight }));
  const perPixel = canvas.clientWidth / map.w;
  wrap.scrollLeft = (box.x0 + box.x1 + 1) / 2 * perPixel - wrap.clientWidth / 2;
  wrap.scrollTop = (box.y0 + box.y1 + 1) / 2 * perPixel - wrap.clientHeight / 2;
}

function renderHover() {
  const id = map.hover;
  document.getElementById("mapHover").innerHTML = id
    ? `<b>${esc(map.names[id])}</b> · ${esc(ownersOf(id).map(countryName).join(", "))}`
    : `<span class="muted">Hover over a state to see who owns it; click it to select it.</span>`;
}

function renderPanel() {
  const id = state.mapState;
  const owners = id ? ownersOf(id) : [];
  const people = id ? populationOf(id) : null;
  document.getElementById("mapPanel").innerHTML = !id ? `<p class="empty">Click a state to see who owns it, what it can produce, and who lives there.</p>` :
    `<h2>${esc(map.names[id])}</h2>
     ${people ? `<div class="meta">${n0(people.total)} people in 1836</div>` : ""}
     <h3>${owners.length > 1 ? "Split between" : "Owned by"}</h3>
     <ul class="owners">${owners.map(tag => `<li><button data-tag="${tag}">${flagHtml({ tag, name: countryName(tag) })} ${esc(countryName(tag))}</button></li>`).join("")}</ul>` +
    traitsSection(id) + resourcesSection(id, owners) + culturesSection(people) + buildingsSection(id, owners);
}

const n0 = n => Math.round(n).toLocaleString("en");
const pct = (n, total) => `${n / total >= 0.01 ? Math.round(n / total * 100) : "<1"}%`;

// The state's traits: each one's icon and name, its bonuses (or penalties), and the techs that end it.
function traitsSection(id) {
  const traits = (map.traitsOf[id] || []).map(t => map.traits[t]).filter(Boolean);
  if (!traits.length) return "";
  return `<h3>Traits</h3>` + traits.map(t =>
    `<div class="trait"><b>${t.icon ? `<img class="ico" src="${asset(t.icon)}" alt="">` : ""}${esc(t.name)}</b>
     <ul>${t.modifiers.map(m => `<li><span>${esc(m.name)}</span><span class="v">${fmtModifier(m)}</span></li>`).join("")}</ul>
     ${t.ended_by.length ? `<p class="muted">Ends with ${esc(t.ended_by.join(" or "))}</p>` : ""}</div>`).join("");
}

// What the whole state can support (economy.json's regions): a split state shares one pool between its owners.
function resourcesSection(id, owners) {
  const r = economy?.regions[id];
  if (!r) return economy ? "" : `<h3>Resources</h3><p class="muted">Loading…</p>`;
  const item = (icon, name, value) => `<li><span>${icon}${esc(name)}</span><span class="v">${value}</span></li>`;
  const rows = [
    item("", "Arable land", n0(r.arable_land)),
    ...Object.entries(r.capped).sort((a, b) => b[1] - a[1]).map(([b, cap]) => item(buildingIcon(b), bName(b), n0(cap))),
    ...Object.entries(r.discoverable).map(([b, d]) =>
      item(buildingIcon(b), bName(b), `${n0(d.discovered)}${d.undiscovered ? ` <i class="muted">+${n0(d.undiscovered)}</i>` : ""}`)),
  ];
  return `<h3>Resources${owners.length > 1 ? ", shared by its owners" : ""}</h3><ul class="blist">${rows.join("")}</ul>` +
    (r.arable.length ? `<p class="muted crops">Farms: ${esc(r.arable.map(bName).join(", "))}</p>` : "") +
    (Object.values(r.discoverable).some(d => d.undiscovered) ? `<p class="muted crops"><i>+N</i> is still to be discovered.</p>` : "");
}

// The 1836 population by culture, all owners together, biggest first.
const CULTURES_SHOWN = 8;
function populationOf(id) {
  const byCulture = {};
  for (const list of Object.values(map.pops[id] || {})) for (const [c, n] of list) byCulture[c] = (byCulture[c] || 0) + n;
  const cultures = Object.entries(byCulture).sort((a, b) => b[1] - a[1]);
  const total = cultures.reduce((sum, [, n]) => sum + n, 0);
  return total ? { cultures, total } : null;
}

function culturesSection(people) {
  if (!people) return "";
  const { cultures, total } = people, shown = cultures.slice(0, CULTURES_SHOWN), rest = cultures.slice(CULTURES_SHOWN);
  const restSum = rest.reduce((sum, [, n]) => sum + n, 0);
  return `<h3>Cultures</h3><ul>` +
    shown.map(([c, n]) => `<li><span>${esc(map.cultures[c] || c)}</span><span><span class="k">${n0(n)}</span> <span class="v">${pct(n, total)}</span></span></li>`).join("") +
    (rest.length ? `<li><span class="muted">${rest.length} more</span><span><span class="k">${n0(restSum)}</span> <span class="v">${pct(restSum, total)}</span></span></li>` : "") +
    `</ul>`;
}

// Each owner's 1836 buildings in the state, most levels first (from economy.json, the 1836 ones even with a save
// loaded: the map is 1836's).
function buildingsSection(id, owners) {
  if (!economy) return "";
  const countries = state.base?.econCountries || economy.countries;
  const builtBy = tag => Object.entries(countries[tag]?.states.find(st => st.id === id)?.buildings || {}).sort((a, b) => b[1] - a[1]);
  const list = built => `<ul class="blist">${built.map(([b, n]) => `<li><span>${buildingIcon(b)}${esc(bName(b))}</span><span class="v">${n}</span></li>`).join("")}</ul>`;
  const withSome = owners.filter(tag => builtBy(tag).length), without = owners.filter(tag => !builtBy(tag).length);
  const parts = owners.length === 1
    ? [withSome.length ? list(builtBy(owners[0])) : `<p class="muted crops">None</p>`]
    : [...withSome.map(tag => `<h4>${esc(countryName(tag))}</h4>` + list(builtBy(tag))),
       without.length ? `<p class="muted crops">None built by ${esc(without.map(countryName).join(", "))}</p>` : ""];
  return `<h3>Buildings in 1836</h3>` + parts.join("");
}

// --- Hovering and clicking (in map pixels; the canvas's own events below turn the mouse into those) ---------------

export function hoverAt(x, y) {
  const id = stateAt(x, y), before = map.hover;
  if (id === before) return;
  map.hover = id;
  repaint(before, id);
  renderHover();
}

export function clickAt(x, y) {
  const before = state.mapState;
  state.mapState = stateAt(x, y);
  repaint(before, state.mapState);
  renderPanel();
  syncHash();
}

// --- How the rest of the page sees this tab (see allTabs in page.js) --------------------------------------------

export const mapTab = {
  view: "mapView", hash: "map",
  render: renderMap,
  ranking: () => null, // nothing to rank countries by: the sidebar ranks as on the Technology tab
};

// --- The canvas: zoom, drag to pan, hover and click ---------------------------------------------------------------

const canvas = document.getElementById("mapCanvas");
const wrap = document.getElementById("mapWrap");
let zoom = 1, drag = null;

// The map pixel under the mouse.
function pixelOf(e) {
  const r = canvas.getBoundingClientRect();
  return [Math.floor((e.clientX - r.left) / r.width * map.w), Math.floor((e.clientY - r.top) / r.height * map.h)];
}

// Zooms in or out, keeping the point under the mouse (or the middle of the view) where it is.
function setZoom(next, e) {
  next = Math.min(Math.max(next, 1), MAX_ZOOM);
  if (next === zoom) return;
  const r = wrap.getBoundingClientRect();
  const px = e ? e.clientX - r.left : r.width / 2, py = e ? e.clientY - r.top : r.height / 2;
  const fx = (wrap.scrollLeft + px) / canvas.clientWidth, fy = (wrap.scrollTop + py) / canvas.clientHeight;
  zoom = next;
  canvas.style.width = zoom * 100 + "%";
  wrap.scrollLeft = fx * canvas.clientWidth - px;
  wrap.scrollTop = fy * canvas.clientHeight - py;
}

document.getElementById("mapZoom").addEventListener("click", e => {
  const button = e.target.closest("button[data-zoom]");
  if (button) setZoom(button.dataset.zoom === "in" ? zoom * 1.5 : zoom / 1.5);
});
// A pinch on a trackpad, or the wheel with Ctrl or Cmd held, zooms; a plain wheel scrolls.
wrap.addEventListener("wheel", e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(zoom * Math.exp(-e.deltaY / 200), e);
}, { passive: false });

canvas.addEventListener("pointerdown", e => {
  drag = { x: e.clientX, y: e.clientY, left: wrap.scrollLeft, top: wrap.scrollTop, moved: false };
});
addEventListener("pointerup", () => setTimeout(() => { drag = null; }, 0));
canvas.addEventListener("pointermove", e => {
  if (!map) return;
  if (drag && e.buttons) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    wrap.scrollLeft = drag.left - dx; wrap.scrollTop = drag.top - dy;
    return;
  }
  hoverAt(...pixelOf(e));
});
canvas.addEventListener("pointerleave", () => map && hoverAt(-1, -1));
canvas.addEventListener("click", e => {
  if (!map || drag?.moved) return;
  clickAt(...pixelOf(e));
});

document.getElementById("mapPanel").addEventListener("click", e => {
  const owner = e.target.closest("[data-tag]");
  if (owner) pin(owner.dataset.tag);
});
