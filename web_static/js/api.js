/* Requests to the server, notices, and writes that are sent one at a time per control. */

function notify(message, kind = "info") {
  const el = $("#toast");
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => el.classList.remove("show"), kind === "error" ? 5200 : 2400);
}
async function request(path, options = {}) {
  const key = $("#api-key")?.value.trim() || "";
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "X-RMEdiy-Key": key } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }
  if (!res.ok) throw new Error(body?.error || res.statusText);
  return body;
}
async function post(path, payload, label) {
  try {
    return await request(path, { method: "POST", body: JSON.stringify(payload) });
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
function queueWrite(key, path, payload, label, delay = 40) {
  state.pending.set(key, typeof payload?.value === "number" ? payload.value : undefined);
  latestWrite(key, async () => {
    try { await post(path, payload, label); } catch { /* reported */ }
  }, delay).then(() => { if (!writeQueue.has(key)) state.pending.delete(key); });
}
