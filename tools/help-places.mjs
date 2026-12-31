/* Finds where RME's manuals explain what the hover help is about, and writes
 * web_static/js/help-places.js: page, section, and words that lead a browser there.
 *
 *   node tools/help-places.mjs <folder with the four PDFs>
 *
 * Needs pdftotext. A browser jumps to the first place in the document where the words
 * stand, so they are lengthened until nothing before that place matches. Run it again
 * after changing help-texts.js, or when RME publish a new edition of a manual. */
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { makeSandbox } from "./lib/sandbox.mjs";

const { app } = makeSandbox(["HELP_PARTS", "HELP_ADDRESSES", "HELP_ADI", "HELP_MANUALS"]);
const folder = process.argv[2];
if (!folder) { console.error("give the folder with the manuals"); process.exit(2); }

/* What a setting is called in the manuals, where that is not the name on the page:
 * one name for all, or one for each manual. */
const CALLED = {
  "Ref Level": { dac: "Line Output: Ref Level" },
  "Trim Gain": "Trim Gain Left, Trim Gain Right",
  "Phase Invert": { dac: "Polarity (Phase Invert)" },
  Polarity: { pro: "Phase Invert", se: "Phase Invert", dac: "Polarity (Phase Invert)" },
  "Band Type": "Band 1 Type", "Band Gain": "Band 1-5 Gain", "Band Freq": "Band 1-5 Frequency", "Band Q": "Band 1-5 Q",
  "EQ Preset Select": "Preset Select", "Bass/Treble Enable": "B/T Enable",
  "Loudness Enable": { pro: "12.2.3 Loudness", se: "12.2.3 Loudness", dac: "12.4 Subpage Loudness" },
  "Loudness Bass Gain": "Maximum Bass amplification", "Loudness Treble Gain": "Maximum Treble amplification",
  "Bal. TRS Phones Mode": { pro: "Bal Phones Mode", se: "Bal TRS Phones Mode" },
  "Toggle Phones/Line": { pro: "Toggle Ph/Line", se: "Toggle Ph/Line", dac: "Mute Line" },
  "Mute Line": { pro: "Mute v. TRS 1/2", se: "Mute v. Ph 1/2" },
  "DSD Direct (Line)": { pro: "DSD Direct 1/2" }, "Digital Out Source": "Dig. Out Source",
  "Loopback to USB": { pro: "Loopback", se: "Loopback" }, Key: "Remap Keys", "SPDIF Input": "SPDIF In",
  "SRC Mode": "SRC (Sample Rate Converter)", "SRC Gain dig.": "Available settings: 0 dB, -3 dB",
  "Optical Out Source": "Optical Out", "Dig. DC Protection": "Digital DC Protection",
};

const flat = (s) => s.toLowerCase().replace(/\s+/g, " ");
// A browser joins words that are split over two lines, so only letters and digits count.
const bare = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function manual(file) {
  const raw = execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", join(folder, `${file}.pdf`), "-"], { maxBuffer: 1 << 26 }).toString("utf8");
  const lines = [];
  let section = "", all = "", chapter = 0;
  // A chapter is a number too, like the items of a list, but they do not go on from the last.
  const isNext = (number, name) => {
    if (number.includes(".")) return Number(number.split(".")[0]) >= chapter;
    if (Number(number) !== chapter + 1 || name.length > 45) return false;
    chapter += 1;
    return true;
  };
  raw.split("\f").forEach((page, at) => page.split(/\r?\n/).forEach((line) => {
    const text = line.trim().replace(/\s+/g, " ");
    if (!text) return;
    const heading = text.match(/^(\d{1,2}(?:\.\d+)*)\.? ([A-Z][^.]{1,70})$/);
    // The table of contents has leaders and a page number behind every heading.
    if (heading && !/\d$/.test(heading[2].replace(/\d\/\d$/, "")) && isNext(heading[1], heading[2])) section = `${heading[1]} ${heading[2]}`;
    lines.push({ page: at + 1, text, section, from: all.length });
    all += bare(text);
  }));
  return { lines, all };
}

const problems = [];
/* The first words from a line on that lead there and to nowhere before it. */
function wordsAt(m, at) {
  for (let i = at; i < at + 6 && m.lines[i]; i += 1) {
    // Bullets and signs may be drawn with another font, so only plain characters count.
    const plain = m.lines[i].text.replace(/^[^\w(]+/, "").match(/^[\x20-\x7e]*/)[0];
    const words = plain.split(" ");
    for (let n = Math.min(4, words.length); n <= words.length; n += 1) {
      const some = words.slice(0, n).join(" ").replace(/[.,;:(-]+$/, "");
      if (some.length < 9 || some.split(" ").length < 2) continue;
      // Chrome also finds them inside a word, such as "AD Filter" in "biquad filter".
      const first = m.all.indexOf(bare(some));
      if (first >= m.lines[i].from && first < m.lines[i].from + bare(m.lines[i].text).length) return some;
    }
  }
  return "";
}
function place(m, what, start, page) {
  const at = m.lines.findIndex((l) => (page ? l.page === page && flat(l.text) === flat(start) : l.page > 8 && flat(l.text.replace(/^[^\w(]+/, "")).startsWith(flat(start))));
  const from = at < 0 && page ? m.lines.findIndex((l) => l.page === page && flat(l.text).startsWith(flat(start))) : at;
  const words = from < 0 ? "" : wordsAt(m, from);
  if (!words) { problems.push(`${what}: ${from < 0 ? "not found" : "no words of its own"} (${start}${page ? `, page ${page}` : ""})`); return null; }
  return [m.lines[from].page, m.lines[from].section, words];
}

const out = {};
for (const [key, [, file]] of Object.entries(app.HELP_MANUALS)) {
  const m = manual(file), found = {};
  if (key === "ufx") {
    for (const [, title, , start] of [...app.HELP_PARTS, ...app.HELP_ADDRESSES]) if (start) found[start] = place(m, `ufx, ${title}`, start);
  } else {
    const column = { pro: 1, dac: 2, se: 3 }[key];
    for (const [name, entry] of Object.entries(app.HELP_ADI)) {
      const called = CALLED[name];
      if (entry[column]) found[name] = place(m, `${key}, ${name}`, (typeof called === "string" ? called : called?.[key]) || name, entry[column]);
    }
  }
  out[key] = found;
}
if (problems.length) { console.error(`not written:\n  ${problems.join("\n  ")}`); process.exit(1); }
const lines = Object.entries(out).map(([key, found]) => `  ${key}: {\n${Object.entries(found).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join("\n")}\n  },`);
writeFileSync("web_static/js/help-places.js", `/* Where the manuals explain it: page, section, and words that lead a browser there.
 * Written by tools/help-places.mjs from RME's PDFs. Do not edit by hand. */
const HELP_PLACES = {
${lines.join("\n")}
};
`);
console.log(Object.entries(out).map(([k, v]) => `${k} ${Object.keys(v).length}`).join(", "));
