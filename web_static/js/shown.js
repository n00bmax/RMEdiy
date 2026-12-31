/* What the open page shows and the server has to measure or read for it. The server does
 * that work only while somebody looks. An instrument that needs something adds its
 * question here with whatShows; nothing here knows the instruments. */

/* What was drawn lately is what the page asks for. */
const SHOWN_MS = 1500;
const shownKinds = new Map(); // name in the message -> what is shown of it now
let shownSaid = "";
/* `ask(now)` answers true or false, or the list of cells. */
function whatShows(kind, ask) {
  shownKinds.set(kind, ask);
}
function shownNow(now) {
  return Object.fromEntries([...shownKinds].map(([kind, ask]) => [kind, ask(now)]));
}
function sayWhatIsShown() {
  const shown = JSON.stringify({ shown: shownNow(performance.now()) });
  if (shown === shownSaid || liveSocket?.readyState !== 1) return;
  shownSaid = shown;
  liveSocket.send(shown);
}
/* A new connection knows nothing of what the last one was told. */
function shownAnew() {
  shownSaid = "";
}
function wireShown() {
  setInterval(sayWhatIsShown, 500);
}
