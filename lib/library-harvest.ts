import * as fs from "node:fs";
import * as path from "node:path";

export interface HarvestedStyle {
  nodeId: string;
  name: string;
  description: string;
  styleType: string;
}

export interface LibraryHarvest {
  fileKey: string;
  harvestedAt: string;
  styles: Record<string, HarvestedStyle>;
  transitions?: Record<string, HarvestedTransition>;
  source?: string;
}

export interface UnresolvedStyle {
  key: string;
  name: string;
  usedBy: string[];
}

export interface HarvestedTransition {
  transitionNodeID?: string;
  transitionDuration?: number;
  transitionEasing?: string;
}

interface PageIndexStyleEntry {
  key: string;
  name: string;
  description?: string;
  remote?: boolean;
  styleType: string;
}

function safeFileName(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function writeLibraryHarvest(
  librariesDir: string,
  fileKey: string,
  stylesByNodeId: Record<string, PageIndexStyleEntry>,
  now = new Date(),
): LibraryHarvest | null {
  const styles: Record<string, HarvestedStyle> = {};
  for (const [nodeId, entry] of Object.entries(stylesByNodeId ?? {})) {
    if (!entry?.key || !nodeId) continue;
    if (nodeId.startsWith("S:")) continue;
    styles[entry.key] = {
      nodeId,
      name: entry.name ?? "",
      description: entry.description ?? "",
      styleType: entry.styleType ?? "",
    };
  }
  if (!Object.keys(styles).length) return null;
  const harvest: LibraryHarvest = {
    fileKey,
    harvestedAt: now.toISOString(),
    styles,
    source: "plugin-harvest",
  };
  fs.mkdirSync(librariesDir, { recursive: true });
  fs.writeFileSync(path.join(librariesDir, `${safeFileName(fileKey)}.json`), JSON.stringify(harvest, null, 2));
  return harvest;
}

export function loadLibraryIndex(librariesDir: string): Map<string, HarvestedStyle> {
  const index = new Map<string, HarvestedStyle>();
  let files: string[] = [];
  try {
    files = fs.readdirSync(librariesDir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return index;
  }
  for (const file of files) {
    let harvest: LibraryHarvest | null = null;
    try {
      harvest = JSON.parse(fs.readFileSync(path.join(librariesDir, file), "utf8"));
    } catch {
      continue;
    }
    for (const [key, style] of Object.entries(harvest?.styles ?? {})) {
      if (!style?.nodeId) continue;
      if (style.nodeId.startsWith("S:")) continue;
      index.set(key, style);
    }
  }
  return index;
}

export function bootstrapFromRestStyles(
  stylesMap: Record<string, any>,
): Record<string, HarvestedStyle> {
  const styles: Record<string, HarvestedStyle> = {};
  for (const [nodeId, meta] of Object.entries(stylesMap ?? {})) {
    const m = meta as PageIndexStyleEntry;
    if (!nodeId || !m?.key) continue;
    styles[m.key] = {
      nodeId,
      name: m.name ?? "",
      description: m.description ?? "",
      styleType: m.styleType ?? "",
    };
  }
  return styles;
}

export function bootstrapTransitionsFromDocument(
  documentRoot: unknown,
): Record<string, HarvestedTransition> {
  const transitions: Record<string, HarvestedTransition> = {};
  for (const node of walkNodes(documentRoot)) {
    if (typeof node.id !== "string" || typeof node.transitionNodeID !== "string") continue;
    const t: HarvestedTransition = { transitionNodeID: node.transitionNodeID };
    if (typeof node.transitionDuration === "number") t.transitionDuration = node.transitionDuration;
    if (typeof node.transitionEasing === "string") t.transitionEasing = node.transitionEasing;
    transitions[node.id] = t;
  }
  return transitions;
}

export function writeRestBootstrap(
  librariesDir: string,
  realFileKey: string,
  envelope: { styles?: Record<string, any>; document?: unknown },
  now = new Date(),
): LibraryHarvest | null {
  const styles = bootstrapFromRestStyles(envelope?.styles ?? {});
  const transitions = bootstrapTransitionsFromDocument(envelope.document);
  if (!Object.keys(styles).length && !Object.keys(transitions).length) return null;
  const harvest: LibraryHarvest = {
    fileKey: realFileKey,
    harvestedAt: now.toISOString(),
    styles,
    ...(Object.keys(transitions).length ? { transitions } : {}),
    source: "rest-bootstrap",
  };
  fs.mkdirSync(librariesDir, { recursive: true });
  fs.writeFileSync(
    path.join(librariesDir, `bootstrap_${safeFileName(realFileKey)}.json`),
    JSON.stringify(harvest, null, 2),
  );
  return harvest;
}

export function hasRestBootstrap(librariesDir: string, realFileKey: string): boolean {
  return fs.existsSync(path.join(librariesDir, `bootstrap_${safeFileName(realFileKey)}.json`));
}

function* walkNodes(root: unknown): Generator<Record<string, any>> {
  const stack: unknown[] = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== "object") continue;
    yield n as Record<string, any>;
    const kids = Array.isArray((n as any).children) ? (n as any).children : [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

export interface RewriteResult {
  resolved: number;
  unresolved: UnresolvedStyle[];
}

export function rewriteFrameStyles(frame: any, index: Map<string, HarvestedStyle>): RewriteResult {
  const styles = frame?.styles;
  if (!styles || typeof styles !== "object") return { resolved: 0, unresolved: [] };

  const rename = new Map<string, string>();
  const unresolvedByMarker = new Map<string, UnresolvedStyle>();
  const rewritten: Record<string, unknown> = {};
  let resolved = 0;
  for (const [markerId, raw] of Object.entries(styles)) {
    const meta = raw as PageIndexStyleEntry;
    const key = typeof meta?.key === "string" ? meta.key : undefined;
    const lib = key ? index.get(key) : undefined;
    if (lib) {
      rewritten[lib.nodeId] = meta;
      rename.set(markerId, lib.nodeId);
      if (meta?.remote === true) resolved++;
      continue;
    }
    if (meta?.remote === true && key) {
      unresolvedByMarker.set(markerId, { key, name: meta.name ?? "", usedBy: [] });
    }
    rewritten[markerId] = meta;
  }
  frame.styles = rewritten;

  const unresolvedByKey = new Map<string, UnresolvedStyle>();
  for (const u of unresolvedByMarker.values()) unresolvedByKey.set(u.key, u);
  for (const node of walkNodes(frame?.document)) {
    const bindings = node.styles;
    if (bindings && typeof bindings === "object") {
      const hits = new Set<string>();
      for (const [field, value] of Object.entries(bindings)) {
        if (typeof value !== "string") continue;
        const to = rename.get(value);
        if (to !== undefined) bindings[field] = to;
        else {
          const entry = unresolvedByMarker.get(value);
          if (entry) hits.add(entry.key);
        }
      }
      if (hits.size) {
        const usedBy = typeof node.id === "string" ? node.id : "";
        if (usedBy) for (const key of hits) unresolvedByKey.get(key)?.usedBy.push(usedBy);
      }
    }
    const sot = node.styleOverrideTable;
    if (sot && typeof sot === "object") {
      for (const entry of Object.values(sot as Record<string, Record<string, unknown>>)) {
        if (!entry || typeof entry !== "object") continue;
        for (const field of ["inheritFillStyleId", "inheritTextStyleId"]) {
          const v = entry[field];
          if (typeof v !== "string") continue;
          const to = rename.get(v);
          if (to !== undefined) entry[field] = to;
        }
      }
    }
  }

  return { resolved, unresolved: [...unresolvedByMarker.values()] };
}

export function collectUnresolvedStyles(
  frames: any[],
  index: Map<string, HarvestedStyle>,
): UnresolvedStyle[] {
  const byKey = new Map<string, UnresolvedStyle>();
  for (const f of frames) {
    const { unresolved } = rewriteFrameStyles(f, index);
    for (const u of unresolved) {
      const existing = byKey.get(u.key);
      if (existing) existing.usedBy.push(...u.usedBy.filter((id) => !existing.usedBy.includes(id)));
      else byKey.set(u.key, { ...u });
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function loadTransitionTable(
  librariesDir: string,
  realFileKey: string,
): Map<string, HarvestedTransition> {
  const table = new Map<string, HarvestedTransition>();
  let harvest: LibraryHarvest | null = null;
  try {
    harvest = JSON.parse(
      fs.readFileSync(path.join(librariesDir, `bootstrap_${safeFileName(realFileKey)}.json`), "utf8"),
    );
  } catch {
    return table;
  }
  for (const [nodeId, t] of Object.entries(harvest?.transitions ?? {})) {
    if (nodeId && t?.transitionNodeID) table.set(nodeId, t);
  }
  return table;
}

export function applyTransitionTable(
  frame: any,
  table: Map<string, HarvestedTransition>,
): number {
  if (!table.size) return 0;
  let injected = 0;
  for (const node of walkNodes(frame?.document)) {
    const t = typeof node.id === "string" ? table.get(node.id) : undefined;
    if (!t) continue;
    if (node.transitionNodeID === undefined && t.transitionNodeID !== undefined) {
      node.transitionNodeID = t.transitionNodeID;
    }
    if (t.transitionDuration !== undefined) node.transitionDuration = t.transitionDuration;
    if (t.transitionEasing !== undefined) node.transitionEasing = t.transitionEasing;
    injected++;
  }
  return injected;
}
