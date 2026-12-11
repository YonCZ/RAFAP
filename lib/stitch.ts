export interface StoredPageChild {
  id: string;
  name: string;
  type: string;
  absoluteBoundingBox?: Record<string, number>;
}

export interface StoredPage {
  id: string;
  name: string;
  type: "CANVAS";
  backgroundColor: { r: number; g: number; b: number; a: number };
  children: StoredPageChild[];
}

export interface StoredPageIndex {
  fileKey: string;
  pages: StoredPage[];
}

export interface StoredFrame {
  id: string;
  name: string;
  document: Record<string, unknown>;
  components?: Record<string, unknown>;
  componentSets?: Record<string, unknown>;
  styles?: Record<string, unknown>;
  schemaVersion?: number;
  fileKey?: string;
  _figmaAgent?: Record<string, unknown>;
}

export function frameFileName(id: string): string {
  return id.replace(/:/g, "_");
}

function aggregate(
  frames: StoredFrame[],
  key: "components" | "componentSets" | "styles",
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const f of frames) {
    const map = f[key];
    if (map) Object.assign(merged, map);
  }
  return merged;
}

export function pruneDepth(node: Record<string, unknown>, depth: number): Record<string, unknown> {
  if (depth <= 0) {
    const clone = { ...node };
    delete clone.children;
    return clone;
  }
  const kids = node.children as Record<string, unknown>[] | undefined;
  if (!Array.isArray(kids)) return node;
  return { ...node, children: kids.map((c) => pruneDepth(c, depth - 1)) };
}

export function findNodeDocument(
  frames: StoredFrame[],
  id: string,
): { frame: StoredFrame; node: Record<string, unknown> } | null {
  for (const frame of frames) {
    const stack: Record<string, unknown>[] = [frame.document];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur.id === id) return { frame, node: cur };
      const kids = cur.children as Record<string, unknown>[] | undefined;
      if (Array.isArray(kids)) for (const k of kids) stack.push(k);
    }
  }
  return null;
}

export interface EnvelopeOptions {
  depth?: number;
  ids?: string[];
}

export function buildFileEnvelope(
  pageIndex: StoredPageIndex,
  frames: StoredFrame[],
  opts: EnvelopeOptions = {},
): Record<string, unknown> {
  const byId = new Map(frames.map((f) => [f.id, f]));
  const wanted = opts.ids ? new Set(opts.ids) : null;
  const extractedAt = frames
    .map((f) => (f._figmaAgent?.extractedAt as string | undefined) ?? "")
    .sort()
    .pop();

  const canvases = pageIndex.pages.map((page) => ({
    id: page.id,
    name: page.name,
    type: "CANVAS" as const,
    backgroundColor: page.backgroundColor,
    prototypeStartNodeID: null,
    flowStartingPoints: [],
    prototypeDevice: { type: "NONE", rotation: "NONE" },
    scrollBehavior: "SCROLLS" as const,
    children:
      opts.depth !== undefined && opts.depth <= 1
        ?
          []
        : page.children
            .filter((c) => !wanted || wanted.has(c.id))
            .map((c) => {
              const stored = byId.get(c.id);
              if (stored) {
                const doc =
                  opts.depth !== undefined
                    ? pruneDepth(stored.document, Math.max(0, opts.depth - 2))
                    : stored.document;
                return { ...doc, children: (doc as { children?: unknown[] }).children ?? [] };
              }
              return { ...c, children: [] };
            }),
  }));

  return {
    name: "Figma Agent Local File",
    role: "owner",
    lastModified: extractedAt || new Date(0).toISOString(),
    editorType: "figma",
    version: `local-${pageIndex.fileKey}`,
    linkAccess: "inherit",
    schemaVersion: 0,
    document: {
      id: "0:0",
      name: "Document",
      type: "DOCUMENT",
      children: canvases,
    },
    components: aggregate(frames, "components"),
    componentSets: aggregate(frames, "componentSets"),
    styles: aggregate(frames, "styles"),
    _figmaAgent: {
      source: "plugin",
      frameCount: frames.length,
      generatedAt: new Date().toISOString(),
    },
  };
}

export function buildNodesResponse(
  frames: StoredFrame[],
  opts: EnvelopeOptions = {},
  meta?: { fileKey: string },
): Record<string, unknown> {
  const nodes: Record<string, unknown> = {};
  for (const f of frames) {
    nodes[f.id] = {
      document: opts.depth !== undefined ? pruneDepth(f.document, opts.depth) : f.document,
      components: f.components ?? {},
      componentSets: f.componentSets ?? {},
      schemaVersion: f.schemaVersion ?? 0,
      styles: f.styles ?? {},
    };
  }
  const extractedAt = frames
    .map((f) => (f._figmaAgent?.extractedAt as string | undefined) ?? "")
    .sort()
    .pop();
  return {
    name: "Figma Agent Local File",
    role: "owner",
    lastModified: extractedAt || new Date(0).toISOString(),
    editorType: "figma",
    thumbnailUrl: "",
    version: `local-${meta?.fileKey ?? "unknown"}`,
    linkAccess: "inherit",
    nodes,
  };
}
