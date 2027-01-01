/* The console is one page made of many plain scripts that share a scope. That
 * is only worth having while the files stay separate, so this holds them to it:
 *
 *   - a name is declared in one file, once
 *   - a file does not use, while it loads, something a later file declares
 *   - a file never assigns to another file's variable; it calls a function there
 *   - every script in web_static is on the page
 *   - the calculations behind the meters use no other file and no browser
 *   - questions are asked with js/ask.js, not with the browser's own boxes
 *
 * node tools/module-check.mjs          check
 * node tools/module-check.mjs --graph  also print which files use which
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Node carries a parser. It is only reachable with this flag, so start again with it.
if (!process.execArgv.includes("--expose-internals")) {
  const run = spawnSync(process.execPath,
    ["--expose-internals", fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}
const { parse } = createRequire(import.meta.url)("internal/deps/acorn/acorn/dist/acorn");

const root = new URL("../web_static/", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8");
const files = [...html.matchAll(/<script\b[^>]*\bsrc="\/([\w./-]+\.js)"/g)].map((m) => m[1]);
const problems = [];

const onDisk = [...readdirSync(root).filter((f) => f.endsWith(".js")),
  ...readdirSync(new URL("js/", root)).map((f) => "js/" + f)];
for (const f of onDisk) if (!files.includes(f)) problems.push(`${f} is not on the page`);

for (const f of files) {
  readFileSync(new URL(f, root), "utf8").split(/\r?\n/).forEach((line, i) => {
    if (/(^|[^\w.])(window\.)?(prompt|confirm|alert)\(/.test(line)) problems.push(`${f}:${i + 1} opens a browser box; use js/ask.js`);
  });
}

function names(pattern, into = []) {
  if (!pattern) return into;
  if (pattern.type === "Identifier") into.push(pattern.name);
  else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) names(p.value || p.argument, into);
  else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) names(p, into);
  else if (pattern.type === "AssignmentPattern") names(pattern.left, into);
  else if (pattern.type === "RestElement") names(pattern.argument, into);
  return into;
}

const owner = new Map();
const trees = files.map((file, at) => {
  const tree = parse(readFileSync(new URL(file, root), "utf8"), { ecmaVersion: "latest", locations: true });
  for (const node of tree.body) {
    const made = node.type === "VariableDeclaration" ? node.declarations.flatMap((d) => names(d.id))
      : node.type === "FunctionDeclaration" || node.type === "ClassDeclaration" ? [node.id.name] : [];
    for (const name of made) {
      if (owner.has(name)) problems.push(`${name} is declared in ${files[owner.get(name).at]} and in ${file}`);
      else owner.set(name, { at, body: node.type === "FunctionDeclaration" ? node : null });
    }
  }
  return { file, at, tree };
});

// Every free name in a subtree, with whether it is assigned and whether it runs at once.
function walk(node, scopes, now, visit) {
  if (!node || typeof node.type !== "string") return;
  const free = (name) => !scopes.some((s) => s.has(name));
  const each = (value, s = scopes, n = now) => {
    if (Array.isArray(value)) value.forEach((v) => walk(v, s, n, visit));
    else if (value) walk(value, s, n, visit);
  };
  const declared = (body) => {
    const set = new Set();
    for (const s of body || []) {
      if (s.type === "VariableDeclaration") s.declarations.forEach((d) => names(d.id).forEach((x) => set.add(x)));
      else if (/^(Function|Class)Declaration$/.test(s.type)) set.add(s.id.name);
    }
    return set;
  };
  switch (node.type) {
    case "Identifier": if (free(node.name)) visit(node.name, false, now, node); return;
    case "FunctionDeclaration": case "FunctionExpression": case "ArrowFunctionExpression": {
      const set = new Set(node.params.flatMap((p) => names(p)));
      if (node.id) set.add(node.id.name);
      const inner = [set, ...scopes];
      node.params.forEach((p) => walk(p, inner, false, visit));
      walk(node.body, inner, node.runsNow ? now : false, visit);
      return;
    }
    case "Program": each(node.body, scopes); return;
    case "BlockStatement": case "StaticBlock": each(node.body, [declared(node.body), ...scopes]); return;
    case "SwitchStatement": {
      const inner = [declared(node.cases.flatMap((c) => c.consequent)), ...scopes];
      each(node.discriminant); node.cases.forEach((c) => { each(c.test, inner); each(c.consequent, inner); });
      return;
    }
    case "ForStatement": case "ForInStatement": case "ForOfStatement": {
      const head = node.init || node.left;
      const inner = head?.type === "VariableDeclaration" ? [declared([head]), ...scopes] : scopes;
      if (node.left && node.left.type !== "VariableDeclaration") assign(node.left);
      ["init", "left", "right", "test", "update", "body"].forEach((k) => each(node[k], inner));
      return;
    }
    case "CatchClause": each(node.body, [new Set(names(node.param)), ...scopes]); return;
    case "VariableDeclarator": pattern(node.id); each(node.init); return;
    case "AssignmentExpression": assign(node.left); each(node.left); each(node.right); return;
    case "UpdateExpression": assign(node.argument); each(node.argument); return;
    case "MemberExpression": each(node.object); if (node.computed) each(node.property); return;
    case "Property": case "MethodDefinition": case "PropertyDefinition":
      if (node.computed) each(node.key); each(node.value); return;
    case "LabeledStatement": each(node.body); return;
    case "BreakStatement": case "ContinueStatement": return;
    case "CallExpression":
      if (/Function/.test(node.callee.type)) node.callee.runsNow = true;
      node.callee.called = true;
      break;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== "loc" && value && typeof value === "object") {
      if (Array.isArray(value) ? value.some((v) => v?.type) : value.type) each(value);
    }
  }
  function assign(target) {
    for (const name of names(target)) if (free(name)) visit(name, true, now, target);
  }
  function pattern(p) {
    if (p?.type === "ObjectPattern") p.properties.forEach((q) => { if (q.computed) each(q.key); pattern(q.value || q.argument); });
    else if (p?.type === "ArrayPattern") p.elements.forEach(pattern);
    else if (p?.type === "AssignmentPattern") { each(p.right); pattern(p.left); }
  }
}

const uses = new Map(files.map((f) => [f, new Set()]));
for (const { file, at, tree } of trees) {
  const followed = new Set();
  const visit = (name, assigned, now, node, via = "") => {
    const own = owner.get(name);
    if (!own) return;
    if (own.at !== at && !via) uses.get(file).add(files[own.at]);
    if (assigned && own.at !== at && !via) {
      problems.push(`${file}:${node.loc.start.line} assigns ${name}, which belongs to ${files[own.at]}`);
    }
    if (!now) return;
    if (own.at > at) problems.push(`${file} needs ${name} while loading${via}, but ${files[own.at]} loads later`);
    // What a function called at load time needs, it needs then too.
    if (own.body && node.called && !followed.has(name)) {
      followed.add(name);
      own.body.runsNow = true;
      walk(own.body, [], true, (n, a, w, x) => visit(n, a, w, x, `${via} (through ${name})`));
      own.body.runsNow = false;
    }
  };
  if (file !== files.at(-1)) walk(tree, [], true, visit);
  else walk(tree, [], false, visit); // the last file has everything before it
}

// Calculations that can be tried without a page.
for (const f of ["js/detectors.js", "js/fine-math.js"]) {
  for (const used of uses.get(f) ?? []) problems.push(`${f} is for calculations only and uses ${used}`);
  walk(trees.find((t) => t.file === f).tree, [], false, (name, _, __, node) => {
    if (/^(document|window|performance|localStorage|fetch|WebSocket|requestAnimationFrame)$/.test(name)) problems.push(`${f}:${node.loc.start.line} is for calculations only and uses ${name}`);
  });
}

if (process.argv.includes("--graph")) {
  for (const f of files) console.log(`${f.padEnd(26)} ${[...uses.get(f)].map((u) => u.replace(/^js\/|\.js$/g, "")).sort().join(" ")}`);
}
if (problems.length) {
  for (const p of new Set(problems)) console.error("  - " + p);
  console.error(`module-check: ${new Set(problems).size} problem(s)`);
  process.exit(1);
}
console.log(`module-check: ${files.length} files, ${owner.size} names, no crossed boundaries`);
