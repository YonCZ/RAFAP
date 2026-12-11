import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAYERS = ["config", "store", "queue", "pull", "queries", "http", "mcp"] as const;
type Layer = (typeof LAYERS)[number];
const RANK = new Map<string, number>(LAYERS.map((layer, rank) => [layer, rank] as const));

type Role = "root" | "server" | "lib" | "plugin" | "other";
type ImportRef = { spec: string; line: number };
type Edge = { from: string; to: string; spec: string; line: number };

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

function roleOf(file: string): Role {
  const r = rel(file);
  if (r === "bridge-server.ts") return "root";
  if (r.startsWith("server/")) return "server";
  if (r.startsWith("lib/")) return "lib";
  if (r.startsWith("plugin/")) return "plugin";
  return "other";
}

function layerOf(file: string): Layer | null {
  if (roleOf(file) !== "server") return null;
  const name = path.basename(file, ".ts");
  return RANK.has(name) ? (name as Layer) : null;
}

function resolveImport(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  const candidates: string[] = [];
  if (/\.(js|mjs|cjs)$/.test(base)) candidates.push(base.replace(/\.(js|mjs|cjs)$/, ".ts"));
  candidates.push(base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.resolve(candidate);
  }
  return null;
}

function collectImports(file: string, text: string): ImportRef[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const refs: ImportRef[] = [];
  const add = (node: ts.Node, specifier: ts.Expression | undefined) => {
    if (!specifier || !ts.isStringLiteral(specifier)) return;
    if (!specifier.text.startsWith(".")) return;
    const line = source.getLineAndCharacterOfPosition(specifier.getStart(source)).line + 1;
    refs.push({ spec: specifier.text, line });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) add(node, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node)) add(node, node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return refs;
}

function importLine(edge: Edge): string {
  return `${rel(edge.from)}:${edge.line} imports "${edge.spec}" (${rel(edge.to)})`;
}

function report(imported: string, rule: string, fix: string): string {
  return `boundaries: violation\n  ${imported}\n  rule: ${rule}\n  fix: ${fix}`;
}

const files = [
  path.join(ROOT, "bridge-server.ts"),
  ...walk(path.join(ROOT, "server")),
  ...walk(path.join(ROOT, "lib")),
  ...walk(path.join(ROOT, "plugin")),
].filter((file) => fs.existsSync(file));
const known = new Set(files);
const violations: string[] = [];

const edges: Edge[] = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  for (const ref of collectImports(file, text)) {
    const target = resolveImport(file, ref.spec);
    if (!target || !known.has(target)) continue;
    edges.push({ from: file, to: target, spec: ref.spec, line: ref.line });
  }
}

for (const file of files) {
  if (roleOf(file) === "server" && !layerOf(file)) {
    violations.push(
      report(
        `${rel(file)} is not a recognized server layer`,
        "server/ files must be named after their layer in config < store < queue < pull < queries < http < mcp.",
        `rename ${rel(file)} to one of server/{${LAYERS.join(",")}}.ts, or move shared non-server logic into lib/.`,
      ),
    );
  }
}

for (const edge of edges) {
  const fromRole = roleOf(edge.from);
  const toRole = roleOf(edge.to);
  if (fromRole === "lib" && (toRole === "server" || toRole === "root" || toRole === "plugin")) {
    const fix =
      toRole === "server"
        ? `move the shared code from ${rel(edge.to)} into lib/ and import that module from ${rel(edge.from)}.`
        : toRole === "root"
          ? `move the shared code from bridge-server.ts into lib/; the entrypoint depends on lib/, never the reverse.`
          : `move the shared code from ${rel(edge.to)} into lib/; plugin/ is downstream of the bridge.`;
    violations.push(report(importLine(edge), "lib/ may not import server/, bridge-server.ts, or plugin/.", fix));
  }
  if (fromRole === "plugin" && (toRole === "server" || toRole === "root" || toRole === "lib")) {
    violations.push(
      report(
        importLine(edge),
        "plugin/ may not import server/, bridge-server.ts, or lib/.",
        `move the shared code from ${rel(edge.to)} into a plugin-local module next to ${rel(edge.from)}; the plugin bundles for Figma without Node or the bridge.`,
      ),
    );
  }
  if (fromRole === "server" && toRole === "root") {
    violations.push(
      report(
        importLine(edge),
        "server/ may not import bridge-server.ts.",
        `move the shared code out of bridge-server.ts into a lower server/ layer, for example server/config.ts, and import that file.`,
      ),
    );
  }
  if (fromRole === "server" && toRole === "plugin") {
    violations.push(
      report(
        importLine(edge),
        "server/ may not import plugin/.",
        `move the shared code out of ${rel(edge.to)} into a lower server/ layer; plugin/ runs inside Figma.`,
      ),
    );
  }
  if (fromRole === "server" && toRole === "server") {
    const fromLayer = layerOf(edge.from);
    const toLayer = layerOf(edge.to);
    if (!fromLayer || !toLayer) continue;
    const fromRank = RANK.get(fromLayer) ?? 0;
    const toRank = RANK.get(toLayer) ?? 0;
    if (fromRank <= toRank) {
      const lower = fromRank > 0 ? LAYERS[fromRank - 1] : null;
      violations.push(
        report(
          importLine(edge),
          `server/${fromLayer}.ts (rank ${fromRank}) may import only lower-ranked server layers, never server/${toLayer}.ts (rank ${toRank}) or an equal rank.`,
          lower
            ? `move the shared code from server/${toLayer}.ts down to server/${lower}.ts (rank ${fromRank - 1}) or lower, then import it from both files.`
            : `move the shared code into lib/; server/config.ts is the lowest layer and may not import another server file.`,
        ),
      );
    }
  }
}

const adjacency = new Map<string, string[]>(files.map((file) => [file, []]));
for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);

function cycleKey(cycle: string[]): string {
  const nodes = cycle.slice(0, -1).map(rel);
  let best = 0;
  for (let i = 1; i < nodes.length; i += 1) if (nodes[i] < nodes[best]) best = i;
  return nodes.slice(best).concat(nodes.slice(0, best)).join(" -> ");
}

function cycleFix(cycle: string[]): string {
  const members = cycle.slice(0, -1);
  const roles = new Set(members.map(roleOf));
  const layers = members.filter((file) => roleOf(file) === "server").map(layerOf);
  if (roles.size === 1 && roles.has("server") && layers.every((layer) => layer !== null)) {
    const minRank = Math.min(...layers.map((layer) => RANK.get(layer as Layer) ?? 0));
    return minRank > 0
      ? `move the shared code into server/${LAYERS[minRank - 1]}.ts (rank ${minRank - 1}), below every member of the cycle.`
      : "move the shared code into lib/; server/config.ts is the lowest server layer and must not take part in a cycle.";
  }
  if (roles.has("plugin")) {
    return "merge the cycling plugin modules or extract the shared part into a plugin-local file that neither imports.";
  }
  if (roles.has("lib")) {
    return "merge the cycling files or move the shared code into a new lib/ module that neither side imports.";
  }
  return "extract the shared code into a lower module that both files may import.";
}

const color = new Map<string, 0 | 1 | 2>();
const stack: string[] = [];
const seenCycles = new Set<string>();

function visitFile(file: string) {
  color.set(file, 1);
  stack.push(file);
  for (const next of adjacency.get(file) ?? []) {
    const state = color.get(next) ?? 0;
    if (state === 0) visitFile(next);
    else if (state === 1) {
      const start = stack.indexOf(next);
      const cycle = stack.slice(start).concat(next);
      const key = cycleKey(cycle);
      if (!seenCycles.has(key)) {
        seenCycles.add(key);
        violations.push(
          report(`${key} -> ${key.split(" -> ")[0]}`, "no circular imports are allowed between scanned files.", cycleFix(cycle)),
        );
      }
    }
  }
  stack.pop();
  color.set(file, 2);
}

for (const file of [...files].sort()) {
  if ((color.get(file) ?? 0) === 0) visitFile(file);
}

if (violations.length > 0) {
  console.error(violations.join("\n\n"));
  process.exit(1);
}

console.log(`boundaries OK: ${files.length} files, ${edges.length} relative imports, no cycles.`);
