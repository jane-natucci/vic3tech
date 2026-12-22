// Flags tab: the flags a country flies, and when. The game picks a country's flag by its laws (a council republic
// flies a red one, a republic its tricolour ...), from the rules in vic3/flags/variants.json (see flagFile in
// helpers.js). "Matrix": every country with more than one flag against the forms of government, each cell the flag
// the game would show. The country view: each of one country's flags, big, with what makes the game pick it.
import { state, current } from "../state.js";
import { flagUrl, flagFile, holds, esc } from "../helpers.js";
import { pin } from "../page.js";
import { renderSidebar } from "../sidebar.js";

// This tab's own state: which view is open, the matrix's search, and a country picked in the matrix that the
// sidebar can't pin (one formed during a game, such as Germany), kept while the same country stays pinned.
state.flagKind = "matrix"; state.flagQuery = ""; state.flagPick = null;

// --- What the tab works out ---------------------------------------------------------------------------------------

// The forms of government the matrix has a column for, each a typical set of laws: the game's flag rules mostly
// ask about the governance principles and the distribution of power.
export const GOVERNMENTS = [
  { id: "absolute", name: "Absolute monarchy", laws: ["law_monarchy", "law_autocracy"] },
  { id: "monarchy", name: "Monarchy", laws: ["law_monarchy", "law_census_voting"] },
  { id: "republic", name: "Republic", laws: ["law_parliamentary_republic", "law_census_voting"] },
  { id: "dictatorship", name: "Dictator\u00adship", laws: ["law_presidential_republic", "law_autocracy"] },
  { id: "theocracy", name: "Theocracy", laws: ["law_theocracy", "law_autocracy"] },
  { id: "council", name: "Council republic", laws: ["law_council_republic", "law_single_party_state"] },
  { id: "fascist", name: "Fascist state", laws: ["law_corporate_state", "law_single_party_state"] },
];

const rulesOf = tag => state.flagVariants?.[tag];

// The flag the game shows with these laws: the valid definition with the highest priority, the first on a tie.
export function winner(rules, laws, type = rules.t) {
  const has = new Set(laws);
  let best = null;
  for (const [coa, priority, cond] of rules.v) if (holds(cond, has, type) && (!best || priority > best[1])) best = [coa, priority];
  return best?.[0] ?? rules.d;
}

// A flag's picture: the country's usual one is <TAG>.png, the others v/<coa>.png (s/ for the small ones).
export const flagPath = (tag, coa, small = false) => `${small ? "s/" : ""}${coa === rulesOf(tag)?.d ? tag : `v/${coa}`}.png`;

// The different flags a tag has (one per picture, in the game's order).
export const flagsOf = tag => [...new Set((rulesOf(tag)?.v || []).map(([coa]) => coa))];

// The flag a country flies now: by its laws in a loaded save, its 1836 flag without one.
function flyingNow(tag) {
  const c = state.byTag[tag];
  if (!c) return null;
  const file = flagFile(c);
  return file === c.tag ? rulesOf(tag)?.d : file.slice(2);
}

const nameOf = tag => state.byTag[tag]?.name || state.data.country_names?.[tag] || tag;

// A flag's name, from the game's name for its coat of arms: "AUS_communist" is Austria's "Communist" flag.
export function flagName(tag, coa) {
  if (coa === tag) return "Standard flag";
  // Another country's flag (Russia's, for the Russian Republic) is named after it.
  if (/^[A-Z][A-Z0-9]{2}$/.test(coa)) return `Flag of ${nameOf(coa)}`;
  const rest = coa.replace(/^[A-Z][A-Z0-9]{2}_/, "");
  const words = rest.replace(/_/g, " ").replace(/\bcoa\b/i, "coat of arms").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// The countries the matrix lists: those with more than one flag, most flags first.
function matrixTags() {
  const query = state.flagQuery.trim().toLowerCase();
  return Object.keys(state.flagVariants || {})
    .filter(tag => flagsOf(tag).length > 1)
    .filter(tag => !query || nameOf(tag).toLowerCase().includes(query) || tag.toLowerCase() === query)
    .sort((a, b) => flagsOf(b).length - flagsOf(a).length || nameOf(a).localeCompare(nameOf(b)));
}

// The country the country view shows: one picked in the matrix, else the sidebar's.
const shownTag = () => (!state.preview && state.flagPick?.pinned === state.pinned ? state.flagPick.tag : current().tag);

// --- Wording -----------------------------------------------------------------------------------------------------

const lawName = id => state.data.laws[id]?.name || id.replace(/^law_/, "").replace(/_/g, " ");
const TYPES = { decentralized: "it is a decentralized nation", unrecognized: "it is an unrecognized power",
  recognized: "it is a recognized power", colonial: "it is a colony", company: "it is a company" };

// A condition in words. Short ones read as a sentence ("Monarchy, Chiefdom or Social Monarchy"), longer ones as
// a list ("all of" / "any of").
export function condHtml(cond) {
  if (cond === true) return "Always: the flag to fall back on";
  if (!Array.isArray(cond)) return "Never";
  return inline(cond) ?? block(cond);
}

// Groups of laws the rules often ask for together, in a word.
const LAW_GROUPS = {
  "law_corporate_state law_council_republic law_parliamentary_republic law_presidential_republic": "any kind of republic",
  "law_chiefdom law_monarchy law_social_monarchy": "a monarchy or chiefdom",
  "law_monarchy law_social_monarchy": "any kind of monarchy",
};

function inline(cond, nested = false) {
  const [op, ...args] = cond;
  if (op === "law") return `<b>${esc(lawName(args[0]))}</b>`;
  if (op === "type") return esc(TYPES[args[0]] || `it is ${args[0]}`);
  if (op === "not") { const inner = inline(args[0], true); return inner && args[0][0] !== "and" ? `not ${inner}` : null; }
  if (op === "or" && args.every(a => a[0] === "law")) {
    const group = LAW_GROUPS[args.map(a => a[1]).sort().join(" ")];
    if (group) return `<b>${group}</b>`;
    const words = joinWords(args.map(a => inline(a)), "or");
    // Inside an "and", brackets keep "(A or B) and C" from reading as "A or (B and C)".
    return nested ? `(${words})` : words;
  }
  if (op === "and" && args.length <= 3 && !nested) {
    const parts = args.map(a => inline(a, true));
    if (parts.every(Boolean) && !args.some(a => a[0] === "and")) return joinWords(parts, "and");
  }
  return null;
}

function block(cond) {
  const [op, ...args] = cond;
  if (op === "not") return `none of:<ul>${[args[0]].map(a => `<li>${condHtml(a)}</li>`).join("")}</ul>`;
  return `${op === "and" ? "all of" : "any of"}:<ul>${args.map(a => `<li>${condHtml(a)}</li>`).join("")}</ul>`;
}

const joinWords = (parts, word) => parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(", ")} ${word} ${parts.at(-1)}`;

// --- Drawing it --------------------------------------------------------------------------------------------------

export function renderFlags() {
  const body = document.getElementById("flagBody");
  if (!state.flagVariants) {
    body.innerHTML = `<p class="hint">Loading the flags…</p>`;
    loadRules();
    return;
  }
  const tag = shownTag();
  document.getElementById("flagTabs").innerHTML = [["matrix", "Every country"], ["country", nameOf(tag)]]
    .map(([kind, label]) => `<button data-flag-kind="${kind}" class="${kind === state.flagKind ? "on" : ""}">${esc(label)}</button>`).join("");
  body.innerHTML = state.flagKind === "matrix" ? matrixHtml() : countryHtml(tag);
}

let loading = null;
function loadRules() {
  loading ??= fetch(flagUrl("variants.json")).then(r => r.ok ? r.json() : {}).catch(() => ({})).then(rules => {
    state.flagVariants ??= rules;
    if (document.getElementById("flagView").classList.contains("on")) { renderSidebar(); renderFlags(); }
  });
}

function matrixHtml() {
  const tags = matrixTags();
  const total = Object.keys(state.flagVariants).filter(t => flagsOf(t).length > 1);
  const flags = total.reduce((n, t) => n + flagsOf(t).length, 0);
  const nowLabel = state.saveInfo ? "Now" : "1836";
  const head = `<tr><th class="who"><input type="search" id="flagSearch" placeholder="Find a country…" value="${esc(state.flagQuery)}" autocomplete="off"></th>
    <th class="now" title="${state.saveInfo ? "The flag it flies in your save" : "The flag it flies at the 1836 start"}"><span>${nowLabel}</span></th>
    ${GOVERNMENTS.map((g, i) => `<th data-col="${i + 2}" title="${esc(g.laws.map(lawName).join(" + "))}"><span>${esc(g.name)}</span></th>`).join("")}</tr>`;
  const row = tag => {
    const rules = rulesOf(tag), now = flyingNow(tag);
    const cells = GOVERNMENTS.map((g, i) => cell(tag, winner(rules, g.laws), rules.d, i + 2, g.name)).join("");
    return `<tr data-flag-tag="${tag}"><th class="who"><span class="n">${esc(nameOf(tag))}</span><span class="count">${flagsOf(tag).length} flags</span></th>
      ${now ? cell(tag, now, rules.d, 1, nowLabel) : `<td class="none" data-col="1" title="Formed during a game">—</td>`}${cells}</tr>`;
  };
  return `<p class="flag-intro"><b>${flags.toLocaleString("en")}</b> flags of <b>${total.length}</b> countries. The game picks a
      country's flag by its laws, so each column shows the flag it flies under that form of government. The bright ones
      differ from its usual flag. Click a country to see all its flags and what makes the game pick each.</p>
    <p class="flag-hover" id="flagHover">&nbsp;</p>
    <div class="flag-matrix-wrap"><table class="flag-matrix" id="flagMatrix"><thead>${head}</thead>
      <tbody>${tags.map(row).join("") || `<tr><td class="hint" colspan="9">No country by that name has more than one flag.</td></tr>`}</tbody></table></div>`;
}

const cell = (tag, coa, usual, col, label) =>
  `<td data-col="${col}" class="${coa === usual ? "usual" : "alt"}" data-flag-name="${esc(flagName(tag, coa))}" data-gov="${esc(label)}">
    <img src="${flagUrl(flagPath(tag, coa, true))}" alt="${esc(flagName(tag, coa))}" loading="lazy" decoding="async"></td>`;

function countryHtml(tag) {
  const rules = rulesOf(tag);
  if (!rules) {
    return `<div class="flag-country"><p class="flag-intro">${esc(nameOf(tag))} flies the same flag whatever its laws.</p>
      <figure class="flag-card now"><img src="${flagUrl(`${tag}.png`)}" alt=""><figcaption><b>Standard flag</b></figcaption></figure></div>`;
  }
  const now = flyingNow(tag);
  // The game tries the highest priority first, so the list goes in that order.
  const defs = rules.v.map((d, i) => [...d, i]).sort((a, b) => b[1] - a[1] || a[3] - b[3]);
  const seen = new Set();
  const cards = defs.map(([coa, priority, cond]) => {
    const first = !seen.has(coa); seen.add(coa);
    const badge = coa === now ? `<span class="badge">${state.saveInfo ? "Flies it in your save" : "Flies it in 1836"}</span>` : "";
    return `<figure class="flag-card${coa === now ? " now" : ""}${first ? "" : " again"}">
      <img src="${flagUrl(flagPath(tag, coa))}" alt="${esc(flagName(tag, coa))}" loading="lazy" decoding="async">
      <figcaption><b>${esc(flagName(tag, coa))}</b>${badge}<span class="prio">priority ${priority}</span>
        <div class="cond">${cond === true ? condHtml(cond) : `When ${condHtml(cond)}`}</div></figcaption></figure>`;
  }).join("");
  return `<div class="flag-country">
    <p class="flag-intro"><b>${esc(nameOf(tag))}</b> has ${flagsOf(tag).length} flags. The game goes through them from the top and
      flies the first one whose conditions hold, so a higher priority wins.</p>
    <div class="flag-cards">${cards}</div></div>`;
}

// --- Clicking, hovering, searching -------------------------------------------------------------------------------

document.getElementById("flagTabs").addEventListener("click", e => {
  const button = e.target.closest("[data-flag-kind]");
  if (!button) return;
  state.flagKind = button.dataset.flagKind;
  pin(state.pinned);
});

const body = document.getElementById("flagBody");
body.addEventListener("click", e => {
  const row = e.target.closest("[data-flag-tag]");
  if (!row || e.target.closest("input")) return;
  const tag = row.dataset.flagTag;
  state.flagKind = "country";
  if (state.byTag[tag]) { state.flagPick = null; pin(tag); }
  else { state.flagPick = { tag, pinned: state.pinned }; pin(state.pinned); }
});

// The matrix lights up the row and column under the pointer, and says whose flag it is.
body.addEventListener("mouseover", e => {
  const td = e.target.closest?.("td[data-col]");
  const table = document.getElementById("flagMatrix");
  if (!table) return;
  table.dataset.col = td?.dataset.col || "";
  const hover = document.getElementById("flagHover");
  const row = td?.closest("tr");
  if (hover && row?.dataset.flagTag && td.dataset.flagName) {
    hover.innerHTML = `<b>${esc(nameOf(row.dataset.flagTag))}</b> · ${esc(td.dataset.gov)}: ${esc(td.dataset.flagName)}`;
  }
});

body.addEventListener("mouseleave", () => {
  const table = document.getElementById("flagMatrix");
  if (table) table.dataset.col = "";
});

body.addEventListener("input", e => {
  if (e.target.id !== "flagSearch") return;
  state.flagQuery = e.target.value;
  const rows = document.querySelector("#flagMatrix tbody");
  if (!rows) return;
  // Only the rows change, so the search field keeps its focus and cursor.
  const tmp = document.createElement("tbody");
  tmp.innerHTML = matrixHtml().match(/<tbody>([\s\S]*)<\/tbody>/)[1];
  rows.replaceWith(tmp);
});

export const flagsTab = {
  view: "flagView", hash: "flags",
  subTabs: { key: "flagKind", values: ["matrix", "country"] },
  render: renderFlags,
  ranking: () => ({ label: "different flags", value: c => Math.max(1, flagsOf(c.tag).length) }),
};
