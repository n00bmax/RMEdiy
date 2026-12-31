/* TotalMix's mute, solo and fader groups as strips show them. */

/* Every group a channel belongs to, decoded from its groupflags word.
 *
 * The whole mask, from the TotalMix remote-protocol spec:
 *
 *   bit 0       Mute Global membership
 *   bits 1-4    Mute Groups 1-4
 *   bit 5       Solo Global membership
 *   bits 6-9    Solo Groups 1-4
 *   bits 12-15  Fader Groups 1-4
 *   bit 16      the free (shift-click) fader group
 *   bits 10, 11 no meaning
 *
 * Two earlier readings of this word were wrong and both are worth
 * remembering. The first called channels sharing the low bits "grouped"
 * and turned one fader group into two. The second fixed the fader bits
 * and then threw the low bits away as "the cell's other flags" - which
 * discarded the mute membership that was sitting right there. On this
 * desk the low bits decode to Mute Group 1 holding Center, Back Center,
 * MADI 3 and MA 5/6, and Mute Group 2 holding Subwoofer and MADI 4,
 * which is exactly what TotalMix's own groups panel shows: M1 and M2
 * marked as having members, fader 1 lit as active.
 *
 * /mutegroup/N and friends say whether a group is on, and these bits say
 * who is in it. An output carries its own word. A source has one per submix
 * (/mix/in/3/0/groupflags), because a mute group acts on the routing it was
 * made in and not on the whole channel, so a source strip shows the word for
 * the submix it is showing the fader of. */
function groupFlagsAddress(ch) {
  if (ch.type === "output") return `/output/${ch.index}/groupflags`;
  const dest = state.submix ?? state.mainDestination;
  if (dest === null || dest === undefined) return null;
  return `/mix/${ch.type === "input" ? "in" : "pb"}/${ch.index}/${dest}/groupflags`;
}
const channelGroups_mask = (ch) => groupMask(groupFlagsAddress(ch));
function groupMask(address) {
  const raw = address && ctlValue(address);
  if (raw === null || raw === undefined) return null;
  const bits = Number(raw);
  const pick = (base) => {
    const out = [];
    for (let g = 0; g < 4; g += 1) if (bits & (1 << (base + g))) out.push(g + 1);
    return out;
  };
  return {
    mute: pick(1), solo: pick(6), fader: pick(12),
    muteGlobal: !!(bits & 1), soloGlobal: !!(bits & (1 << 5)),
    free: !!(bits & (1 << 16)),
  };
}
function faderGroupsOf(ch) {
  const m = channelGroups_mask(ch);
  if (!m) return [];
  return m.free ? [...m.fader, 0] : m.fader;
}
function faderGroupOf(ch) {
  const groups = faderGroupsOf(ch);
  return groups.length ? groups[0] : null;
}
/* Mute and solo, with their group ring.
 *
 * A channel in mute group 2 gets a ring round its M in group 2's
 * colour. That is the whole mark: the button it affects is the button
 * that carries it, so there is nothing extra on the strip and nothing
 * to look up. Same for solo on S, and the fader group is already the
 * coloured spine behind the fader - three kinds of group, three marks,
 * each on the control it governs.
 *
 * A channel can be in only one group of each kind (the spec: stored
 * membership is exclusive), so one ring per button is enough. */
/* The switches TotalMix puts on the strip itself rather than behind
 * the settings page: phantom power, instrument, auto set and phase.
 * They are per-socket facts you check while listening, not things you
 * open a panel for - and on this desk only four inputs have 48 V at
 * all, so most strips render nothing here and the row collapses.
 *
 * A control the mirror does not carry is left out rather than drawn
 * disabled, which is the rule the processing blocks follow: an ADAT
 * return has no phantom power, and a dead switch on it is a worse
 * answer than no switch. */
/* The foot of a source strip names the submix its fader is writing,
 * the way TotalMix does. It had been a literal "--" on every strip.
 *
 * It matters because the fader's meaning changes with the submix: the
 * same strip at the same position is a different send depending on
 * which output is selected, and nothing else on the strip says which.
 * Clicking it brings that output into view, since that is the control
 * that changes what this button reports. An output strip has no
 * destination - it is one - so it prints its own bus instead. */
function stripDestMarkup(ch) {
  if (ch.type === "output") {
    return `<div class="strip-send" data-self="1">out</div>`;
  }
  return `<button class="strip-send" aria-haspopup="menu">${esc(stripDestLabel())}</button>`;
}
/* The output this row's faders are writing into. */
function stripDestLabel() {
  const dest = stripDestination();
  return dest === undefined ? "Route" : outputNameAt(dest) || `Out ${dest + 1}`;
}
/* 48 V, instrument and auto set, which only the combo inputs have. They head
 * the button column; a row of their own left a gap on every other strip. */
function stripInputSwitches(ch) {
  const p = chanPrefix(ch);
  return [["48v", "48V", "Phantom power"], ["instrument", "INST", "Instrument input"],
    ["autoset", "AS", "Auto set"]]
    .filter(([k]) => ctlHas(`${p}/${k}`))
    .map(([k, label, title]) =>
      `<button class="strip-sw" data-ctl="${esc(`${p}/${k}`)}" data-ctl-kind="toggle"`
      + ` data-on="${ctlOn(`${p}/${k}`) ? 1 : 0}" aria-pressed="${ctlOn(`${p}/${k}`)}"`
      + ` title="${esc(`${title} - ${ch.name}`)}">${label}</button>`).join("");
}
function stripSwitchesMarkup(ch) {
  /* An output has no solo - it has CUE, as TotalMix's hardware
   * outputs row shows. There is no /output/N/solo anywhere in the
   * mirror either; soloing is a property of a send, not of an output
   * socket. Cue is one destination at a time: /controlroom/cuechan
   * holds the output's index, or -1 for none, which is the same index
   * space as mainout and phones1. */
  const second = ch.type === "output"
    ? `<button data-control="cue" data-cue="${ch.index}"`
      + ` aria-pressed="${ctlValue("/controlroom/cuechan") === ch.index}"`
      + `${ctlValue("/controlroom/cuechan") === ch.index ? ` class="is-on"` : ""}`
      + ` title="${esc(`Cue ${ch.name} to the control room`)}">CUE</button>`
    : `<button data-control="solo"`
      + ` aria-pressed="${!!ch.solo}" title="${esc(`Solo ${ch.name}`)}">S</button>`;
  return `<div class="strip-switches">
        <button data-control="mute"
          aria-pressed="${!!ch.mute}"
          title="${esc(`Mute ${ch.name}`)}">M</button
        >${second}
      </div>`;
}
/* How many outputs and sends are in a group, for the rail's counts. The
 * sends are every submix's, so the count does not change with the one in
 * view. Counted once per mirror: there are thousands of cells. */
const GROUP_BITS = { mute: 1, solo: 6, fader: 12 }; // RME's Global OSC table
let groupCounts = { mirror: null, counts: null };
function groupMemberCount(kind, n) {
  if (groupCounts.mirror !== state.controls || !groupCounts.counts) {
    const counts = {};
    for (const c of state.controls || []) {
      const bits = Number(c.value);
      if (!bits || !c.address.endsWith("/groupflags")) continue;
      for (const [k, base] of Object.entries(GROUP_BITS)) {
        for (let g = 1; g <= 4; g += 1) {
          if (bits & (1 << (base + g - 1))) counts[k + g] = (counts[k + g] || 0) + 1;
        }
      }
    }
    groupCounts = { mirror: state.controls, counts };
  }
  return groupCounts.counts[kind + n] || 0;
}
/* The group that is muting (or soloing) this channel, or 0.
 *
 * TotalMix leaves a member's own mute address alone when its group is
 * pressed: only /mutegroup/N moves. So a strip has to look at both. */
function groupHolding(ch, kind) {
  const m = channelGroups_mask(ch);
  return m?.[kind].find((n) => ctlOn(`/${kind}group/${n}`)) || 0;
}
/* Solo belongs to a send, not a channel: the submix in view, or the main
 * destination's when none is chosen. Null for an output, which has CUE. */
/* A source is soloed in one mix: the one on screen, unless another is meant. */
function soloAddress(ch, dest = state.submix ?? state.mainDestination) {
  if (ch.type === "output" || dest === null || dest === undefined) return null;
  return `/mix/${ch.type === "playback" ? "pb" : "in"}/${ch.index}/${dest}/solo`;
}
/* TotalMix's Global Mute is the master of every channel's own mute: while it is off,
 * a mute that is set does nothing, there and here. */
const mutesIdle = () => ctlHas("/globalmute") && !ctlOn("/globalmute");
function showIdleMutes() {
  const set = mutesIdle() ? state.channels.filter((ch) => ch.mute).length : 0;
  const bar = $("#mutes-idle");
  if (bar.hidden !== !set) bar.hidden = !set;
  if (set) setText(bar, `Global Mute is off, so ${set === 1 ? "1 mute has" : `${set} mutes have`} no effect. Turn it on`);
}
/* The one place an M or S button is drawn, from the channel's own switch
 * and its groups. Held by a group it is lit in that group's colour. */
function setStripSwitch(button, ch, kind, dest) {
  const held = groupHolding(ch, kind);
  const send = kind === "solo" ? soloAddress(ch, dest) : null;
  const own = send ? ctlOn(send) : !!ch[kind];
  button.classList.toggle("is-on", own || held > 0);
  button.classList.toggle("is-by-group", !own && held > 0);
  setPressed(button, own || held > 0);
  const verb = kind === "mute" ? "Mute" : "Solo";
  const n = held || channelGroups_mask(ch)?.[kind][0] || 0;
  const mates = n ? Math.max(0, groupMemberCount(kind, n) - 1) : 0;
  // The ring in the group's colour, on the button the group works on.
  if (n) button.dataset.g = String(n);
  else delete button.dataset.g;
  const idle = kind === "mute" && own && !held && mutesIdle();
  button.classList.toggle("is-idle", idle);
  const title = idle ? `${ch.name} is set to mute, but TotalMix's Global Mute is off, so it plays on` : !n ? `${verb} ${ch.name}`
    : held ? `${ch.name}: ${kind} group ${n} is on. Press ${kind[0].toUpperCase()}${n} under Groups to turn it off.`
      : `${verb} ${ch.name}. In ${kind} group ${n} with ${mates} other${mates === 1 ? "" : "s"}.`;
  if (button.title !== title) button.title = title;
  // Whether it silences the channel.
  return own && !idle || held > 0;
}
/* Is this fader group armed?
 *
 * With it on, moving any member's fader moves the whole group, and with it
 * off the same fader moves only its own channel.
 */
function faderGroupArmed(n) {
  return !!n && ctlOn(`/fadergroup/${n}`);
}
function paintFaderGroup(ch, rail) {
  const group = faderGroupOf(ch);
  const says = group === null ? "" : `${group}|${faderGroupArmed(group)}|${faderGroupLabel(ch)}`;
  if (!rail || (rail.dataset.says || "") === says) return;
  rail.dataset.says = says;
  if (group === null) { delete rail.dataset.group; rail.removeAttribute("title"); }
  else { rail.dataset.group = String(group); rail.title = faderGroupLabel(ch); }
  rail.dataset.glive = group !== null && faderGroupArmed(group) ? "1" : "0";
}
function faderGroupLabel(ch) {
  const m = channelGroups_mask(ch);
  if (!m || !m.fader.length) return "";
  const n = m.fader[0];
  const mates = groupMemberCount("fader", n) - 1;
  return `Fader group ${n}, with ${mates} other channel${mates === 1 ? "" : "s"}`;
/* Said in the tooltip because the two states look similar at 17px and
   mean opposite things: armed, this fader drags the others with it. */
}
