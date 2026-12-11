import {
  MIXED,
  buildTextOverrides,
  buildTypeStyle,
  flatMainKey,
  mapColor,
  mapConstraints,
  mapEffects,
  mapPaints,
  omitEmpty,
  styleIdValue,
  type SegmentInput,
  type StyleSource,
} from "./lib/rest-mapping";

const PLUGIN_VERSION = "4.0.3";
const MAX_NODES_PER_EXTRACTION = 20000;

figma.showUI(__html__, { width: 220, height: 52 });

function sanitize(value: unknown): unknown {
  if (typeof value === "symbol") return "figma::mixed";
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as object)) {
      const v = sanitize((value as Record<string, unknown>)[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return value;
}

function postToUI(msg: unknown) {
  figma.ui.postMessage(sanitize(msg));
}

function discoverMaxFontSize(t: TextNode): number {
  for (const candidate of [100000, 50000, 20000, 10000, 5000, 2000]) {
    try {
      t.fontSize = candidate;
      const rb = t.fontSize;
      if (typeof rb === "number" && rb >= 1000) return Math.min(rb, candidate);
    } catch {}
  }
  return 1000;
}

async function probeFonts(requested?: { family: string; style?: string }[]): Promise<unknown> {
  const wanted: FontName[] = [];
  if (Array.isArray(requested) && requested.length) {
    for (const f of requested) {
      if (typeof f?.family === "string" && f.family) {
        wanted.push({ family: f.family, style: typeof f.style === "string" ? f.style : "Regular" });
      }
    }
  } else {
    await figma.loadAllPagesAsync();
    const seen = new Set<string>();
    const visit = (node: BaseNode): void => {
      if (node.type === "TEXT") {
        const t = node as TextNode;
        const fn = (t as unknown as { fontName: FontName | typeof figma.mixed }).fontName;
        if (fn && fn !== figma.mixed) {
          seen.add(`${fn.family}\u0000${fn.style}`);
        } else {
          for (let i = 0; i < t.characters.length; i++) {
            const r = t.getRangeFontName(i, i + 1) as FontName;
            if (r) seen.add(`${r.family}\u0000${r.style}`);
          }
        }
      }
      for (const c of (node as ChildrenMixin).children ?? []) visit(c);
    };
    for (const page of figma.root.children) visit(page);
    for (const key of seen) {
      const [family, style] = key.split("\u0000");
      wanted.push({ family, style });
    }
  }

  const fonts: Record<string, unknown>[] = [];
  await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  for (const font of wanted) {
    const entry: Record<string, unknown> = { family: font.family, style: font.style };
    try {
      await figma.loadFontAsync(font);
      const t = figma.createText();
      try {
        t.textAutoResize = "HEIGHT";
        t.fontName = font;
        t.lineHeight = { unit: "AUTO" };
        t.characters = "Ag\nAg\nAg\nAg\nAg";
        const samples: { size: number; linePx: number }[] = [];
        {
          const cap = discoverMaxFontSize(t);
          t.resize(cap * 3, t.height);
          const nHi = Math.min(3000, Math.max(200, Math.ceil(4e7 / cap)), cap - 200);
          const half = Math.floor(cap / 2);
          const nLo = Math.max(50, Math.min(1500, Math.ceil(nHi / 2), half - 100));
          for (let i = 0; i < nHi; i++) {
            t.fontSize = cap - i;
            samples.push({ size: t.fontSize, linePx: t.height / 5 });
          }
          for (let i = 0; i < nLo; i++) {
            t.fontSize = half - i;
            samples.push({ size: t.fontSize, linePx: t.height / 5 });
          }
        }
        entry.samples = samples;
      } finally {
        t.remove();
      }
    } catch (e) {
      entry.error = (e as Error).message ?? String(e);
    }
    fonts.push(entry);
  }
  return { fonts, probedAt: new Date().toISOString() };
}

figma.ui.onmessage = async (msg: any) => {
  if (msg.type === "export-selection") {
    const selection = figma.currentPage.selection;
    if (selection.length === 0) {
      figma.notify("⚠️ Please select a frame first!");
      return;
    }
    const frames: any[] = [];
    for (const node of selection) {
      try {
        frames.push(await extractFramePayload(node));
      } catch (e) {
        figma.notify(`⚠️ ${node.name}: ${(e as Error).message}`);
      }
    }
    if (frames.length) postToUI({ type: "selection-data", payload: frames });
  }

  if (msg.type === "export-page-index") {
    postToUI({ type: "page-index-data", payload: await buildPageIndex() });
  }

  if (msg.type === "agent-command") {
    const { commandId, commandType, params } = msg;
    try {
      let payload: any;
      if (commandType === "page-index") {
        payload = await buildPageIndex();
      } else if (commandType === "frame") {
        const node = await figma.getNodeByIdAsync(params.id);
        if (!node || !("visible" in node)) throw new Error(`node ${params.id} not found in this file`);
        payload = await extractFramePayload(node as SceneNode);
      } else if (commandType === "selection") {
        const sel = figma.currentPage.selection;
        if (sel.length === 0) throw new Error("nothing is selected in Figma");
        payload = [];
        for (const node of sel) payload.push(await extractFramePayload(node));
      } else if (commandType === "export") {
        payload = await exportNodes(params.ids, params.format, params.scale);
      } else if (commandType === "rename") {
        const renames: Array<{ id: string; name: string }> = params.renames ?? [];
        if (!Array.isArray(renames) || renames.length === 0) {
          throw new Error("rename needs {renames: [{id, name}]}");
        }
        const applied: Array<{ id: string; name: string }> = [];
        const notFound: string[] = [];
        for (const r of renames) {
          const node = await figma.getNodeByIdAsync(String(r.id));
          if (!node) {
            notFound.push(String(r.id));
            continue;
          }
          node.name = String(r.name).slice(0, 100);
          applied.push({ id: String(r.id), name: node.name });
        }
        payload = { applied, notFound };
      } else if (commandType === "probe-fonts") {
        payload = await probeFonts(params?.fonts);
      } else {
        throw new Error(`unknown command type: ${commandType}`);
      }
      postToUI({ type: "command-result", commandId, payload });
    } catch (e) {
      postToUI({ type: "command-result", commandId, error: (e as Error).message });
    }
  }
};

interface ExtractContext {
  components: Record<string, unknown>;
  componentSets: Record<string, unknown>;
  styles: Record<string, unknown>;
  mainIndexes: Map<string, Map<string, any>>;
  instanceMains: Map<string, ComponentNode>;
}

function buildMainIndex(main: ComponentNode): Map<string, any> {
  const index = new Map<string, any>();
  const stack: any[] = [main];
  while (stack.length) {
    const cur = stack.pop()!;
    if (typeof cur.id === "string") {
      const flat = flatMainKey(cur.id);
      if (!index.has(flat)) index.set(flat, cur);
      if (!index.has(cur.id)) index.set(cur.id, cur);
    }
    if ("children" in cur && Array.isArray((cur as any).children)) {
      const kids = (cur as any).children as readonly any[];
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }
  return index;
}

function mainCorrespondent(node: any, ctx: ExtractContext): any | null {
  if (typeof node?.id === "string") {
    const m = /^I([^;]+);(.+)$/.exec(node.id);
    if (m) {
      const main = ctx.instanceMains.get(m[1]);
      if (!main) return null;
      const index = ctx.mainIndexes.get(main.id);
      if (!index) return null;
      return index.get(flatMainKey(m[2])) ?? index.get(m[2]) ?? null;
    }
  }
  const chain: number[] = [];
  let cur: any = node;
  let guard = 0;
  while (cur && cur.type !== "INSTANCE" && guard++ < 64) {
    const parent = cur.parent;
    if (!parent || !Array.isArray(parent.children)) return null;
    const idx = parent.children.indexOf(cur);
    if (idx < 0) return null;
    chain.unshift(idx);
    cur = parent;
  }
  if (!cur || cur.type !== "INSTANCE") return null;
  const main = ctx.instanceMains.get(cur.id);
  if (!main) return null;
  let mc: any = main;
  for (const idx of chain) {
    const kids = mc.children;
    if (!Array.isArray(kids) || idx >= kids.length) return null;
    mc = kids[idx];
  }
  return mc ?? null;
}

function mainProp(mc: any, key: string): unknown {
  try {
    return mc?.[key];
  } catch {
    return undefined;
  }
}

function lastSegmentStyleId(node: any, key: string): string | undefined {
  try {
    const segs = node.getStyledTextSegments([key]) as any[];
    for (let i = segs.length - 1; i >= 0; i--) {
      const v = styleIdValue(segs[i]?.[key]);
      if (v) return v;
    }
  } catch {}
  return undefined;
}

async function effectiveFileKey(): Promise<string> {
  if (figma.fileKey) return figma.fileKey;
  await loadAllPagesSafe();
  const ids = figma.root.children
    .map((p) => p.id)
    .sort()
    .join(",");
  let h = 5381;
  for (let i = 0; i < ids.length; i++) h = ((h << 5) + h + ids.charCodeAt(i)) >>> 0;
  return `local-${h.toString(36)}`;
}

async function loadAllPagesSafe(): Promise<void> {
  try {
    await figma.loadAllPagesAsync();
  } catch {}
}

async function buildPageIndex() {
  await loadAllPagesSafe();
  const styles: Record<string, unknown> = {};
  await enumerateLocalStyles(styles);
  const pages = figma.root.children.map((page) => {
    const bg = ((page as any).backgrounds ?? []).find((p: any) => p.visible !== false && p.color);
    return {
      id: page.id,
      name: page.name,
      type: "CANVAS" as const,
      backgroundColor: mapColor(bg?.color ?? { r: 1, g: 1, b: 1 }),
      children: page.children.map((c) => ({
        id: c.id,
        name: c.name,
        type: restNodeType(c.type),
        absoluteBoundingBox: absoluteBox(c),
      })),
    };
  });
  return { fileKey: await effectiveFileKey(), pages, styles };
}

interface ExtractionResult {
  document: Record<string, unknown>;
  components: Record<string, unknown>;
  componentSets: Record<string, unknown>;
  styles: Record<string, unknown>;
}

async function extractFramePayload(node: SceneNode): Promise<Record<string, unknown>> {
  const { document, components, componentSets, styles } = await extractTree(node);
  return {
    id: node.id,
    name: node.name,
    document,
    components,
    componentSets,
    styles,
    schemaVersion: 0,
    fileKey: await effectiveFileKey(),
    _figmaAgent: {
      source: "plugin",
      extractedAt: new Date().toISOString(),
      pluginVersion: PLUGIN_VERSION,
    },
  };
}

async function enumerateLocalStyles(styles: Record<string, unknown>): Promise<void> {
  try {
    const lists = await Promise.all([
      (figma as any).getLocalPaintStylesAsync?.(),
      (figma as any).getLocalTextStylesAsync?.(),
      (figma as any).getLocalEffectStylesAsync?.(),
      (figma as any).getLocalGridStylesAsync?.(),
    ]);
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const st of list as any[]) {
        if (typeof st.id !== "string" || !st.id) continue;
        const suffix = st.id.includes(",") ? st.id.slice(st.id.indexOf(",") + 1) : st.id;
        const nodeId = suffix || st.id;
        if (styles[nodeId]) continue;
        styles[nodeId] = {
          key: st.key,
          name: st.name,
          description: st.description ?? "",
          remote: st.remote === true,
          styleType: restStyleType(st.type),
        };
      }
    }
  } catch {}
}

async function extractTree(root: SceneNode): Promise<ExtractionResult> {
  const ctx: ExtractContext = {
    components: {},
    componentSets: {},
    styles: {},
    mainIndexes: new Map(),
    instanceMains: new Map(),
  };
  const { components, componentSets, styles } = ctx;

  await enumerateLocalStyles(styles);

  const objByNode = new Map<BaseNode, Record<string, unknown>>();
  const stack: SceneNode[] = [root];
  let count = 0;

  while (stack.length) {
    const node = stack.pop()!;
    if (++count > MAX_NODES_PER_EXTRACTION) {
      throw new Error(`frame too large: more than ${MAX_NODES_PER_EXTRACTION} nodes — split the extraction`);
    }
    let obj: Record<string, unknown>;
    try {
      obj = await serializeNode(node, ctx);
    } catch (e) {
      obj = omitEmpty({
        id: node.id,
        name: node.name,
        type: restNodeType(node.type),
        ...(node.visible === false ? { visible: false } : {}),
        absoluteBoundingBox: absoluteBox(node),
      });
      figmaAgentExt(obj).error = `serialization failed: ${(e as Error).message}`;
    }
    objByNode.set(node, obj);

    if ("children" in node) {
      const kids = (node as BaseNode & { children: readonly SceneNode[] }).children;
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }

  for (const [node, obj] of objByNode) {
    if ("children" in node) {
      const kids = (node as BaseNode & { children: readonly SceneNode[] }).children;
      obj.children = kids.map((c) => objByNode.get(c)).filter(Boolean);
    }
  }

  const document = objByNode.get(root);
  if (!document) throw new Error("extraction failed: root node missing");
  return { document, components, componentSets, styles };
}

const TYPE_MAP: Record<string, string> = {
  POLYGON: "REGULAR_POLYGON",
};

function restNodeType(pluginType: string): string {
  return TYPE_MAP[pluginType] ?? pluginType;
}

function restStyleType(pluginType: string): string {
  return pluginType === "PAINT" ? "FILL" : pluginType;
}

function absoluteBox(node: SceneNode): Record<string, number> | undefined {
  const bb = (node as any).absoluteBoundingBox;
  if (!bb) return undefined;
  return { x: bb.x, y: bb.y, width: bb.width, height: bb.height };
}

function parentHasAutoLayout(node: BaseNode): boolean {
  const parent = node.parent;
  if (!parent || !("layoutMode" in parent)) return false;
  const mode = (parent as any).layoutMode;
  return mode && mode !== "NONE";
}

function paintArray(paints: unknown): Record<string, unknown>[] | string {
  if (typeof paints === "symbol") return MIXED;
  if (Array.isArray(paints)) return mapPaints(paints as Paint[]);
  return [];
}

async function serializeNode(node: SceneNode, ctx: ExtractContext): Promise<Record<string, unknown>> {
  const { components, componentSets, styles } = ctx;
  const n = node as any;

  const out: Record<string, unknown> = omitEmpty({
    id: node.id,
    name: node.name,
    type: restNodeType(node.type),
    ...(node.visible === false ? { visible: false } : {}),
    absoluteBoundingBox: absoluteBox(node),
  });
  if (typeof n.opacity === "number" && n.opacity !== 1) out.opacity = n.opacity;
  if (typeof n.rotation === "number" && n.rotation !== 0) out.rotation = n.rotation;
  let constraints: unknown = n.constraints;
  if (!constraints || typeof constraints === "symbol") {
    const mc = mainCorrespondent(node, ctx);
    const inherited = mainProp(mc, "constraints");
    if (inherited && typeof inherited !== "symbol") constraints = inherited;
  }
  if (constraints && typeof constraints !== "symbol") out.constraints = mapConstraints(constraints);
  else
    out.constraints = parentHasAutoLayout(node)
      ? { horizontal: "SCALE", vertical: "SCALE" }
      : { horizontal: "LEFT", vertical: "TOP" };

  out.fills = paintArray(n.fills);
  out.strokes = paintArray(n.strokes);
  out.effects = Array.isArray(n.effects) && n.effects.length ? mapEffects(n.effects) : [];

  out.strokeWeight = typeof n.strokeWeight === "number" ? n.strokeWeight : 1;
  out.strokeAlign = n.strokeAlign ?? "INSIDE";

  if (typeof n.topLeftRadius === "number") {
    const radii = [n.topLeftRadius, n.topRightRadius, n.bottomLeftRadius, n.bottomRightRadius];
    const uniform = radii.every((r) => r === radii[0]);
    if (uniform) {
      if (radii[0] !== 0) out.cornerRadius = radii[0];
    } else {
      out.rectangleCornerRadii = radii;
    }
  } else if (typeof n.cornerRadius === "number" && n.cornerRadius !== 0) {
    out.cornerRadius = n.cornerRadius;
  }

  if (n.layoutMode && n.layoutMode !== "NONE") {
    Object.assign(
      out,
      omitEmpty({
        layoutMode: n.layoutMode,
        layoutWrap: n.layoutWrap ?? "NO_WRAP",
        itemSpacing: typeof n.itemSpacing === "symbol" ? MIXED : n.itemSpacing || undefined,
        ...(n.paddingTop ? { paddingTop: n.paddingTop } : {}),
        ...(n.paddingRight ? { paddingRight: n.paddingRight } : {}),
        ...(n.paddingBottom ? { paddingBottom: n.paddingBottom } : {}),
        ...(n.paddingLeft ? { paddingLeft: n.paddingLeft } : {}),
        ...(n.primaryAxisAlignItems && n.primaryAxisAlignItems !== "MIN"
          ? { primaryAxisAlignItems: n.primaryAxisAlignItems } : {}),
        ...(n.counterAxisAlignItems && n.counterAxisAlignItems !== "MIN"
          ? { counterAxisAlignItems: n.counterAxisAlignItems } : {}),
        ...(n.primaryAxisSizingMode === "FIXED" ? { primaryAxisSizingMode: "FIXED" } : {}),
        ...(n.counterAxisSizingMode === "FIXED" ? { counterAxisSizingMode: "FIXED" } : {}),
        ...(n.strokesIncludedInLayout === true ? { strokesIncludedInLayout: true } : {}),
        ...(n.layoutWrap === "WRAP" && typeof n.counterAxisSpacing === "number"
          ? { counterAxisSpacing: n.counterAxisSpacing } : {}),
      }),
    );
  }

  if (
    node.type === "FRAME" ||
    node.type === "COMPONENT" ||
    node.type === "INSTANCE" ||
    node.type === "GROUP" ||
    node.type === "COMPONENT_SET"
  ) {
    out.clipsContent = n.clipsContent === true;
  }

  const layoutSizingApplies = parentHasAutoLayout(node) || (n.layoutMode && n.layoutMode !== "NONE");
  if (parentHasAutoLayout(node)) {
    out.layoutAlign = n.layoutAlign ?? "INHERIT";
    out.layoutGrow = typeof n.layoutGrow === "number" ? n.layoutGrow : 0;
  }
  if (layoutSizingApplies && node.type !== "BOOLEAN_OPERATION") {
    out.layoutSizingHorizontal = n.layoutSizingHorizontal;
    out.layoutSizingVertical = n.layoutSizingVertical;
    if (out.layoutSizingHorizontal === undefined) delete out.layoutSizingHorizontal;
    if (out.layoutSizingVertical === undefined) delete out.layoutSizingVertical;
  }

  if (node.type === "TEXT") {
    Object.assign(out, serializeText(node as TextNode));
  }

  if (node.type === "INSTANCE") {
    let main: ComponentNode | null = null;
    try {
      main = (node as InstanceNode).mainComponent;
    } catch {}
    if (!main) {
      try {
        main = await (node as InstanceNode).getMainComponentAsync();
      } catch {}
    }
    if (main) {
      out.componentId = main.id;
      registerComponent(main, components, componentSets);
      ctx.instanceMains.set(node.id, main);
      if (!ctx.mainIndexes.has(main.id)) ctx.mainIndexes.set(main.id, buildMainIndex(main));
    }
    if (n.componentProperties && Object.keys(n.componentProperties as object).length) {
      out.componentProperties = n.componentProperties;
    }
  }
  if ((node.type === "COMPONENT" || node.type === "COMPONENT_SET")) {
    try {
      if (n.componentPropertyDefinitions) out.componentPropertyDefinitions = n.componentPropertyDefinitions;
    } catch {}
  }
  if (node.type === "COMPONENT") {
    registerComponent(node as ComponentNode, components, componentSets);
  }
  if (node.type === "COMPONENT_SET") {
    registerComponentSet(node as ComponentSetNode, componentSets);
  }

  const binding = (key: string): string | undefined => {
    const raw = n[key];
    const own = styleIdValue(raw);
    if (own) return own;
    if (typeof raw === "symbol" && node.type === "TEXT") {
      const seg = lastSegmentStyleId(node, key);
      if (seg) return seg;
    }
    return undefined;
  };
  const styleBindings = omitEmpty({
    fill: binding("fillStyleId"),
    stroke: binding("strokeStyleId"),
    effect: binding("effectStyleId"),
    text: binding("textStyleId"),
    grid: binding("gridStyleId"),
  });
  if (Object.keys(styleBindings).length) {
    out.styles = styleBindings;
    for (const [field, id] of Object.entries(styleBindings as Record<string, string>)) {
      if (styles[id]) continue;
      try {
        const st = await figma.getStyleByIdAsync(id);
        if (st) {
          const nodeId = st.id.includes(",") ? st.id.slice(st.id.indexOf(",") + 1) : st.id;
          styles[nodeId] = {
            key: st.key,
            name: st.name,
            description: st.description ?? "",
            remote: (st as any).remote === true,
            styleType: restStyleType((st as any).type),
          };
          (styleBindings as Record<string, string>)[field] = nodeId;
        }
      } catch {}
    }
    if (node.type === "FRAME" || node.type === "COMPONENT" || node.type === "INSTANCE") {
      const sb = styleBindings as Record<string, string>;
      if (sb.fill) sb.fills = sb.fill;
      if (sb.stroke) sb.strokes = sb.stroke;
    }
  }

  return out;
}

function figmaAgentExt(out: Record<string, unknown>): Record<string, unknown> {
  if (!out._figmaAgent) out._figmaAgent = {};
  return out._figmaAgent as Record<string, unknown>;
}

function registerComponent(
  comp: ComponentNode,
  components: Record<string, unknown>,
  componentSets: Record<string, unknown>,
) {
  if (components[comp.id]) return;
  const parent = comp.parent;
  const setId = parent && parent.type === "COMPONENT_SET" ? parent.id : undefined;
  const links = (comp.documentationLinks ?? []) as { uri: string }[];
  components[comp.id] = omitEmpty({
    key: comp.key,
    name: comp.name,
    description: comp.description ?? "",
    ...(setId ? { componentSetId: setId } : {}),
    documentationLinks: links,
    remote: !!comp.remote,
  });
  if (setId && parent) registerComponentSet(parent as ComponentSetNode, componentSets);
}

function registerComponentSet(set: ComponentSetNode, componentSets: Record<string, unknown>) {
  if (componentSets[set.id]) return;
  const links = (set.documentationLinks ?? []) as { uri: string }[];
  componentSets[set.id] = omitEmpty({
    key: set.key,
    name: set.name,
    description: set.description ?? "",
    ...(set.remote ? (links.length ? { documentationLinks: links } : {}) : { documentationLinks: links }),
    ...(set.remote ? { remote: true } : {}),
  });
}

function serializeText(t: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out.characters = t.characters;

  const lineTypes = (t as any).lineTypes as string[] | undefined;
  const lineCount = lineTypes?.length ?? t.characters.split(/\r\n|\r|\n/).length;
  let intrinsicLineHeightPx: number | undefined;
  if (lineCount > 0 && (t.textAutoResize === "HEIGHT" || t.textAutoResize === "WIDTH_AND_HEIGHT")) {
    intrinsicLineHeightPx = t.height / lineCount;
  }

  let segments: SegmentInput[] = [];
  try {
    const raw = t.getStyledTextSegments([
      "fontName",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "letterSpacing",
      "fills",
      "textDecoration",
      "textCase",
      "paragraphSpacing",
      "paragraphIndent",
    ]);
    segments = raw.map((s) => {
      const source: StyleSource = {
        fontFamily: s.fontName?.family,
        fontStyle: s.fontName?.style,
        fontWeight: s.fontWeight,
        fontSize: s.fontSize,
        letterSpacing: s.letterSpacing,
        lineHeight: s.lineHeight,
        intrinsicLineHeightPx,
        textDecoration: s.textDecoration,
        textCase: s.textCase,
        paragraphSpacing: s.paragraphSpacing,
        paragraphIndent: s.paragraphIndent,
        textAlignHorizontal: t.textAlignHorizontal,
        textAlignVertical: t.textAlignVertical,
        fills: s.fills,
        includeFills: true,
      };
      return {
        start: s.start,
        end: s.end,
        style: buildTypeStyle(source),
      };
    });
  } catch {}

  if (typeof (t as any).fills === "symbol" && segments.length) {
    const segFills = segments[0].style.fills;
    if (Array.isArray(segFills)) out.fills = segFills;
  }

  let style: Record<string, unknown>;
  let characterStyleOverrides: number[];
  let styleOverrideTable: Record<string, Record<string, unknown>>;

  if (segments.length) {
    const built = buildTextOverrides(t.characters, segments);
    style = built.style;
    characterStyleOverrides = built.characterStyleOverrides;
    styleOverrideTable = built.styleOverrideTable;
  } else {
    const deMixed = <T,>(v: unknown): T | undefined => (typeof v === "symbol" ? undefined : (v as T));
    const fn = deMixed<FontName>(t.fontName);
    const source: StyleSource = {
      fontFamily: fn?.family,
      fontStyle: fn?.style,
      fontSize: deMixed<number>(t.fontSize),
      fontWeight: typeof fn?.style === "string" ? fontWeightFromStyle(fn.style) : undefined,
      letterSpacing: deMixed<LetterSpacing>(t.letterSpacing),
      lineHeight: deMixed<LineHeight>(t.lineHeight),
      intrinsicLineHeightPx,
      textDecoration: deMixed<"NONE" | "STRIKETHROUGH" | "UNDERLINE">(t.textDecoration),
      textCase: deMixed<TextCase>(t.textCase),
      paragraphSpacing: deMixed<number>(t.paragraphSpacing),
      paragraphIndent: deMixed<number>(t.paragraphIndent),
      textAlignHorizontal: t.textAlignHorizontal,
      textAlignVertical: t.textAlignVertical,
      fills: Array.isArray(t.fills) ? t.fills : undefined,
    };
    style = buildTypeStyle(source);
    characterStyleOverrides = [];
    styleOverrideTable = {};
  }

  if (t.textAutoResize && t.textAutoResize !== "NONE") style.textAutoResize = t.textAutoResize;

  out.style = style;
  out.characterStyleOverrides = characterStyleOverrides;
  out.styleOverrideTable = styleOverrideTable;
  const fallbackLineCount = t.characters.split(/\r\n|\r|\n/).length;
  out.lineTypes = lineTypes ?? new Array(fallbackLineCount).fill("NONE");
  out.lineIndentations =
    ((t as any).lineIndentations as number[] | undefined) ?? new Array(fallbackLineCount).fill(0);
  return out;
}

function fontWeightFromStyle(style: string): number | undefined {
  const named: Record<string, number> = {
    thin: 100, extralight: 200, ultralight: 200, light: 300,
    regular: 400, normal: 400, book: 400,
    medium: 500, demibold: 600, semibold: 600,
    bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900,
  };
  const key = style.toLowerCase().replace(/\s+/g, "");
  if (named[key] !== undefined) return named[key];
  return undefined;
}

async function exportNodes(ids: string[], format = "PNG", scale = 2): Promise<Record<string, unknown>> {
  const images: Record<string, unknown> = {};
  for (const id of ids ?? []) {
    try {
      const node = await figma.getNodeByIdAsync(id);
      if (!node || !("exportAsync" in node)) {
        images[id] = null;
        continue;
      }
      const settings: ExportSettings =
        format === "SVG"
          ? { format: "SVG" }
          : { format: (format as "JPG" | "PNG" | "PDF") ?? "PNG", constraint: { type: "SCALE", value: scale } };
      images[id] = figma.base64Encode(await node.exportAsync(settings));
    } catch {
      images[id] = null;
    }
  }
  return { images, fileKey: await effectiveFileKey() };
}
