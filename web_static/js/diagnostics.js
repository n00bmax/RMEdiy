/* The connection check on the Setup page: each link in the chain, what it
 * reports, and what to do when it does not work. */
let checkSample = null;   // the last count of level messages, for a rate
function connectionChecks({ tm, stats, adi, madi, rate }) {
  const out = [];
  const add = (name, ok, says, fix = "") => out.push({ name, state: ok === null ? "info" : ok ? "ok" : "bad", says, fix: ok === false ? fix : "" });

  if (!tm?.enabled) add("TotalMix", null, "switched off in the settings below");
  else {
    add("TotalMix", Boolean(tm.online), tm.online ? `${tm.device || tm.name} answers` : "no answer",
      "Start TotalMix, tick Enable OSC Control in its Options menu, and compare its ports with those below.");
    if (tm.online) {
      add("OSC mode", !tm.mode_mismatch, tm.mode_mismatch ? `TotalMix sends ${tm.observed_mode}, RMEdiy expects ${tm.mode}` : `${tm.observed_mode || tm.mode}`,
        "Set the same mode in TotalMix's OSC settings and below.");
      if (tm.meters === false) add("Levels", null, "switched off in the settings below");
      else if (rate === undefined) add("Levels", null, "counting");
      else add("Levels", rate > 0, `${Math.round(rate)} messages a second`,
        "Tick Send Peak Level Data in TotalMix's OSC settings.");
      const hold = tm.hold_feed;
      const rms = tm.rms_feed;
      if (rms?.port) {
        add("RMS levels", Boolean(rms.live), rms.live ? `TotalMix Remote on port ${rms.port}, taken ${rms.post_fx ? "after" : "before"} the EQ` : rms.error || `nothing on port ${rms.port}`,
          "In TotalMix, switch on Network Remote with this port. It has to run on the same computer as RMEdiy, with Global OSC.");
      }
      const seen = rms?.live && tm.remote_check;
      if (rms?.live) {
        add("Levels from", null, rms.levels ? "TotalMix Remote, twenty times a second" : "OSC. For TotalMix Remote's steadier levels, set Peak Hold Time to 0.1 s in TotalMix's preferences (F2)");
      }
      if (seen) {
        // Only what a finished comparison found is good or bad. Pans, mutes and EQ are not compared.
        add("Faders and volumes", seen.pending ? null : !seen.different, seen.pending
          ? (seen.asked ? `${seen.different} of ${seen.compared} differed from TotalMix. Everything was read again and is being compared` : "The last comparison with TotalMix was not finished")
          : seen.different ? `${seen.different} of ${seen.compared} differ from TotalMix` : `${seen.compared} agree with TotalMix`, "Press Refresh under Whole desk in the mixer.");
      }
      if (hold?.port) {
        add("Held peaks", Boolean(hold.live), hold.live ? (hold.short ? "held here, because TotalMix's Peak Hold Time is short" : `${hold.channels} channels on port ${hold.port}`) : `nothing on port ${hold.port}`,
          "The second remote controller in TotalMix needs In Use, Peak Hold and Send status cyclic.");
      }
      if (tm.parse_errors) add("OSC errors", false, `${tm.parse_errors} messages could not be read`, "Check that only TotalMix sends to this port.");
      if (tm.controls_dropped) add("Controls", false, `${tm.controls_dropped} did not fit`, "Raise max_controls in the raw config.");
    }
  }

  if (!adi?.name) add("ADI-2", null, "none found");
  else {
    add("ADI-2", Boolean(adi.online), adi.online ? `${adi.name} answers` : "no answer",
      "Check its USB cable and that no other program holds its MIDI port, then press Detect ADI-2.");
  }
  for (const unit of madi || []) {
    add(unit.name, Boolean(unit.online), unit.online ? "answers over MADI" : "no answer", "Check its remote setting and press Scan MADI / MIDI.");
  }

  if (stats) {
    const hub = stats.hub || {};
    const dropped = hub.frames_sent ? (100 * (hub.frames_dropped || 0)) / hub.frames_sent : 0;
    add("Pages and apps", dropped < 5, `${hub.clients || 0} connected, ${dropped.toFixed(1)}% of updates dropped`,
      "A slow network or a page left open on a sleeping device does this.");
    const old = (stats.stale_pages || 0) + (stats.cached_pages || 0);
    add("Page version", !old, old ? `${old} open ${old === 1 ? "page is" : "pages are"} out of date` : "up to date", "Reload that page with Ctrl+Shift+R.");
  }
  return out;
}
/* What happened to a connection, in words. The time before it is only known
 * from the second event of a device on. */
function linkEventText(e) {
  if (e.slept) return `slept for ${rigDuration(e.seconds)}`;
  if (!e.seconds) return e.up ? "answered for the first time" : "stopped answering";
  return e.up ? `back after ${rigDuration(e.seconds)}` : `stopped answering after ${rigDuration(e.seconds)}`;
}
function linkEventTime(at) {
  const when = new Date(at);
  const time = when.toLocaleTimeString();
  return when.toDateString() === new Date().toDateString() ? time : `${when.toLocaleDateString()} ${time}`;
}
function checksText(checks, version, events = []) {
  return [`RMEdiy ${version || ""}`.trim(), ...checks.map((c) => `${c.state === "bad" ? "PROBLEM" : c.state === "ok" ? "ok" : "-"}  ${c.name}: ${c.says}`),
    ...events.slice(0, 40).map((e) => `${linkEventTime(e.at)}  ${e.name} ${linkEventText(e)}`)].join("\n");
}
/* One line a check, with what to do under one that fails. */
const checkItems = (checks) => checks.map((c) => `<li data-state="${c.state}"><b>${esc(c.name)}</b><span>${esc(c.says)}</span>`
  + `${c.fix ? `<p>${esc(c.fix)}</p>` : ""}</li>`).join("");
let shownChecks = { list: [], version: "", events: [], sample: { tm: {}, madi: [] } };
/* Two checks can come right after each other, when the page is opened. Between them no
 * message arrives, which is no fault, so a rate is taken over a second at least. */
let checkRate;
function levelRate(count, now) {
  if (checkSample && count >= checkSample.count && now - checkSample.at < 1000) return checkRate;
  checkRate = checkSample && count >= checkSample.count ? ((count - checkSample.count) * 1000) / (now - checkSample.at) : undefined;
  checkSample = { count, at: now };
  return checkRate;
}
async function runChecks() {
  try {
    const [tm, stats, links] = await Promise.all(["/api/totalmix/status", "/api/console/stats", "/api/connections"].map((path) => request(path)));
    const rate = levelRate(tm.level_messages || 0, performance.now());
    const devices = state.devices || [];
    const adiDevice = devices.find((d) => d.kind === "adi2" && d.status !== "absent");
    const sample = {
      tm, stats, rate, madi: devices.filter((d) => d.kind === "madi"),
      adi: adiDevice ? { name: adiDevice.name, online: adiDevice.online } : null,
    };
    shownChecks = { version: stats.asset_version, events: links.events, list: connectionChecks(sample), sample };
  } catch (err) {
    shownChecks = { ...shownChecks, version: "", list: [{ name: "RMEdiy server", state: "bad", says: err.message, fix: "Check that RMEdiy is running." }] };
  }
  refreshEvents(shownChecks.events);
  paintGuide();
  const problems = shownChecks.list.filter((c) => c.state === "bad").length;
  const summary = $("#check-summary");
  summary.dataset.state = problems ? "bad" : "ok";
  setText(summary, problems ? `${problems} ${problems === 1 ? "problem" : "problems"}` : "No problems detected");
  $("#check-list").innerHTML = checkItems(shownChecks.list);
}
function wireChecks() {
  wireHidden();
  $("#check-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(checksText(shownChecks.list, shownChecks.version, shownChecks.events));
      notify("Copied");
    } catch { notify("The browser did not allow copying", "error"); }
  });
  setInterval(() => { if (state.view === "setup" && !document.hidden) runChecks(); }, 2000);
}
