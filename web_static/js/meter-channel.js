/* One channel on the Meters page: its own alert level, its own label, and what
 * its peaks did over the last minutes. Also how a passed level is reported. */
const ownLabel = (key) => meterOpts.meterLabels?.[key] || "";
/* The level a channel is watched for, or null. Its own setting wins over the
 * one for all channels, and "off" is a setting too. */
function alarmFor(key) {
  const own = meterOpts.alarms?.[key];
  const level = own === undefined ? meterOpts.alarmDb : own;
  return level === "" || level === "off" ? null : Number(level);
}
const alarmName = (db) => (db === null ? "off" : `${db > -0.1 ? 0 : db} dBFS`);

/* Peak history: the highest level in each second of the last hour, by strip. */
const HISTORY_SECONDS = 3600;
const peakHistory = new Map();
function noteHistory(key, db, at) {
  let h = peakHistory.get(key);
  if (!h) {
    if (db <= -90) return;
    peakHistory.set(key, h = { data: new Float32Array(HISTORY_SECONDS).fill(-Infinity), last: Math.floor(at / 1000) });
  }
  const second = Math.floor(at / 1000);
  for (let s = Math.max(h.last + 1, second - HISTORY_SECONDS + 1); s <= second; s++) h.data[s % HISTORY_SECONDS] = -Infinity;
  h.last = Math.max(h.last, second);
  const slot = second % HISTORY_SECONDS;
  if (db > h.data[slot]) h.data[slot] = db;
}
/* The last `seconds` seconds, oldest first. */
function historyOf(key, seconds, at = Date.now()) {
  const h = peakHistory.get(key), now = Math.floor(at / 1000), out = new Array(seconds).fill(-Infinity);
  if (!h) return out;
  for (let i = 0; i < seconds; i++) {
    const s = now - seconds + 1 + i;
    if (s <= h.last && s > h.last - HISTORY_SECONDS) out[i] = h.data[s % HISTORY_SECONDS];
  }
  return out;
}
function paintHistory() {
  const canvas = $("#history-graph");
  const width = hostWidth(canvas, 270), height = 96, floor = 60, foot = 14;
  const ctx = hidpi(canvas, width, height), t = theme();
  const seconds = meterOpts.historyMinutes * 60;
  const y = (db) => clamp(-db / floor, 0, 1) * (height - foot - 4) + 3;
  ctx.clearRect(0, 0, width, height);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "left";
  for (const db of [0, -20, -40]) {
    ctx.fillStyle = t["--line"];
    ctx.fillRect(22, y(db), width - 22, 1);
    ctx.fillStyle = t["--text-faint"];
    ctx.fillText(String(db), 0, y(db) + (db ? 3 : 7));
  }
  const levels = historyOf(meterChannel, seconds), alarm = alarmFor(meterChannel), plot = width - 24;
  for (let x = 0; x < plot; x++) {
    // Several seconds share a pixel when there are more of them; the highest counts.
    const from = Math.floor((x / plot) * seconds), to = Math.max(from + 1, Math.floor(((x + 1) / plot) * seconds));
    let db = -Infinity;
    for (let i = from; i < to; i++) if (levels[i] > db) db = levels[i];
    if (db <= -floor) continue;
    ctx.fillStyle = db >= FULL_SCALE_DB ? t["--bad"] : alarm !== null && db >= alarm ? t["--warn"] : t["--meter-low"];
    ctx.fillRect(24 + x, y(db), 1, height - foot - y(db));
  }
  if (alarm !== null && alarm < -0.1) { ctx.fillStyle = t["--warn"]; ctx.fillRect(22, y(alarm), width - 22, 1); }
  ctx.fillStyle = t["--text-faint"];
  ctx.fillText(`${meterOpts.historyMinutes} min ago`, 24, height - 2);
  ctx.textAlign = "right";
  ctx.fillText("now", width, height - 2);
}

/* The chosen channel, as the key of its strip. */
let meterChannel = null;
function chooseMeterChannel(key) {
  meterChannel = key === null ? null : channelGroups().byKey.get(key)?.members[0].key ?? key;
  const ch = state.channelsByKey.get(meterChannel);
  $("#meter-channel").hidden = !ch;
  if (!ch) return;
  setText($("#meter-channel-name"), ch.name);
  $("#meter-channel-label").value = ownLabel(meterChannel);
  $("#meter-channel-label").placeholder = ch.name;
  $("#meter-channel-alarm").value = meterOpts.alarms?.[meterChannel] ?? "";
  $("#meter-channel-alarm").options[0].textContent = `As for all (${alarmName(meterOpts.alarmDb === "" ? null : Number(meterOpts.alarmDb))})`;
  paintSession();
}
/* Sets or clears one entry of a per-channel setting. */
function setForChannel(setting, value) {
  const all = { ...meterOpts[setting] };
  if (value === "") delete all[meterChannel];
  else all[meterChannel] = value;
  meterOpts[setting] = all;
  saveMeterOpts();
  paintSession();
}

/* Passed levels as a message. One every three seconds at most: a mix that
 * passes on every beat would otherwise cover the page with them. */
const TELL_EVERY_MS = 3000;
let toldAt = -Infinity;
function tellPassed(events, at) {
  if (meterOpts.alarmTell === "list" || !events.length || at - toldAt < TELL_EVERY_MS) return;
  toldAt = at;
  const [first] = events;
  const name = ownLabel(first.key) || state.channelsByKey.get(first.key)?.name || first.key;
  const text = `${name} ${first.clip ? "reached full scale" : `passed ${alarmName(first.limit)}, at ${formatDB(first.db)}`}`
    + (events.length > 1 ? `, and ${events.length - 1} more` : "");
  tellLevel(text, first.clip);
}
/* One message, the way that was chosen. */
function tellLevel(text, bad) {
  if (meterOpts.alarmTell === "list") return;
  if (meterOpts.alarmTell === "browser" && document.hidden && window.Notification?.permission === "granted") {
    // Chrome on Android has the class and refuses to make one from a page.
    try { new Notification("RMEdiy", { body: text, tag: "rmediy-level" }); } catch { notify(text, bad ? "error" : "info"); }
  } else notify(text, bad ? "error" : "info");
}
async function chooseAlarmTell(select) {
  let how = select.value;
  if (how === "browser") {
    const answer = window.Notification ? await Notification.requestPermission() : "unavailable";
    if (answer !== "granted") {
      how = select.value = "page";
      notify(answer === "unavailable" ? "This browser allows notifications only over https or on this computer. Showing messages on the page instead."
        : "The browser does not allow notifications for this page. Showing messages on the page instead.", "error");
    }
  }
  meterOpts.alarmTell = how;
  saveMeterOpts();
}
function wireMeterChannel() {
  const tell = $("#session-tell"), minutes = $("#history-minutes");
  tell.value = meterOpts.alarmTell;
  tell.addEventListener("change", () => chooseAlarmTell(tell));
  minutes.value = String(meterOpts.historyMinutes);
  minutes.addEventListener("change", () => { meterOpts.historyMinutes = Number(minutes.value); saveMeterOpts(); paintSession(); });
  $("#meter-channel-alarm").addEventListener("change", (e) => setForChannel("alarms", e.target.value));
  $("#meter-channel-label").addEventListener("change", (e) => setForChannel("meterLabels", e.target.value.trim()));
  $("#meter-channel-close").addEventListener("click", () => chooseMeterChannel(null));
  $("#session-max").addEventListener("click", (event) => {
    const row = event.target.closest("[data-key]");
    if (row) chooseMeterChannel(row.dataset.key);
  });
  wireBridgeBanks();
  $("#bridge").addEventListener("click", (event) => {
    const key = bridgeKeyAt(event.offsetX);
    if (key) chooseMeterChannel(key);
  });
}
