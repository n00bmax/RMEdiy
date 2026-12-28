import { readFileSync } from "node:fs";

// Keep the VM harnesses in the same script order as the embedded console.
const root = new URL("../../web_static/", import.meta.url);
export const html = readFileSync(new URL("index.html", root), "utf8");
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\/([\w./-]+\.js)"[^>]*>/g)];
export const source = scripts.map(([, file]) =>
  readFileSync(new URL(file, root), "utf8")).join("\n;\n");
