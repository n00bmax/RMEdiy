/* Requests to the server, notices, and writes that are sent one at a time per control. */

function notify(message, kind = "info") {
  const el = $("#toast");
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => el.classList.remove("show"), kind === "error" ? 5200 : 2400);
}
/* `step` in the options ties writes together for undo. See undo.js. */
const keyHeader = () => {
  const key = $("#api-key")?.value.trim() || "";
  return key ? { "X-RMEdiy-Key": key } : {};
};
/* A picture the server gives only to somebody with the key. */
async function requestPicture(path) {
  const res = await fetch(path, { headers: keyHeader() });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || res.statusText);
  return URL.createObjectURL(await res.blob());
}
async function request(path, { step, ...options } = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...keyHeader(),
      ...undoHeaders(path, step),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (options.method === "POST") undoMayHaveChanged(path);
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }
  if (!res.ok) throw Object.assign(new Error(body?.error || res.statusText), { status: res.status });
  return body;
}
async function post(path, payload, label, step) {
  try {
    return await request(path, { method: "POST", body: JSON.stringify(payload), step });
  } catch (err) {
    notify(`${label}: ${err.message}`, "error");
    throw err;
  }
}
/* Coalesce rapid writes from a dragged control: one request per window, last
 * value wins, so a fader drag does not become a hundred HTTP calls. */
const writeQueue = new Map();   // key -> { next, done }
/* One write at a time per control, and always the newest value.
 *
 * Requests sent side by side can arrive in any order, and an old value landing
 * last leaves the device somewhere the control is not. So while one is on its
 * way, only the latest value waits. This keeps a drag live as well: waiting
 * for the pointer to pause sent nothing until it did. */
function latestWrite(key, send, delay = 0) {
  const running = writeQueue.get(key);
  if (running) { running.next = send; return running.done; }
  const entry = { next: send };
  writeQueue.set(key, entry);
  entry.done = (async () => {
    try {
      while (entry.next) {
        const go = entry.next;
        entry.next = null;
        await go();
        if (delay) await new Promise((ok) => setTimeout(ok, delay));
      }
    } finally {
      writeQueue.delete(key);
    }
  })();
  return entry.done;
}
function queueWrite(key, path, payload, label, delay = 40, step) {
  state.pending.set(key, typeof payload?.value === "number" ? payload.value : undefined);
  let refused = false;
  latestWrite(key, async () => {
    try { await post(path, payload, label, step); refused = false; } catch { refused = true; } // post said why
  }, delay).then(() => {
    if (writeQueue.has(key)) return;
    state.pending.delete(key);
    // Back to what the unit has, and not only when it sends its next status.
    if (refused && path === "/api/adi/value") {
      updateADIValues(key);
      state.dirty.adi = state.dirty.eq = true;
    }
  });
}
