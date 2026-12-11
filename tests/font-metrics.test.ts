import { describe, expect, it } from "vitest";
import { mergeFontProbeResult, parseFontMetricsTable, rewriteFontMetrics } from "../lib/font-metrics.js";

const MULT = 1.2102272510528564;
const TRUE_INTER = 213 / 176;
const table = parseFontMetricsTable({ lineHeightMultipliers: { Inter: MULT, "SF Pro Text": 1.193359375 }, postScriptNames: { "SF Pro Text/Semibold": "SFProText-Semibold", "Inter/Medium": "Inter-Medium" } })!;
const exact = parseFontMetricsTable({ lineHeightMultipliers: { Inter: TRUE_INTER }, postScriptNames: {}, exactRationalFamilies: ["Inter"] })!;
const text = (style: Record<string, any>, styleOverrideTable?: Record<string, any>) => ({ id: "1:2", type: "TEXT", style, ...(styleOverrideTable ? { styleOverrideTable } : {}) });
const frame = (...children: any[]) => ({ id: "0:1", type: "FRAME", children });
const samples = (n: number, base = 4000) => Array.from({ length: n }, (_, i) => ({ size: base + i, linePx: Math.round(TRUE_INTER * (base + i)) }));

describe("parseFontMetricsTable", () => {
  it("accepts valid tables and rejects malformed ones", () => {
    expect(table.lineHeightMultipliers.Inter).toBe(MULT);
    expect(parseFontMetricsTable(null)).toBeNull();
    expect(parseFontMetricsTable({})).toBeNull();
    expect(parseFontMetricsTable({ lineHeightMultipliers: {} })).toBeNull();
    expect(parseFontMetricsTable({ lineHeightMultipliers: {}, postScriptNames: {} })).not.toBeNull();
  });
});

describe("line height rewriting", () => {
  it("rewrites intrinsic estimates, adds missing px and emulates float32 exact families", () => {
    const n = text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "INTRINSIC_%", lineHeightPx: 18 });
    const missing = text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "INTRINSIC_%" });
    rewriteFontMetrics(frame(n, missing), table);
    expect(n.style.lineHeightPx).toBeCloseTo(MULT * 14, 10);
    expect(missing.style.lineHeightPx).toBeCloseTo(MULT * 14, 10);
    const precise = text({ fontFamily: "Inter", fontSize: 13, lineHeightUnit: "INTRINSIC_%" });
    rewriteFontMetrics(frame(precise), exact);
    expect(precise.style.lineHeightPx).toBe(Math.fround(13 * Math.fround(TRUE_INTER)));
    expect(precise.style.lineHeightPx).toBe(15.732954025268555);
  });
  it("leaves unknown families and PIXELS heights untouched", () => {
    const unknown = text({ fontFamily: "Mystery", fontSize: 14, lineHeightUnit: "INTRINSIC_%", lineHeightPx: 18 });
    const pixels = text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "PIXELS", lineHeightPx: 18 });
    rewriteFontMetrics(frame(unknown, pixels), table);
    expect(unknown.style.lineHeightPx).toBe(18);
    expect(pixels.style.lineHeightPx).toBe(18);
  });
});

describe("styleOverrideTable", () => {
  it("inherits family and size and materializes inherited line height groups", () => {
    const sot: Record<string, any> = { 1: { fontFamily: "Inter", fontStyle: "Regular", fontWeight: 400, fontSize: 18 }, 2: { fontFamily: "Inter", fontSize: 20 } };
    rewriteFontMetrics(frame(text({ fontFamily: "Inter", fontStyle: "Medium", fontWeight: 500, fontSize: 20, lineHeightUnit: "INTRINSIC_%", lineHeightPercent: 100 }, sot)), table);
    expect(sot[1]).toMatchObject({ lineHeightUnit: "INTRINSIC_%", lineHeightPercent: 100 });
    expect(sot[1].lineHeightPx).toBeCloseTo(MULT * 18, 10);
    expect("lineHeightPx" in sot[2]).toBe(false);
    const fallback: Record<string, any> = { 1: { lineHeightUnit: "INTRINSIC_%" } };
    rewriteFontMetrics(frame(text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "PIXELS", lineHeightPx: 18 }, fallback)), table);
    expect(fallback[1].lineHeightPx).toBeCloseTo(MULT * 14, 10);
  });
  it("computes PIXELS percentages per entry", () => {
    const n = text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "PIXELS", lineHeightPx: 18 });
    rewriteFontMetrics(frame(n), table);
    expect(n.style.lineHeightPercent).toBeCloseTo((18 / (MULT * 14)) * 100, 8);
    const sot: Record<string, any> = { 2: { lineHeightUnit: "PIXELS", lineHeightPx: 20, fontSize: 10 }, 3: { lineHeightUnit: "PIXELS" } };
    rewriteFontMetrics(frame(text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "PIXELS", lineHeightPx: 18 }, sot)), table);
    expect(sot[2].lineHeightPercent).toBeCloseTo((20 / (MULT * 10)) * 100, 8);
    expect(sot[3].lineHeightPercent).toBeUndefined();
  });
  it("fills postscript names and keeps null where the corpus has none", () => {
    const n = text({ fontFamily: "SF Pro Text", fontStyle: "Semibold", fontPostScriptName: null });
    rewriteFontMetrics(frame(n), table);
    expect(n.style.fontPostScriptName).toBe("SFProText-Semibold");
    const sot: Record<string, any> = { 1: { fontFamily: "Inter", fontStyle: "Medium" }, 2: { fontFamily: "Inter" }, 3: { fontSize: 20 } };
    rewriteFontMetrics(frame(text({ fontFamily: "Inter", fontStyle: "Regular", fontPostScriptName: null }, sot)), table);
    expect(sot[1].fontPostScriptName).toBe("Inter-Medium");
    expect(sot[2].fontPostScriptName).toBeNull();
    expect(sot[3].fontPostScriptName).toBeUndefined();
  });
  it("walks nested children past non-text nodes", () => {
    const t = text({ fontFamily: "Inter", fontSize: 14, lineHeightUnit: "INTRINSIC_%" });
    rewriteFontMetrics({ id: "0:1", type: "FRAME", children: [{ id: "0:9", type: "GROUP", children: [t, { id: "0:8", type: "RECTANGLE" }] }] }, table);
    expect(t.style.lineHeightPx).toBeCloseTo(MULT * 14, 10);
  });
});

describe("mergeFontProbeResult", () => {
  it("adds a snapped family as an exact rational", () => {
    const fresh = parseFontMetricsTable({ lineHeightMultipliers: {}, postScriptNames: {} })!;
    const report = mergeFontProbeResult(fresh, { fonts: [{ family: "Space Grotesk", style: "Regular", samples: samples(1000, 30000) }] });
    expect(report.rejected).toEqual([]);
    expect(report.added[0]).toMatchObject({ family: "Space Grotesk", multiplier: TRUE_INTER, exact: true });
    expect(fresh.exactRationalFamilies).toContain("Space Grotesk");
  });
  it("keeps corpus values and merges styles of one family", () => {
    const fresh = parseFontMetricsTable({ lineHeightMultipliers: { Inter: MULT }, postScriptNames: {} })!;
    const report = mergeFontProbeResult(fresh, { fonts: [{ family: "Inter", style: "Regular", samples: samples(1000, 30000) }, { family: "Space Grotesk", style: "Regular", samples: samples(500, 30000) }, { family: "Space Grotesk", style: "Bold", samples: samples(500, 40000) }] });
    expect(report.added).toHaveLength(1);
    expect(report.added[0].multiplier).toBe(TRUE_INTER);
    expect(fresh.lineHeightMultipliers.Inter).toBe(MULT);
    expect(report.rejected[0].reason).toContain("corpus value kept");
  });
  it("rejects errors, diverging styles and imprecise windows", () => {
    const fresh = parseFontMetricsTable({ lineHeightMultipliers: {}, postScriptNames: {} })!;
    const other = Array.from({ length: 100 }, (_, i) => ({ size: 30000 + i, linePx: Math.round(1.5 * (30000 + i)) }));
    const report = mergeFontProbeResult(fresh, { fonts: [{ family: "Missing", style: "Regular", error: "font not available" }, { family: "Wonky", style: "Regular", samples: samples(100, 30000) }, { family: "Wonky", style: "Bold", samples: other }, { family: "Sparse", style: "Regular", samples: samples(8, 4000) }] });
    expect(report.added).toEqual([]);
    expect(report.rejected.map((r) => r.reason)).toEqual([expect.stringContaining("font not available"), expect.stringContaining("inconsistent"), expect.stringContaining("insufficient precision")]);
  });
});
