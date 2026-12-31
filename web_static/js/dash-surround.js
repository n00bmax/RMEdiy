/* The speakers of a surround card: its own, those of a scope on the same board, or the Surround page's. */

/* A surround card's own speakers. `lay` is its layout and `spk` its
 * assignments, "L:out/0,R:out/1"; both are optional, and whatever is left
 * unset does exactly what the Surround page does. So a new card is the page,
 * and a second card can be an input scope by choosing different channels
 * for the same speakers. `src` and `from` do that in one step: a bus and its
 * first channel, after which nothing follows the page but the layout. Null
 * means nothing is set: draw the page's own. */
const SURROUND_SOURCES = [["in", "Hardware inputs", "input"], ["pb", "Software playback", "playback"], ["out", "Hardware outputs", "output"]];
function dashSurroundCfg(o = {}) {
  const src = SURROUND_SOURCES.some(([v]) => v === o.src) ? o.src : "";
  if (!o.lay && !o.spk && !src) return null;
  const layout = SURROUND_LAYOUTS[o.lay] ? o.lay : surroundState.layout;
  const patch = {};
  for (const pair of String(o.spk || "").split(",")) {
    const at = pair.indexOf(":");
    if (at > 0) patch[pair.slice(0, at)] = pair.slice(at + 1);
  }
  const from = Math.max(0, Number(o.from) || 0);
  return { layout, patch, src, from, sig: `${layout}|${o.spk || ""}|${src}${src ? from : ""}` };
}
/* The meters and the difference rows can take their speakers from a scope on the
 * same dashboard, so each group is set up once. A scope gets its id when it is
 * offered. A card whose scope was removed goes back to its own settings. */
function dashScopes() {
  return (dashBoard().items || []).filter((item) => item.t === "scope");
}
function scopeId(item) {
  item.o ||= {};
  item.o.id ||= `s${Math.random().toString(36).slice(2, 8)}`;
  return item.o.id;
}
function scopeName(item) {
  if (item.o?.title) return item.o.title;
  const scopes = dashScopes();
  const n = scopes.findIndex((s) => s === item || (s.o?.id && s.o.id === item.o?.id));
  return scopes.length > 1 ? `Surround scope ${n + 1}` : "Surround scope";
}
function linkedScope(o) {
  return o.link ? dashScopes().find((item) => item.o?.id === o.link) : undefined;
}
function surroundCardCfg(o = {}) {
  return dashSurroundCfg(linkedScope(o)?.o || o);
}
function scopeLinkField(o) {
  const scopes = dashScopes();
  if (!scopes.length) return "";
  const linked = linkedScope(o);
  return `<label class="field"><span>Speakers</span><select data-dopt="link"><option value="">Set here</option>`
    + scopes.map((item) => `<option value="${esc(scopeId(item))}"${item === linked ? " selected" : ""}>Same as ${esc(scopeName(item))}</option>`).join("")
    + "</select></label>";
}
function surroundCardField(o) {
  if (linkedScope(o)) return '<p class="hint">Layout and channels come from that scope and change with it.</p>';
  const cfg = dashSurroundCfg(o) || { layout: surroundState.layout, patch: {} };
  const layouts = Object.keys(SURROUND_LAYOUTS);
  const list = allChannels();
  const nameOf = (key) => state.channelsByKey.get(key)?.name || key;
  let html = `<label class="field"><span>Layout</span><select data-dopt="lay">` +
    `<option value="">Follow the page (${esc(surroundState.layout)})</option>` +
    layouts.map((l) => `<option value="${l}"${o.lay === l ? " selected" : ""}>${esc(l)}</option>`).join("") +
    `</select></label>`;
  html += `<label class="field"><span>Channels</span><select data-dopt="src"><option value="">Follow the Surround page</option>`
    + SURROUND_SOURCES.map(([v, n]) => `<option value="${v}"${cfg.src === v ? " selected" : ""}>${n}</option>`).join("") + "</select></label>";
  if (cfg.src) {
    const type = SURROUND_SOURCES.find(([v]) => v === cfg.src)[2];
    html += `<label class="field"><span>First channel</span><select data-dopt="from">`
      + list.filter((c) => c.type === type).map((c) => `<option value="${c.index}"${c.index === cfg.from ? " selected" : ""}>${esc(c.name || c.key)}</option>`).join("") + "</select></label>";
  }
  html += `<p class="hint">${cfg.src ? "The speakers take the channels from there on, in this order." : "Each speaker follows the Surround page."} Any speaker can have another channel.</p>`;
  surroundSpeakers(cfg).forEach((speaker, i) => {
    const own = cfg.patch[speaker.id] || "";
    const fallback = surroundKeyFor(speaker, i, { ...cfg, patch: null });
    html += `<label class="field"><span>${esc(speaker.label)}</span><select data-dspk="${esc(speaker.id)}">` +
      `<option value="">${cfg.src ? "In order" : "As the page"}: ${esc(nameOf(fallback))}</option>` +
      list.map((c) => `<option value="${esc(c.key)}"${own === c.key ? " selected" : ""}>` +
        `${esc(c.name || c.key)}</option>`).join("") +
      `</select></label>`;
  });
  return html;
}
