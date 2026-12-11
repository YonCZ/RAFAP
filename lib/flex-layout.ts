export interface FlexLayoutOptions {
  maxNodes?: number;
}

export interface FlexLayoutFrame {
  id: string;
  name: string;
  document: unknown;
}

interface WalkNode {
  id?: string;
  name?: string;
  type?: string;
  children?: unknown;
  rotation?: number;
  layoutMode?: string;
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  layoutWrap?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  primaryAxisSizingMode?: string;
  counterAxisSizingMode?: string;
  layoutGrow?: number;
  layoutAlign?: string;
  absoluteBoundingBox?: { width: number; height: number };
}

function isAuto(n: WalkNode): boolean {
  return n.layoutMode === "HORIZONTAL" || n.layoutMode === "VERTICAL";
}

export function axisSizing(n: WalkNode, axis: "horizontal" | "vertical"): string {
  const modern = axis === "horizontal" ? n.layoutSizingHorizontal : n.layoutSizingVertical;
  if (typeof modern === "string" && modern) return modern;
  const horizontalIsPrimary = n.layoutMode === "HORIZONTAL";
  const legacy =
    axis === "horizontal"
      ? horizontalIsPrimary
        ? n.primaryAxisSizingMode
        : n.counterAxisSizingMode
      : horizontalIsPrimary
        ? n.counterAxisSizingMode
        : n.primaryAxisSizingMode;
  if (typeof legacy === "string" && legacy) return legacy;
  return "FIXED";
}

const JUSTIFY: Record<string, string> = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  SPACE_BETWEEN: "space-between",
};

const ALIGN: Record<string, string> = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  BASELINE: "baseline",
  STRETCH: "stretch",
};

function oneLine(s: unknown): string {
  return typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
}

function rounded(v: number | undefined): number {
  return Math.round(Number(v ?? 0));
}

function rotationDeg(n: WalkNode): number | null {
  return typeof n.rotation === "number" && n.rotation !== 0 ? Math.round(n.rotation * 10) / 10 : null;
}

function rotateDecls(n: WalkNode): string {
  const rot = rotationDeg(n);
  if (rot === null) return "";
  return `rotate(${-rot}deg); transform-origin: top left`;
}

function containerCss(n: WalkNode): string {
  const decls: string[] = ["display: flex"];
  decls.push(`flex-direction: ${n.layoutMode === "VERTICAL" ? "column" : "row"}`);
  if (typeof n.itemSpacing === "number" && n.itemSpacing > 0) {
    decls.push(`gap: ${rounded(n.itemSpacing)}px`);
  }
  const pads = [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft];
  if (pads.some((p) => typeof p === "number" && p > 0)) {
    decls.push(`padding: ${pads.map((p) => `${rounded(p)}px`).join(" ")}`);
  }
  const jc = JUSTIFY[String(n.primaryAxisAlignItems ?? "")];
  if (jc && jc !== "flex-start") decls.push(`justify-content: ${jc}`);
  const ai = ALIGN[String(n.counterAxisAlignItems ?? "")];
  if (ai && ai !== "flex-start") decls.push(`align-items: ${ai}`);
  if (n.layoutWrap === "WRAP") decls.push("flex-wrap: wrap");
  return decls.join("; ") + ";";
}

function childAxisPhrase(n: WalkNode, axis: "horizontal" | "vertical", primaryAxis: "horizontal" | "vertical"): string {
  const sizing = axisSizing(n, axis);
  const bb = n.absoluteBoundingBox;
  const px = axis === "horizontal" ? rounded(bb?.width) : rounded(bb?.height);
  if (sizing === "HUG") return `${axis === "horizontal" ? "w" : "h"}:fit-content`;
  if (sizing === "FILL") {
    return axis === primaryAxis ? `${axis === "horizontal" ? "w" : "h"}:flex:1` : `${axis === "horizontal" ? "w" : "h"}:stretch`;
  }
  if (sizing === "INTRINSIC") return `${axis === "horizontal" ? "w" : "h"}:fit-content`;
  return `${axis === "horizontal" ? "w" : "h"}:${px}px`;
}

function childNote(n: WalkNode, parentLayoutMode: string): string {
  const primaryAxis = parentLayoutMode === "VERTICAL" ? "vertical" : "horizontal";
  const parts = [childAxisPhrase(n, "horizontal", primaryAxis), childAxisPhrase(n, "vertical", primaryAxis)];
  if (typeof n.layoutGrow === "number" && n.layoutGrow > 0) parts.push(`flex-grow:${rounded(n.layoutGrow)}`);
  const selfAlign = ALIGN[String(n.layoutAlign ?? "")];
  if (selfAlign && n.layoutAlign !== "INHERIT") parts.push(`align-self:${selfAlign}`);
  const rot = rotateDecls(n);
  if (rot) parts.push(`transform:${rot}`);
  return parts.join(" · ");
}

export function buildFlexLayout(frames: FlexLayoutFrame[], opts: FlexLayoutOptions = {}): string {
  const maxNodes = Math.max(1, Math.min(opts.maxNodes ?? 400, 2000));
  const out: string[] = [];

  for (const frame of frames) {
    const lines: string[] = [];
    let count = 0;
    let truncated = false;

    const walk = (node: unknown, depth: number): void => {
      if (truncated) return;
      if (Array.isArray(node)) {
        for (const v of node) walk(v, depth);
        return;
      }
      if (!node || typeof node !== "object") return;
      const n = node as WalkNode;
      const indent = "  ".repeat(depth);
      const id = typeof n.id === "string" ? n.id : "?";
      const name = oneLine(n.name) || "(unnamed)";
      const bb = n.absoluteBoundingBox;
      const sz = bb ? ` · ${rounded(bb.width)}x${rounded(bb.height)}` : "";

      if (isAuto(n)) {
        if (++count > maxNodes) {
          truncated = true;
          return;
        }
        const dir = n.layoutMode === "VERTICAL" ? "column" : "row";
        const rot = rotateDecls(n);
        lines.push(
          `${indent}"${name}" (${id}) · flex ${dir}${sz}${rot ? ` · transform: ${rot}` : ""}`,
        );
        lines.push(`${indent}  ${containerCss(n)}`);
        const kids = Array.isArray(n.children) ? (n.children as WalkNode[]) : [];
        const noted = kids.filter((k) => k && typeof k === "object" && String(k.type) !== "TEXT");
        if (noted.length) {
          lines.push(`${indent}  children:`);
          for (const k of noted) {
            const kid = k as WalkNode;
            const kidId = typeof kid.id === "string" ? kid.id : "?";
            lines.push(`${indent}  · "${oneLine(kid.name) || "(unnamed)"}" (${kidId}): ${childNote(kid, String(n.layoutMode))}`);
          }
        }
        if (Array.isArray(n.children)) walk(n.children, depth + 1);
      } else {
        const rot = rotateDecls(n);
        if (rot) {
          if (++count > maxNodes) {
            truncated = true;
            return;
          }
          lines.push(`${indent}"${name}" (${id})${sz} · transform: ${rot}`);
        }
        if (Array.isArray(n.children)) walk(n.children, depth);
      }
    };

    const root = frame.document as WalkNode;
    if (root && isAuto(root)) {
      walk(root, 0);
    } else {
      lines.push(`"${oneLine(frame.name)}" (${frame.id}) · no auto-layout (absolutely positioned children)`);
      if (Array.isArray(root?.children)) walk(root.children, 0);
    }

    if (truncated) {
      lines.push(`... flex digest truncated at ${maxNodes} nodes. Pass frameIds to narrow it.`);
    }
    lines.unshift(`== ${frame.id} "${oneLine(frame.name)}" · flex layout ==`);
    out.push(lines.join("\n"));
  }

  return out.join("\n\n");
}
