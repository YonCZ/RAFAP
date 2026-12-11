export interface SearchHit {
  id: string;
  name: string;
  type: string;
  frameId: string;
  frameName: string;
  fileKey?: string;
  matchedOn?: "name" | "text" | "type";
  characters?: string;
}

export interface SearchOptions {
  query?: string;
  type?: string;
  limit?: number;
}

interface WalkableNode {
  id?: string;
  name?: string;
  type?: string;
  children?: unknown;
  characters?: string;
}

export interface SearchableFrame {
  id: string;
  name: string;
  document: unknown;
  fileKey?: string;
}

function walk(node: unknown, out: WalkableNode[]): void {
  if (Array.isArray(node)) {
    for (const v of node) walk(v, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const n = node as WalkableNode;
  out.push(n);
  if (Array.isArray(n.children)) walk(n.children, out);
}

const nodeIndex = new WeakMap<object, WalkableNode[]>();

function indexedNodes(document: unknown): WalkableNode[] {
  if (!document || typeof document !== "object") {
    const nodes: WalkableNode[] = [];
    walk(document, nodes);
    return nodes;
  }
  const cached = nodeIndex.get(document);
  if (cached) return cached;
  const nodes: WalkableNode[] = [];
  walk(document, nodes);
  nodeIndex.set(document, nodes);
  return nodes;
}

export function searchNodes(frames: SearchableFrame[], opts: SearchOptions = {}): SearchHit[] {
  const query = typeof opts.query === "string" ? opts.query.trim() : "";
  const type = typeof opts.type === "string" ? opts.type.trim().toUpperCase() : "";
  if (!query && !type) {
    throw new Error("search_nodes needs a query (name/text substring) and/or a type (node type, e.g. 'TEXT')");
  }
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  const needle = query.toLowerCase();
  const hits: SearchHit[] = [];

  for (const frame of frames) {
    for (const n of indexedNodes(frame.document)) {
      if (hits.length >= limit) return hits;
      if (typeof n.id !== "string" || typeof n.type !== "string") continue;
      if (type && n.type.toUpperCase() !== type) continue;
      let matchedOn: "name" | "text" | undefined;
      if (query) {
        const nameHit = typeof n.name === "string" && n.name.toLowerCase().includes(needle);
        const textHit = n.type === "TEXT" && typeof n.characters === "string" && n.characters.toLowerCase().includes(needle);
        if (!nameHit && !textHit) continue;
        matchedOn = nameHit ? "name" : "text";
      }
      hits.push({
        id: n.id,
        name: typeof n.name === "string" ? n.name : "",
        type: n.type,
        frameId: frame.id,
        frameName: frame.name,
        fileKey: frame.fileKey,
        matchedOn: query ? matchedOn : "type",
        characters:
          n.type === "TEXT" && typeof n.characters === "string"
            ? n.characters.length > 60
              ? `${n.characters.slice(0, 60)}…`
              : n.characters
            : undefined,
      });
    }
  }
  return hits;
}
