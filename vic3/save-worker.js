// Reads a melted (plaintext) Victoria 3 save in the visitor's browser and
// posts back a small per-country summary -- techs, army, navy, states with
// their buildings -- for the Vic3 page to show instead of the 1836 data.
// Nothing is uploaded anywhere.
//
// The reading itself is Rust, compiled to WebAssembly (save-reader/, built
// into save_reader.js and save_reader_bg.wasm here by bin/build-save-reader):
// the file streams through it as it comes off the disk, and it hands back the
// records of the few sections the page uses. summarize() below turns those
// into the summary.

// The glue and the module are loaded with this worker's own ?v=, so a deploy
// never mixes a new worker with an old module. On localhost only, a debug
// build (bin/build-save-reader --debug, in save-reader/debug/) is used
// instead when there is one, so DevTools can show lib.rs.
const version = self.location?.search || "";
let module = `save_reader_bg.wasm${version}`;
if (self.location?.hostname === "localhost") {
  try {
    self.importScripts("/save-reader/debug/save_reader.js");
    module = "/save-reader/debug/save_reader_bg.wasm";
  } catch { /* no debug build: the normal one below */ }
}
if (typeof wasm_bindgen === "undefined") self.importScripts?.(`save_reader.js${version}`);
const ready = () => wasm_bindgen({ module_or_path: module });

self.onmessage = async ({ data: file }) => {
  try {
    self.postMessage({ type: "done", summary: await read(file) });
  } catch (e) {
    self.postMessage({ type: "error", message: e.message || String(e) });
  }
};

async function read(file) {
  // A melted save is text right after its one-line "SAV..." header; a binary
  // (or zipped binary) save has control bytes there. The header line itself
  // is short, so look at the first few hundred bytes, not the first line.
  const start = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  if (start.some(b => b === 0 || (b < 9) || (b > 13 && b < 32))) {
    throw new Error("This save is still binary. Melt it on pdx.tools first (open the save there, then \"Melt\").");
  }

  await ready();
  const reader = new wasm_bindgen.Reader();
  try {
    const stream = file.stream().getReader();
    let bytes = 0, lastReport = 0;
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      reader.feed(value);
      bytes += value.length;
      if (bytes - lastReport > 8e6) { lastReport = bytes; self.postMessage({ type: "progress", done: bytes / file.size }); }
    }
    const out = JSON.parse(reader.finish());
    if (!out.date) throw new Error("This doesn't look like a melted Victoria 3 save (no date found). Binary saves need melting on pdx.tools first.");
    return summarize(out);
  } finally {
    reader.free();
  }
}

// Everything keyed by country tag, only countries that still own land.
function summarize(o) {
  const byId = {};
  for (const [id, c] of Object.entries(o.countries)) {
    byId[id] = { tag: c.tag, capitalRegion: o.states[c.capital]?.region || null, prestige: c.prestige, gdp: c.gdp,
                 techs: o.techs[id] || [], laws: o.laws[id] || [], army: {}, navy: {}, states: [] };
  }
  const stateInfo = {};
  for (const [id, s] of Object.entries(o.states)) {
    const c = byId[s.country]; if (!c) continue;
    const st = { region: s.region, arable_land: s.arable_land, provinces: s.provinces, buildings: {}, trade: s.trade };
    stateInfo[id] = st; c.states.push(st);
  }
  for (const b of o.buildings) {
    const st = stateInfo[b.state]; if (!st || !b.levels) continue;
    st.buildings[b.building] = (st.buildings[b.building] || 0) + b.levels;
    if (b.building === "building_trade_center") st.tradeCenter = { revenue: (st.tradeCenter?.revenue || 0) + b.revenue, profit: (st.tradeCenter?.profit || 0) + b.profit };
  }
  for (const u of o.units) {
    const c = byId[u.country]; if (!c) continue;
    const a = c.army[u.type] ??= { count: 0, manpower: 0 };
    a.count++; a.manpower += u.manpower;
  }
  for (const s of o.ships) {
    const v = o.shipVersions[s.version], owner = o.formations[s.fleet]?.country ?? v?.country;
    const c = byId[owner]; if (!c || !v) continue;
    c.navy[v.type] = (c.navy[v.type] || 0) + 1;
  }
  const countries = Object.values(byId).filter(c => c.states.length);
  const tag = id => byId[id]?.tag || null;
  const treaties = Object.entries(o.treaties).map(([id, t]) => ({
    countries: [tag(t.first), tag(t.second)], since: t.since, days: t.days,
    articles: o.articles.filter(a => a.treaty === id).map(a => ({
      article: a.article, source: tag(a.source), target: tag(a.target), goods: a.goods, quantity: a.quantity,
    })),
  })).filter(t => t.articles.length);
  return { date: o.date, player: byId[o.playerCountry]?.tag || null, countries, treaties, prices: o.prices };
}
