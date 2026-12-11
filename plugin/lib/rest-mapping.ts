/// <reference types="@figma/plugin-typings" />

export const MIXED = "figma::mixed";
export type Mixed = typeof MIXED;

export function omitEmpty<T extends Record<string, unknown>>(o: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ak = Object.keys(a as object);
  const bk = Object.keys(b as object);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export interface RestRGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function mapColor(c: { r: number; g: number; b: number }, a = 1): RestRGBA {
  return { r: c.r, g: c.g, b: c.b, a };
}

export function mapPaint(paint: Paint): Record<string, unknown> {
  const p = paint as unknown as Record<string, unknown>;
  const base = omitEmpty({
    visible: p.visible === false ? false : undefined,
    opacity: typeof p.opacity === "number" && p.opacity !== 1 ? p.opacity : undefined,
    blendMode: (p.blendMode as string) ?? "NORMAL",
    boundVariables: p.boundVariables && Object.keys(p.boundVariables as object).length
      ? p.boundVariables
      : undefined,
  });

  switch (paint.type) {
    case "SOLID":
      return {
        ...base,
        type: "SOLID",
        color: mapColor(paint.color),
      };

    case "GRADIENT_LINEAR":
    case "GRADIENT_RADIAL":
    case "GRADIENT_ANGULAR":
    case "GRADIENT_DIAMOND": {
      const gt = (paint as unknown as { gradientTransform?: number[][] }).gradientTransform;
      const handles = gt
        ? [
            { x: gt[0][2], y: gt[1][2] },
            { x: gt[0][0] + gt[0][2], y: gt[1][0] + gt[1][2] },
            { x: gt[0][1] + gt[0][2], y: gt[1][1] + gt[1][2] },
          ]
        : [];
      return {
        ...base,
        type: paint.type,
        gradientHandlePositions: handles,
        gradientStops: (paint.gradientStops ?? []).map((s) => {
          const sv = s as unknown as Record<string, unknown>;
          return omitEmpty({
            position: s.position,
            color: mapColor(s.color, s.color.a ?? 1),
            boundVariables:
              sv.boundVariables && Object.keys(sv.boundVariables as object).length
                ? sv.boundVariables
                : undefined,
          });
        }),
      };
    }

    case "IMAGE": {
      const img = paint as unknown as {
        scaleMode?: string;
        imageRef?: string | null;
        imageHash?: string | null;
        imageTransform?: unknown;
        scalingFactor?: number;
        rotation?: number;
        filters?: Record<string, number>;
      };
      const scaleMode = img.scaleMode === "CROP" ? "STRETCH" : img.scaleMode;
      const adjusted = img.filters
        ? Object.entries(img.filters).filter(([, v]) => typeof v === "number" && v !== 0)
        : [];
      const filters = adjusted.length ? (Object.fromEntries(adjusted) as Record<string, number>) : undefined;
      return omitEmpty({
        ...base,
        type: "IMAGE",
        scaleMode,
        imageRef: img.imageHash ?? img.imageRef ?? undefined,
        imageTransform: scaleMode === "STRETCH" ? img.imageTransform : undefined,
        scalingFactor: scaleMode === "TILE" ? img.scalingFactor : undefined,
        rotation: typeof img.rotation === "number" && img.rotation !== 0 ? img.rotation : undefined,
        filters,
      });
    }

    default:
      return { ...base, type: String(p.type) };
  }
}

export function mapPaints(paints: readonly Paint[]): Record<string, unknown>[] {
  return paints.map(mapPaint);
}

export function mapEffects(effects: readonly Effect[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const e of effects) {
    const eff = e as unknown as Record<string, unknown>;
    switch (e.type) {
      case "DROP_SHADOW":
      case "INNER_SHADOW": {
        const color = (eff.color as { r: number; g: number; b: number; a?: number }) ?? { r: 0, g: 0, b: 0, a: 1 };
        const shadow = omitEmpty({
          type: e.type,
          color: mapColor(color, color.a ?? 1),
          blendMode: (eff.blendMode as string) ?? "NORMAL",
          offset: eff.offset ? { x: (eff.offset as any).x, y: (eff.offset as any).y } : { x: 0, y: 0 },
          radius: eff.radius as number,
          visible: eff.visible !== false,
          showShadowBehindNode: eff.showShadowBehindNode === true,
        });
        if (typeof eff.spread === "number" && eff.spread !== 0) shadow.spread = eff.spread;
        out.push(shadow);
        break;
      }
      case "LAYER_BLUR":
      case "BACKGROUND_BLUR":
        out.push(omitEmpty({ type: e.type, visible: eff.visible !== false, radius: eff.radius as number }));
        break;
      default:
        out.push(omitEmpty({ type: String(eff.type), visible: eff.visible !== false, ...eff }));
        break;
    }
  }
  return out;
}

const CONSTRAINT_HORIZONTAL: Record<string, string> = {
  MIN: "LEFT",
  CENTER: "CENTER",
  MAX: "RIGHT",
  STRETCH: "LEFT_RIGHT",
  SCALE: "SCALE",
};
const CONSTRAINT_VERTICAL: Record<string, string> = {
  MIN: "TOP",
  CENTER: "CENTER",
  MAX: "BOTTOM",
  STRETCH: "TOP_BOTTOM",
  SCALE: "SCALE",
};

export function mapConstraints(c: { horizontal?: string; vertical?: string }): {
  horizontal?: string;
  vertical?: string;
} {
  return {
    horizontal: CONSTRAINT_HORIZONTAL[c.horizontal ?? ""] ?? c.horizontal,
    vertical: CONSTRAINT_VERTICAL[c.vertical ?? ""] ?? c.vertical,
  };
}

export interface StyleSource {
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: number;
  fontSize?: number;
  letterSpacing?: LetterSpacing;
  lineHeight?: LineHeight;
  textDecoration?: "NONE" | "STRIKETHROUGH" | "UNDERLINE";
  textCase?: string;
  paragraphSpacing?: number;
  paragraphIndent?: number;
  textAlignHorizontal?: string;
  textAlignVertical?: string;
  fills?: readonly Paint[];
  intrinsicLineHeightPx?: number;
  includeFills?: boolean;
}

export function fontPostScriptName(family: string, style: string): string {
  return `${family.replace(/\s+/g, "")}-${style.replace(/\s+/g, "")}`;
}

export function mapLetterSpacing(ls: LetterSpacing | undefined, fontSize: number | undefined): number | undefined {
  if (!ls) return undefined;
  if (ls.unit === "PIXELS") return ls.value;
  if (ls.unit === "PERCENT" && typeof fontSize === "number") {
    return Math.round((ls.value / 100) * fontSize * 100) / 100;
  }
  return undefined;
}

export function mapLineHeight(
  lh: LineHeight | undefined,
  fontSize?: number,
  intrinsicLineHeightPx?: number,
): Record<string, unknown> {
  if (!lh) return {};
  if (lh.unit === "PIXELS") {
    const out: Record<string, unknown> = { lineHeightPx: lh.value, lineHeightUnit: "PIXELS" };
    if (typeof fontSize === "number" && fontSize > 0) {
      out.lineHeightPercentFontSize = (lh.value / fontSize) * 100;
    }
    return out;
  }
  if (lh.unit === "PERCENT") {
    return { lineHeightUnit: "FONT_SIZE_%", lineHeightPercentFontSize: lh.value };
  }
  const out: Record<string, unknown> = { lineHeightUnit: "INTRINSIC_%", lineHeightPercent: 100 };
  if (typeof intrinsicLineHeightPx === "number" && intrinsicLineHeightPx > 0) {
    out.lineHeightPx = intrinsicLineHeightPx;
  }
  return out;
}

export function buildTypeStyle(s: StyleSource): Record<string, unknown> {
  const out = omitEmpty({
    fontFamily: s.fontFamily,
    fontStyle: s.fontStyle,
    fontWeight: s.fontWeight,
    fontSize: s.fontSize,
    textAlignHorizontal: s.textAlignHorizontal,
    textAlignVertical: s.textAlignVertical,
    letterSpacing: mapLetterSpacing(s.letterSpacing, s.fontSize) ?? 0,
    ...mapLineHeight(s.lineHeight, s.fontSize, s.intrinsicLineHeightPx),
    textCase: s.textCase && s.textCase !== "ORIGINAL" ? s.textCase : undefined,
    textDecoration: s.textDecoration && s.textDecoration !== "NONE" ? s.textDecoration : undefined,
    paragraphSpacing: s.paragraphSpacing ? s.paragraphSpacing : undefined,
    paragraphIndent: s.paragraphIndent ? s.paragraphIndent : undefined,
    fills: s.includeFills && s.fills ? mapPaints(s.fills) : undefined,
  });
  out.fontPostScriptName = null;
  return out;
}

export function mainRelativeId(instanceId: string, nodeId: string): string | null {
  const withI = `I${instanceId};`;
  if (nodeId.startsWith(withI)) return nodeId.slice(withI.length);
  const bare = `${instanceId};`;
  if (nodeId.startsWith(bare)) return nodeId.slice(bare.length);
  return null;
}

export function flatMainKey(walkedId: string): string {
  return walkedId.replace(/^I/, "").replace(/;I/g, ";");
}

export function styleIdValue(v: unknown): string {
  return typeof v === "string" && v ? v : "";
}

export function paintsEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "symbol" || typeof b === "symbol") return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

const RADIUS_KEYS = ["topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius"] as const;
const PADDING_KEYS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

const layoutModeActive = (n: Record<string, unknown>): boolean => {
  const m = n.layoutMode;
  return typeof m === "string" && m !== "NONE";
};

function scaleExplains(cv: unknown, mv: unknown, s: number): boolean {
  if (typeof cv !== "number" || typeof mv !== "number" || mv === 0) return false;
  return Math.abs(cv / mv - s) <= 1e-3;
}

export function detectOverrideFields(
  c: Record<string, unknown>,
  m: Record<string, unknown>,
  scale?: { x: number; y: number },
): string[] {
  const f: string[] = [];
  const isText = c.type === "TEXT" && m.type === "TEXT";

  if (c.name !== m.name) f.push("name");
  if (c.width !== m.width && !(scale && scaleExplains(c.width, m.width, scale.x))) f.push("width");
  if (c.height !== m.height && !(scale && scaleExplains(c.height, m.height, scale.y))) f.push("height");
  if (!isText && !paintsEqual(c.fills, m.fills)) f.push("fills");
  if (!paintsEqual(c.strokes, m.strokes)) f.push("strokes");
  if (styleIdValue(c.fillStyleId) !== styleIdValue(m.fillStyleId)) f.push("inheritFillStyleId");
  if (styleIdValue(c.textStyleId) !== styleIdValue(m.textStyleId)) f.push("inheritTextStyleId");

  if (
    typeof c.cornerRadius === "number" &&
    typeof m.cornerRadius === "number" &&
    c.cornerRadius !== m.cornerRadius
  ) {
    f.push("cornerRadius");
  }
  for (const p of RADIUS_KEYS) {
    if (typeof c[p] === "number" && typeof m[p] === "number" && c[p] !== m[p]) f.push(p);
  }

  if (
    typeof c.clipsContent === "boolean" &&
    typeof m.clipsContent === "boolean" &&
    c.clipsContent !== m.clipsContent
  ) {
    f.push("clipsContent");
  }
  if (JSON.stringify(c.targetAspectRatio ?? null) !== JSON.stringify(m.targetAspectRatio ?? null)) {
    f.push("targetAspectRatio");
  }

  if (layoutModeActive(c) && layoutModeActive(m)) {
    if (c.primaryAxisSizingMode !== m.primaryAxisSizingMode) f.push("primaryAxisSizingMode");
    if (c.counterAxisSizingMode !== m.counterAxisSizingMode) f.push("counterAxisSizingMode");
    if (c.primaryAxisAlignItems !== m.primaryAxisAlignItems) f.push("primaryAxisAlignItems");
    if (c.counterAxisAlignItems !== m.counterAxisAlignItems) f.push("counterAxisAlignItems");
    for (const p of PADDING_KEYS) {
      if (typeof c[p] === "number" && typeof m[p] === "number" && c[p] !== m[p]) f.push(p);
    }
    if (
      typeof c.itemSpacing === "number" &&
      typeof m.itemSpacing === "number" &&
      c.itemSpacing !== m.itemSpacing
    ) {
      f.push("itemSpacing");
    }
  }

  if (
    JSON.stringify(c.reactions ?? null) !== JSON.stringify(m.reactions ?? null) ||
    c.transitionDuration !== m.transitionDuration ||
    c.transitionEasing !== m.transitionEasing ||
    c.transitionNodeID !== m.transitionNodeID
  ) {
    f.push("transitionDuration", "transitionEasing", "transitionNodeID");
  }

  if (isText) {
    if (c.characters !== m.characters) f.push("text");
    f.push(...textStyleDiff(c as any, m as any));
  }
  return [...new Set(f)].sort();
}

function textStyleDiff(c: any, m: any): string[] {
  const FIELDS = ["fontName", "fontSize", "fontWeight", "letterSpacing", "lineHeight", "fills"] as const;
  const collect = (t: any): Record<string, string> => {
    const summary: Record<string, string> = {};
    try {
      const segs = t.getStyledTextSegments([
        "fontName",
        "fontSize",
        "fontWeight",
        "letterSpacing",
        "lineHeight",
        "fills",
      ]) as any[];
      for (const field of FIELDS) {
        summary[field] = JSON.stringify(
          [...new Set(segs.map((s) => JSON.stringify(s[field] ?? null)))].sort(),
        );
      }
    } catch {}
    return summary;
  };
  const cs = collect(c);
  const ms = collect(m);
  if (!Object.keys(cs).length || !Object.keys(ms).length) return [];

  const out: string[] = [];
  const differs = (k: string) => cs[k] !== undefined && ms[k] !== undefined && cs[k] !== ms[k];
  const fontChanged = differs("fontName") || differs("fontSize") || differs("fontWeight");
  if (fontChanged) out.push("fontFamily", "fontPostScriptName", "fontSize", "fontWeight");
  const italic = (t: any): string => {
    try {
      const segs = t.getStyledTextSegments(["fontName"]) as any[];
      return JSON.stringify([...new Set(segs.map((s) => String(s.fontName?.style ?? "").includes("Italic")))]);
    } catch {
      return "";
    }
  };
  if (italic(c) !== italic(m) && fontChanged) out.push("italic");
  if (differs("letterSpacing")) out.push("letterSpacing");
  if (differs("lineHeight")) {
    out.push("lineHeightPx", "lineHeightPercent", "lineHeightPercentFontSize", "lineHeightUnit");
  }
  if (differs("fills")) out.push("fills");
  return out;
}

export interface SegmentInput {
  start: number;
  end: number;
  style: Record<string, unknown>;
  inheritFillStyleId?: string;
  inheritTextStyleId?: string;
}

export interface TextOverrides {
  style: Record<string, unknown>;
  characterStyleOverrides: number[];
  styleOverrideTable: Record<string, Record<string, unknown>>;
}

const FONT_KEYS = ["fontFamily", "fontPostScriptName", "fontStyle", "fontWeight"] as const;

function styleDelta(defaultStyle: Record<string, unknown>, segment: Record<string, unknown>): Record<string, unknown> {
  const delta: Record<string, unknown> = {};
  for (const k of Object.keys(segment)) {
    if (!deepEqual(segment[k], defaultStyle[k])) delta[k] = segment[k];
  }
  if (FONT_KEYS.some((k) => k in delta)) {
    for (const k of FONT_KEYS) {
      if (k in segment && !(k in delta)) delta[k] = segment[k];
    }
  }
  return delta;
}

export function buildTextOverrides(characters: string, segments: SegmentInput[]): TextOverrides {
  if (!segments.length) {
    return { style: {}, characterStyleOverrides: [], styleOverrideTable: {} };
  }

  const overrides = new Array<number>(characters.length).fill(0);
  const table: Record<string, Record<string, unknown>> = {};
  const defaultFull = segments[0].style;
  const style: Record<string, unknown> = { ...defaultFull };
  delete style.fills;
  let nextId = 1;

  for (const seg of segments) {
    if (deepEqual(seg.style, defaultFull)) continue;
    const delta = styleDelta(defaultFull, seg.style);
    if (seg.inheritFillStyleId !== undefined) delta.inheritFillStyleId = seg.inheritFillStyleId;
    if (seg.inheritTextStyleId !== undefined) delta.inheritTextStyleId = seg.inheritTextStyleId;
    if (!Object.keys(delta).length) continue;

    let id: string | undefined;
    for (const k of Object.keys(table)) {
      if (deepEqual(table[k], delta)) {
        id = k;
        break;
      }
    }
    if (id === undefined) {
      id = String(nextId++);
      table[id] = delta;
    }

    for (let i = seg.start; i < seg.end && i < characters.length; i++) {
      overrides[i] = Number(id);
    }
  }

  while (overrides.length > 0 && overrides[overrides.length - 1] === 0) overrides.pop();

  return { style, characterStyleOverrides: overrides, styleOverrideTable: table };
}
