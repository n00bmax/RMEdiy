/* How the search decides what was meant. Plain word matching: other words for
 * the same thing, small typing mistakes, and what is on the desk right now. */
const FINDER_ALSO = {
  headphone: ["phones"], headphones: ["phones"], cans: ["phones"], phantom: ["48v"], woofer: ["subwoofer"], lfe: ["subwoofer"],
  equaliser: ["eq"], equalizer: ["eq"], parametric: ["eq"], compressor: ["dynamics"], comp: ["dynamics"], expander: ["dynamics"],
  gate: ["dynamics"], dyn: ["dynamics"], loudness: ["loudness"], gain: ["trim", "level"], colour: ["color", "lighting"],
  color: ["colour", "lighting"], rgb: ["lighting"], wiring: ["hardware"], cables: ["hardware"], rack: ["hardware"], sockets: ["hardware"],
  routing: ["mixer", "source"], matrix: ["mixer"], faders: ["mixer"], preferences: ["setup"], options: ["setup"], config: ["setup"],
  echo: ["fx"], delay: ["fx"], clip: ["clipped"], clipping: ["clipped"], overload: ["clipped"], over: ["clipped"], mute: ["muted"], solo: ["soloed"],
  signal: ["playing"], active: ["playing"], inverted: ["phase"], polarity: ["phase"], keys: ["shortcuts"], hotkeys: ["shortcuts"],
  rew: ["room"], microphone: ["mic"], speakers: ["speaker"], samplerate: ["rate"],
};
const FINDER_STATES = new Set(["muted", "soloed", "clipped", "clipping", "playing", "active"]);
/* Words that carry nothing in a search such as "what is muted". */
const FINDER_FILLER = new Set(["the", "a", "is", "are", "what", "what's", "whats", "which", "to", "go", "open", "show", "find", "me", "my", "all", "channels", "channel"]);

const finderTokens = (text) => String(text || "").toLowerCase().split(/[\s()·,]+/).filter(Boolean);
/* How many letters apart two words are, counting a swapped pair as one. */
function lettersApart(a, b) {
  let before = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last;
    last = row;
  }
  return last[b.length];
}
/* How well one typed word fits: 0 is the start of the name, null is not at all. */
function finderFit(item, word, loose) {
  const name = item.name.toLowerCase();
  if (name.startsWith(word)) return 0;
  const inName = finderTokens(name);
  if (inName.some((t) => t.startsWith(word))) return 1;
  if (word.length > 2 && name.includes(word)) return 2;
  const beside = [...finderTokens(item.kind), ...finderTokens(item.words), ...finderTokens(item.now)];
  if (beside.some((t) => t.startsWith(word))) return 2;
  const also = FINDER_ALSO[word];
  if (also && [...inName, ...beside].some((t) => also.some((w) => t.startsWith(w)))) return 3;
  // "muted" is asked of the desk. Something called Mute is not an answer.
  if (loose && word.length > 3 && !FINDER_STATES.has(word)) {
    const slack = word.length > 6 ? 2 : 1;
    if ([...inName, ...beside].some((t) => Math.abs(t.length - word.length) <= slack && lettersApart(word, t) <= slack)) return 5;
  }
  return null;
}
/* Every word has to fit. Better fits come first, then what belongs to the page
 * on screen or was opened lately, then the shorter name. Typing mistakes are
 * only forgiven when nothing fits as typed. */
function findMatches(items, text, { view, recent = [] } = {}) {
  const typed = finderTokens(text);
  const kept = typed.filter((w) => !FINDER_FILLER.has(w));
  const words = kept.length ? kept : typed;
  const lately = (item) => recent.indexOf(`${item.kind}|${item.name}`);
  if (!words.length) {
    const back = items.filter((i) => lately(i) >= 0).sort((a, b) => lately(a) - lately(b)).slice(0, 5);
    return [...back, ...items.filter((i) => (i.kind === "Page" || i.kind === "Dashboard") && !back.includes(i))];
  }
  const run = (loose) => {
    const found = [];
    items.forEach((item, order) => {
      // Part of a channel, such as its EQ, is only listed when it is asked for.
      if (item.part && !words.some((w) => item.part.startsWith(w) || FINDER_ALSO[w]?.includes(item.part))) return;
      let score = 0;
      for (const word of words) {
        const fit = finderFit(item, word, loose);
        if (fit === null) return;
        score += fit;
      }
      if (view && item.view === view) score -= 0.5;
      if (lately(item) >= 0) score -= 0.4;
      found.push({ item, order, score });
    });
    return found;
  };
  let found = run(false);
  if (!found.length) found = run(true);
  return found.sort((a, b) => a.score - b.score || a.item.name.length - b.item.name.length || a.order - b.order)
    .slice(0, 40).map((m) => m.item);
}
