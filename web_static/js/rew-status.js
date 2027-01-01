/* What REW reports about itself, and whether a sweep would work now.
 *
 * Every line is REW's or TotalMix's own answer. What REW does not say is shown
 * as not reported. */
const rewSaid = (value, text = String) => (value === undefined || value === null || value === "" ? "not reported" : text(value));
function rewFacts(rew, info, audio) {
  if (!rew?.available) return [];
  const now = info?.devices || audio?.now;
  const sweep = info?.sweep;
  const rows = [
    ["Version", rewSaid(rew.version)],
    ["Driver", rewSaid(info?.driver)],
    ["Audio", rewSaid(info?.audio, (a) => (a.ready ? "ready" : a.enabled ? "enabled, not ready" : "off"))],
    ["Sample rate", rewSaid(info?.sample_rate?.value, (v) => `${(v / (info.sample_rate.unit === "kHz" ? 1 : 1000)).toFixed(1)} kHz`)],
    ["Input", rewSaid(now?.input || rew.input)],
    ["Output", rewSaid(now?.output, (o) => `${o}${now.channel ? `, ${now.channel}` : ""}`)],
    ["Calibration", rew.calibration || "no file loaded"],
    ["Sweep", rewSaid(sweep, (s) => `${eqHz(s.startFrequency)} to ${eqHz(s.endFrequency)}, ${s.length}`
      + `${info.repetitions > 1 ? `, ${info.repetitions} times` : ""}`)],
    ["Sweep level", rewSaid(info?.level?.value, (v) => `${v} ${info.level.unit}`)],
    ["Timing", rewSaid(info?.timing)],
    ["Starts after", rewSaid(info?.start_delay, (s) => `${s} s`)],
    ["Stops on", rewSaid(info?.protection, (p) => [p.clippingAbort && "clipping", p.splLimitAbort && `${p.dBSPLLimit} dB SPL`].filter(Boolean).join(", ") || "nothing")],
    ["Room simulator", rew.room_sources?.length ? rew.room_sources.join(", ") : "no speakers"],
    ["Measurements", String(rew.measurements.length)],
  ];
  for (const [name, said] of [["Last warning", info?.warning], ["Last error", info?.error]]) {
    if (said?.message || said?.title) rows.push([name, [said.time, said.title, said.message].filter(Boolean).join(" · ")]);
  }
  return rows;
}
/* The things that spoil a sweep, each with what to do about it. */
function roomReadiness(rc, mic) {
  const out = [];
  const add = (name, ok, says, fix = "") => out.push({ name, state: ok === null ? "info" : ok ? "ok" : "bad", says, fix: ok === false ? fix : "" });
  const { rew, info, audio } = rc;
  add("REW", rew ? Boolean(rew.available) : null, !rew ? "looking for it" : rew.available ? "answers" : "no answer", "Start REW and switch on its API under Preferences, API.");
  if (rew?.available) {
    if (info?.audio) add("REW audio", info.audio.ready, info.audio.ready ? "ready" : "not ready", "Choose the devices in REW's Preferences, Soundcard.");
    if (rc.audioError) add("Devices", false, "cannot be chosen here", rc.audioError);
    if (audio) {
      add("Microphone", Boolean(mic), mic || "none found", "Plug it in. If it does not appear, restart REW, or choose it below.");
      add("Sweep level", audio.level_unit === "dBFS", `${audio.level} ${audio.level_unit}`, "Set the unit to dBFS in REW's Measure window.");
    }
    // Prepare loads the file, so before it a missing one is not a fault.
    add("Calibration", rew.calibration ? true : rc.prepared ? false : null, rew.calibration || "no file loaded yet",
      "Without the microphone's own file the curve holds the microphone's faults too.");
    const { from, to } = roomRange();
    if (info?.sweep) {
      const covers = info.sweep.startFrequency <= from && info.sweep.endFrequency >= to;
      add("Sweep range", covers, `${eqHz(info.sweep.startFrequency)} to ${eqHz(info.sweep.endFrequency)}`,
        "It is narrower than the range to correct. Widen it in REW's Measure window.");
    }
  }
  const mixer = state.devices?.find((d) => d.kind === "totalmix");
  add("TotalMix", mixer ? Boolean(mixer.online) : null, mixer?.online ? "answers" : "no answer", "Start TotalMix.");
  if (!rc.prefix) { add("Speaker", false, "none chosen", "Choose one from the list."); return out; }
  const muted = ctlOn(rc.enable.replace(/\/roomeq\/enable$/, "/mute"));
  add("Speaker", !muted, muted ? "muted in TotalMix" : "not muted", "Unmute it, or the sweep is silent.");
  const eq = ctlOn(rc.enable);
  add("Room EQ", null, eq ? "on, Prepare switches it off for the first sweep" : "off");
  const playing = roomPlaying();
  add("Quiet", playing.length ? (rc.prepared ? null : false) : true, playing.length ? `sound on ${playing.slice(0, 4).join(", ")}${playing.length > 4 ? ` and ${playing.length - 4} more` : ""}` : "no output has a signal",
    "Stop the music before measuring.");
  add("Routing", rc.prepared ? true : null, rc.prepared ? "REW plays through this speaker" : "as usual, press Prepare");
  return out;
}
/* The first of them, for beside Prepare: on a phone the full list is far from it. */
function roomFirstMissing(checks) {
  const first = checks.find((c) => c.state === "bad");
  return first ? `${first.name}: ${first.says}. ${first.fix}`.trim() : "";
}
function rewMeasurementRows(rc) {
  const list = rc.rew?.available ? rc.rew.measurements : [];
  if (!list.length) return "";
  return `<thead><tr><th>Show</th><th>Name</th><th>Range</th><th>Signal to noise</th><th>Calibration</th><th>Measured</th><th></th></tr></thead><tbody>`
    + list.map((m) => {
      const used = rc.before === m.uuid ? "before" : rc.after === m.uuid ? "after" : "";
      const shown = rc.compare.has(m.uuid);
      return `<tr${used ? ' data-used="1"' : ""}><td><input type="checkbox" data-room-show="${esc(m.uuid)}"${shown ? " checked" : ""}`
        + `${used || (!shown && rc.compare.size >= ROOM_COMPARE_COLOURS.length) ? " disabled" : ""} aria-label="Show ${esc(m.title)}"></td>`
        + `<td title="${esc(m.notes || "")}">${m.index}: ${esc(m.title)}</td>`
        + `<td>${m.endFreq ? `${esc(eqHz(m.startFreq))} to ${esc(eqHz(m.endFreq))}` : ""}</td>`
        + `<td>${m.signalToNoisedB === undefined ? "not reported" : `${m.signalToNoisedB.toFixed(1)} dB`}</td>`
        + `<td>${esc(m.micCalPath || "none")}</td><td>${esc(m.date || "")}</td>`
        + `<td>${["before", "after"].map((slot) => `<button type="button" class="chip" data-room-use="${slot}" data-id="${esc(m.uuid)}"`
          + ` aria-pressed="${used === slot}">${slot === "before" ? "Before" : "After"}</button>`).join("")}</td></tr>`;
    }).join("") + "</tbody>";
}
