// The header: the open country's name, flag (the waving one in the corner) and headline numbers.
import { state, current } from "./state.js";
import { flagUrl, flagFile, flagHtml, esc, battalions, ships, catCount } from "./helpers.js";

// The current country's flag in the corner, hung like cloth in a still wave (the game's flags wave; this keeps
// the folds and their light and shadow but doesn't move). Drawn from the flag picture: every pixel column is
// lifted or dropped along one wave that grows away from the pole, with a light or dark band where the cloth folds.
function drawCornerFlag(c) {
  const cv = document.getElementById("cornerFlag"), img = new Image(), ratio = window.devicePixelRatio || 1;
  cv.setAttribute("aria-label", `${c.name}: see its flags`); cv.title = `${c.name}: see its flags`;
  img.onerror = () => document.body.classList.remove("has-flag");
  img.onload = () => {
    if (current()?.tag !== c.tag) return; // the pointer has moved on to another country
    const W = Math.round(60 * ratio), H = Math.round(44 * ratio), amp = 3.4 * ratio, phase0 = 330 * Math.PI / 180, waves = 1.5, shade = 0.3;
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d"), inner = H - 2 * amp - 2 * ratio;
    for (let x = 0; x < W; x++) {
      const u = x / W, grow = 0.2 + 0.8 * u, phase = u * waves * Math.PI * 2 - phase0;
      const y = amp + ratio + Math.sin(phase) * amp * grow;
      ctx.drawImage(img, Math.floor(u * img.naturalWidth), 0, 2, img.naturalHeight, x, y, 1, inner);
      const s = Math.cos(phase) * shade * grow;
      ctx.fillStyle = s > 0 ? `rgba(255,255,255,${s * 0.55})` : `rgba(0,0,0,${-s})`;
      ctx.fillRect(x, y, 1, inner);
    }
    document.body.classList.add("has-flag");
  };
  img.src = flagUrl(`${flagFile(c)}.png`);
}

// Clicking the corner flag (or Enter on it) opens the Flags page on that country: its flags and when it flies
// each. The page has no button in the top bar, so this is the way in. Going by the address keeps Back working.
const cornerFlag = document.getElementById("cornerFlag");
const openFlags = () => {
  // The address of the Technology tab is a bare "#TAG", which keeps whatever tab is open: remember the tab here, so
  // Back returns to it (see the hashchange listener in page.js).
  history.replaceState({ view: document.querySelector(".view.on")?.id }, "");
  location.hash = `#${current().tag}/flags/country`;
};
cornerFlag.addEventListener("click", openFlags);
cornerFlag.addEventListener("keydown", e => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openFlags(); }
});
// Phones have no corner flag: the small flag in the country bar does the same.
document.getElementById("current").addEventListener("click", e => { if (e.target.closest(".flag")) openFlags(); });

export function renderHeader() {
  const c = current();
  const counts = state.data.categories.map(category => catCount(c, category));
  const forces = `${battalions(c)} battalions · ${ships(c)} ships`;
  // A loaded save adds prestige and GDP.
  const prestige = c.prestige != null ? ` · ${Math.round(c.prestige).toLocaleString("en")} prestige` : "";
  const gdp = c.gdp ? ` · £${(c.gdp / 1e6).toFixed(1)}M` : "";
  // One compact line that never wraps on desktop (the header row must not grow): tech counts as
  // production / military / society. The long form is its tooltip.
  const short = `Tech ${counts.join(" / ")} · ${forces}${prestige}${gdp}`;
  const full = state.data.categories.map((category, i) => `${counts[i]} ${category}`).join(" · ") + ` techs · ${forces}${prestige}${gdp && gdp + " GDP"}`;
  document.getElementById("current").innerHTML = `${flagHtml(c)}<div><b class="cname">${esc(c.name)}</b>
    <div class="cstats" title="${esc(full)} (tech: production / military / society)">${esc(short)}</div></div>
    ${c.tier ? `<span class="pill" title="Which starting-tech package the game gives this country">Tech tier ${c.tier}</span>` : ""}
    ${state.preview && state.preview !== state.pinned ? `<span class="pill">preview</span>` : ""}`;
  drawCornerFlag(c);
}
