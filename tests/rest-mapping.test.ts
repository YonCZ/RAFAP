import { describe, expect, it } from "vitest";
import { buildTextOverrides, buildTypeStyle, detectOverrideFields, flatMainKey, mainRelativeId, mapConstraints, mapEffects, mapLetterSpacing, mapLineHeight, mapPaint } from "../plugin/lib/rest-mapping";

const style = (over: Record<string, unknown> = {}) => ({ fontFamily: "Inter", fontWeight: 400, fontSize: 14, ...over });
const seg = (start: number, end: number, style: Record<string, unknown>) => ({ start, end, style });

describe("paint and effect mapping", () => {
  it("maps solid and gradient paints", () => {
    expect(mapPaint({ type: "SOLID", color: { r: 0.5, g: 1, b: 0 }, visible: true } as any)).toEqual({ type: "SOLID", color: { r: 0.5, g: 1, b: 0, a: 1 }, blendMode: "NORMAL" });
    expect(mapPaint({ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 0.5, visible: false } as any)).toMatchObject({ opacity: 0.5, visible: false });
    const g = mapPaint({ type: "GRADIENT_LINEAR", gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 0.5 } }, { position: 1, color: { r: 0, g: 1, b: 0 } }] } as any);
    expect(g.gradientHandlePositions).toEqual([]);
    expect(g.gradientStops).toEqual([{ position: 0, color: { r: 1, g: 0, b: 0, a: 0.5 } }, { position: 1, color: { r: 0, g: 1, b: 0, a: 1 } }]);
  });
  it("stretches crops, keeps nonzero filters and passes unknown paints", () => {
    expect(mapPaint({ type: "IMAGE", scaleMode: "CROP", imageHash: "abc", filters: { contrast: 0, exposure: 0.2 } } as any)).toMatchObject({ type: "IMAGE", scaleMode: "STRETCH", imageRef: "abc", filters: { exposure: 0.2 } });
    expect(mapPaint({ type: "IMAGE", filters: { contrast: 0 } } as any).filters).toBeUndefined();
    expect(mapPaint({ type: "VIDEO" } as any)).toMatchObject({ type: "VIDEO" });
  });
  it("maps shadows and blurs", () => {
    expect(mapEffects([{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 2, visible: true }] as any)).toEqual([{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, blendMode: "NORMAL", offset: { x: 0, y: 4 }, radius: 8, visible: true, showShadowBehindNode: false, spread: 2 }]);
    expect(mapEffects([{ type: "BACKGROUND_BLUR", radius: 4, visible: false }] as any)).toEqual([{ type: "BACKGROUND_BLUR", visible: false, radius: 4 }]);
  });
});

describe("type styles", () => {
  it("converts spacing, line height, constraints and style defaults", () => {
    expect(mapLetterSpacing({ unit: "PERCENT", value: 2 }, 16)).toBe(0.32);
    expect(mapLineHeight({ unit: "PIXELS", value: 24 }, 16)).toEqual({ lineHeightPx: 24, lineHeightUnit: "PIXELS", lineHeightPercentFontSize: 150 });
    expect(mapLineHeight({ unit: "AUTO" }, undefined, 29)).toEqual({ lineHeightUnit: "INTRINSIC_%", lineHeightPercent: 100, lineHeightPx: 29 });
    expect(mapConstraints({ horizontal: "MIN", vertical: "MAX" })).toEqual({ horizontal: "LEFT", vertical: "BOTTOM" });
    expect(mapConstraints({ horizontal: "STRETCH", vertical: "STRETCH" })).toEqual({ horizontal: "LEFT_RIGHT", vertical: "TOP_BOTTOM" });
    const s = buildTypeStyle({ fontFamily: "Inter", fontStyle: "Italic", fontSize: 14 });
    expect(s).toMatchObject({ fontFamily: "Inter", fontStyle: "Italic", fontSize: 14, letterSpacing: 0, fontPostScriptName: null });
    expect(s.italic).toBeUndefined();
    const fills = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }] as any;
    expect(buildTypeStyle({ fontFamily: "Inter", fills }).fills).toBeUndefined();
    expect(Array.isArray(buildTypeStyle({ fontFamily: "Inter", fills, includeFills: true }).fills)).toBe(true);
  });
});

describe("buildTextOverrides", () => {
  it("returns empty overrides, shares deltas and clamps ranges", () => {
    expect(buildTextOverrides("", [])).toEqual({ style: {}, characterStyleOverrides: [], styleOverrideTable: {} });
    expect(buildTextOverrides("Hello", [seg(0, 5, style())])).toEqual({ style: style(), characterStyleOverrides: [], styleOverrideTable: {} });
    const bold = style({ fontWeight: 700 });
    const shared = buildTextOverrides("aXYb", [seg(0, 1, style()), seg(1, 3, bold), seg(3, 4, style())]);
    expect(shared.characterStyleOverrides).toEqual([0, 1, 1]);
    expect(shared.styleOverrideTable).toEqual({ 1: { fontFamily: "Inter", fontWeight: 700 } });
    expect(buildTextOverrides("abc", [seg(0, 3, style()), seg(2, 99, bold)]).characterStyleOverrides).toEqual([0, 0, 1]);
    expect(buildTextOverrides("👍!", [seg(0, 2, style()), seg(2, 3, bold)]).characterStyleOverrides).toEqual([0, 0, 1]);
    expect(buildTextOverrides("ab", [seg(0, 1, style()), seg(1, 2, style({ fontSize: 28, fontWeight: 700 }))]).styleOverrideTable[1]).toEqual({ fontFamily: "Inter", fontSize: 28, fontWeight: 700 });
  });
  it("carries inherit style ids only on actual deltas", () => {
    const r = buildTextOverrides("abcXYZ", [seg(0, 3, style()), { ...seg(3, 6, style({ fontWeight: 700 })), inheritFillStyleId: "S:fill" }]);
    expect(r.styleOverrideTable[1]).toMatchObject({ fontWeight: 700, inheritFillStyleId: "S:fill" });
    expect(buildTextOverrides("abcXYZ", [seg(0, 3, style()), { ...seg(3, 6, style()), inheritFillStyleId: "S:fill" }]).styleOverrideTable).toEqual({});
  });
});

describe("instance ids", () => {
  it("resolves main-relative and flat instance ids", () => {
    expect(mainRelativeId("147:350", "I147:350;66:419")).toBe("66:419");
    expect(mainRelativeId("180:321", "I180:321;6:1803;267:5340")).toBe("6:1803;267:5340");
    expect(mainRelativeId("I180:321;6:1803", "I180:321;6:1803;267:5340")).toBe("267:5340");
    expect(mainRelativeId("180:321", "180:321")).toBeNull();
    expect(flatMainKey("I6:1803;I7:2;5:9")).toBe("6:1803;7:2;5:9");
  });
});

describe("detectOverrideFields", () => {
  const base = { type: "FRAME", name: "Card", width: 100, height: 50, fills: [], strokes: [] };
  it("flags names, paints, style ids, layout and scaled sizes", () => {
    expect(detectOverrideFields(base, { ...base })).toEqual([]);
    expect(detectOverrideFields({ ...base, name: "Renamed" }, base)).toEqual(["name"]);
    expect(detectOverrideFields({ ...base, fills: [{ type: "SOLID" }] }, base)).toEqual(["fills"]);
    expect(detectOverrideFields({ ...base, fillStyleId: "S:a" }, base)).toEqual(["inheritFillStyleId"]);
    const auto = { ...base, layoutMode: "VERTICAL", primaryAxisSizingMode: "FIXED" };
    expect(detectOverrideFields({ ...auto, primaryAxisSizingMode: "AUTO" }, auto)).toEqual(["primaryAxisSizingMode"]);
    expect(detectOverrideFields({ ...base, primaryAxisSizingMode: "AUTO" }, base)).toEqual([]);
    const scaled = { ...base, width: 24, height: 13.333333015441895 };
    const mainChild = { ...base, width: 18, height: 10 };
    expect(detectOverrideFields(scaled, mainChild, { x: 32 / 24, y: 32 / 24 })).toEqual([]);
    expect(detectOverrideFields(scaled, mainChild)).toEqual(["height", "width"]);
  });
  it("flags transitions and text changes", () => {
    expect(detectOverrideFields({ ...base, reactions: [{ trigger: { type: "ON_CLICK" } }] }, base)).toEqual(["transitionDuration", "transitionEasing", "transitionNodeID"]);
    const segments = (style: string, weight: number) => () => [{ fontName: { family: "Inter", style }, fontSize: 16, fontWeight: weight }];
    const c = { type: "TEXT", characters: "Hello", getStyledTextSegments: segments("Semi Bold", 600) };
    const m = { type: "TEXT", characters: "Hello", getStyledTextSegments: segments("Regular", 400) };
    expect(detectOverrideFields(c, m)).toEqual(["fontFamily", "fontPostScriptName", "fontSize", "fontWeight"]);
    expect(detectOverrideFields({ ...c, characters: "Hi" }, m)).toContain("text");
  });
});
