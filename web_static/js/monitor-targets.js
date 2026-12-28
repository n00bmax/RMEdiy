/* What the Overview can put a volume control on, and the list to choose from. */

/* Every channel of the first TotalMix, as something with a level and a mute.
 * An output has its own level. An input or a playback has one in each mix, so
 * its card also carries the output it is heard on. */
function channelTargets(device, into) {
  const online = Boolean(state.status?.totalmix?.online);
  const groups = { output: "Outputs", input: "Inputs", playback: "Playback" };
  return Object.keys(groups).flatMap((type) =>
    stripLeaders(state.channels.filter((c) => c.type === type)).map((ch) => {
      const id = `ch:${ch.key}`;
      return { id, name: ch.name, group: groups[type], online, device, channel: ch.key, output: ch,
        keys: online ? stripKeys(ch) : [], into: type === "output" ? undefined : into[id] ?? state.mainDestination };
    }));
}
/* The send a source's card works on. */
function targetSend(t) {
  const { type, index } = t.output;
  const bus = type === "input" ? "in" : "pb";
  return (state.sends || []).find((s) => s.bus === bus && s.source === index && s.destination === t.into)
    || { bus, source: index, destination: t.into, level: MIN_DB, missing: true };
}
function wireMonitorPicker(host, { targets, chosen, choose }) {
  let find = "";
  const names = () => new Map(targets().map((t) => [t.id, t]));
  const row = (t) => `<button class="pick-add" data-add="${esc(t.id)}">${esc(t.name)}</button>`;
  function list() {
    const picked = new Set(chosen());
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    const groups = new Map();
    for (const t of targets()) {
      const text = `${t.group} ${t.name}`.toLowerCase();
      if (picked.has(t.id) || !words.every((w) => text.includes(w))) continue;
      if (!groups.has(t.group)) groups.set(t.group, []);
      groups.get(t.group).push(t);
    }
    return [...groups].map(([name, rows]) =>
      `<h4>${esc(name)}</h4><div class="pick-list">${rows.map(row).join("")}</div>`).join("")
      || '<p class="hint">Nothing else matches.</p>';
  }
  function draw() {
    const known = names();
    const picked = chosen();
    host.innerHTML = '<h4>Shown</h4><ol class="pick-shown">' + picked.map((id, i) => {
      const name = known.get(id)?.name || "Not connected";
      const act = (what, label, mark, off) => `<button data-act="${what}" data-id="${esc(id)}"`
        + ` aria-label="${label} ${esc(name)}" title="${label}"${off ? " disabled" : ""}>${mark}</button>`;
      return `<li><span>${esc(name)}</span>${act("up", "Move up", "↑", i === 0)}`
        + `${act("down", "Move down", "↓", i === picked.length - 1)}${act("drop", "Remove", "×")}</li>`;
    }).join("") + '</ol><input type="search" placeholder="Find an output, input or playback" aria-label="Find a channel">'
      + '<div class="pick-all"></div>';
    $("input", host).value = find;
    $(".pick-all", host).innerHTML = list();
  }
  host.addEventListener("input", (event) => {
    find = event.target.value;
    $(".pick-all", host).innerHTML = list();
  });
  host.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    // Redrawn below, and the click must still count as inside the list.
    event.stopPropagation();
    const ids = [...chosen()];
    const at = ids.indexOf(button.dataset.id);
    if (button.dataset.add) ids.push(button.dataset.add);
    else if (button.dataset.act === "drop") ids.splice(at, 1);
    else ids.splice(at + (button.dataset.act === "up" ? -1 : 1), 0, ...ids.splice(at, 1));
    choose(ids);
    draw();
  });
  return draw;
}
