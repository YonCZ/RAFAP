export interface OutlineOptions {
  maxNodes?: number;
  maxTextChars?: number;
}

export interface OutlinableFrame {
  id: string;
  name: string;
  document: unknown;
}

interface WalkNode {
  id?: string;
  name?: string;
  type?: string;
  children?: unknown;
  characters?: string;
  rotation?: number;
  layoutMode?: string;
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  primaryAxisSizingMode?: string;
  counterAxisSizingMode?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  visible?: boolean;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function rotToken(n: WalkNode): string {
  if (typeof n.rotation !== "number" || n.rotation === 0) return "";
  return `rot ${Math.round(n.rotation * 10) / 10}`;
}

function size(n: WalkNode): string {
  const b = n.absoluteBoundingBox;
  if (!b || typeof b.width !== "number" || typeof b.height !== "number") return "";
  return `${Math.round(b.width)}x${Math.round(b.height)}`;
}

function layoutSummary(n: WalkNode): string {
  const parts: string[] = [];
  const vertical = n.layoutMode === "VERTICAL";
  if (n.layoutMode === "HORIZONTAL" || vertical) parts.push(vertical ? "auto:V" : "auto:H");
  else return "";
  if (typeof n.itemSpacing === "number" && n.itemSpacing > 0) {
    parts.push(`gap ${Math.round(n.itemSpacing)}`);
  }
  const pad: string[] = [];
  if (n.paddingTop) pad.push(`T${Math.round(n.paddingTop)}`);
  if (n.paddingRight) pad.push(`R${Math.round(n.paddingRight)}`);
  if (n.paddingBottom) pad.push(`B${Math.round(n.paddingBottom)}`);
  if (n.paddingLeft) pad.push(`L${Math.round(n.paddingLeft)}`);
  if (pad.length) parts.push(`pad ${pad.join(" ")}`);
  const hIsPrimary = n.layoutMode === "HORIZONTAL";
  const sizing = (axis: "horizontal" | "vertical"): string => {
    const modern = axis === "horizontal" ? n.layoutSizingHorizontal : n.layoutSizingVertical;
    if (typeof modern === "string" && modern) return modern;
    const legacy =
      axis === "horizontal"
        ? hIsPrimary
          ? n.primaryAxisSizingMode
          : n.counterAxisSizingMode
        : hIsPrimary
          ? n.counterAxisSizingMode
          : n.primaryAxisSizingMode;
    return typeof legacy === "string" && legacy ? legacy : "FIXED";
  };
  const sV = sizing("vertical").toLowerCase();
  const sH = sizing("horizontal").toLowerCase();
  if (sV !== "fixed" || sH !== "fixed") parts.push(`size V:${sV} H:${sH}`);
  const main = String(n.primaryAxisAlignItems ?? "");
  const cross = String(n.counterAxisAlignItems ?? "");
  if (main && main !== "MIN" || cross && cross !== "MIN") {
    parts.push(`align main:${main.toLowerCase() || "min"} cross:${cross.toLowerCase() || "min"}`);
  }
  return parts.join(" ");
}

export function buildOutline(frames: OutlinableFrame[], opts: OutlineOptions = {}): string {
  const maxNodes = Math.max(1, Math.min(opts.maxNodes ?? 400, 2000));
  const maxText = Math.max(8, Math.min(opts.maxTextChars ?? 80, 400));
  const out: string[] = [];

  for (const frame of frames) {
    const lines: string[] = [];
    let count = 0;
    let truncated = false;

    const walk = (node: unknown, depth: number): void => {
      if (Array.isArray(node)) {
        for (const v of node) walk(v, depth);
        return;
      }
      if (!node || typeof node !== "object") return;
      const n = node as WalkNode;
      if (++count > maxNodes) {
        truncated = true;
        return;
      }
      const id = typeof n.id === "string" ? n.id : "?";
      const type = typeof n.type === "string" ? n.type : "NODE";
      const indent = "  ".repeat(depth);
      const sz = size(n);
      const hidden = n.visible === false ? " · [hidden]" : "";

      if (type === "TEXT" && typeof n.characters === "string") {
        let chars = oneLine(n.characters);
        if (chars.length > maxText) chars = `${chars.slice(0, maxText - 1)}…`;
        const rot = rotToken(n);
        lines.push(
          `${indent}"${chars}" · ${id} · TEXT${sz ? ` · ${sz}` : ""}${rot ? ` · ${rot}` : ""}${hidden}`,
        );
      } else {
        const parts = [`"${typeof n.name === "string" ? oneLine(n.name) : ""}"`, id, type];
        if (sz) parts.push(sz);
        const rot = rotToken(n);
        if (rot) parts.push(rot);
        const kids = Array.isArray(n.children) ? n.children.length : 0;
        if (kids) parts.push(`${kids} ch`);
        const layout = layoutSummary(n);
        if (layout) parts.push(layout);
        lines.push(`${indent}${parts.join(" · ")}${hidden}`);
        if (Array.isArray(n.children)) walk(n.children, depth + 1);
      }
    };

    const root = frame.document as WalkNode;
    if (root && Array.isArray(root.children)) walk(root.children, 0);

    const rootSz = root ? size(root) : "";
    const total = truncated ? `${maxNodes}+` : String(count);
    lines.unshift(
      `== ${frame.id} "${oneLine(frame.name)}" · ${root?.type ?? "FRAME"}${rootSz ? ` · ${rootSz}` : ""} · ${total} nodes ==`,
    );
    if (truncated) {
      lines.push(`… outline truncated at ${maxNodes} nodes — pass frameIds to narrow, or get_nodes for targeted detail`);
    }
    out.push(lines.join("\n"));
  }

  return out.join("\n\n");
}
