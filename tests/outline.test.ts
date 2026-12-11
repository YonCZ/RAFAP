import { describe, expect, it } from "vitest";
import { buildOutline } from "../lib/outline.js";

const frame = (children: any[], over: Record<string, any> = {}) => ({ id: "10:1", name: "Hero", document: { id: "10:1", name: "Hero", type: "FRAME", absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 800 }, children, ...over } });
const rich = () =>
  frame([
    {
      id: "10:2", name: "Top Nav", type: "FRAME", layoutMode: "HORIZONTAL", itemSpacing: 12, paddingLeft: 24, paddingRight: 24, absoluteBoundingBox: { width: 1200.4, height: 79.6 },
      children: [{ id: "10:3", name: "Quest", type: "TEXT", characters: "Quest", absoluteBoundingBox: { width: 60.2, height: 24 } }, { id: "10:4", name: "Board", type: "TEXT", characters: "Board", absoluteBoundingBox: { width: 58, height: 24 } }],
    },
    {
      id: "10:5", name: "Left Panel", type: "FRAME", layoutMode: "VERTICAL", absoluteBoundingBox: { width: 537, height: 700 },
      children: [{ id: "10:6", name: "Headline", type: "TEXT", characters: "Truth score: 82%", absoluteBoundingBox: { width: 400, height: 32 } }, { id: "10:7", name: "Icon", type: "VECTOR", visible: false, absoluteBoundingBox: { width: 16, height: 16 } }],
    },
  ]);

describe("buildOutline", () => {
  it("renders header, tree, text content and hidden marks", () => {
    const lines = buildOutline([rich()]).split("\n");
    expect(lines[0]).toBe('== 10:1 "Hero" · FRAME · 1200x800 · 6 nodes ==');
    expect(lines[1]).toBe('"Top Nav" · 10:2 · FRAME · 1200x80 · 2 ch · auto:H gap 12 pad R24 L24');
    expect(lines[2]).toBe('  "Quest" · 10:3 · TEXT · 60x24');
    expect(lines[4]).toBe('"Left Panel" · 10:5 · FRAME · 537x700 · 2 ch · auto:V');
    expect(lines[5]).toBe('  "Truth score: 82%" · 10:6 · TEXT · 400x32');
    expect(lines[6]).toBe('  "Icon" · 10:7 · VECTOR · 16x16 · [hidden]');
  });
  it("normalizes long text and caps nodes", () => {
    const line = buildOutline([frame([{ id: "20:1", name: "Paragraph", type: "TEXT", characters: `line one\n\nline   two\ttabbed ${"x".repeat(100)}` }])]).split("\n")[1];
    expect(line.startsWith('"line one line two tabbed xxx')).toBe(true);
    expect(line.endsWith('…" · 20:1 · TEXT')).toBe(true);
    const kids = Array.from({ length: 50 }, (_, i) => ({ id: `40:${i}`, name: `N${i}`, type: "RECTANGLE" }));
    const lines = buildOutline([frame(kids)], { maxNodes: 10 }).split("\n");
    expect(lines).toHaveLength(12);
    expect(lines[0]).toMatch(/10\+ nodes ==/);
    expect(lines[11]).toMatch(/^… outline truncated at 10 nodes/);
  });
  it("omits missing sizes and handles empty or broken documents", () => {
    const out = buildOutline([frame([{ id: "30:1", name: "Ghost", type: "RECTANGLE" }]), { id: "60:1", name: "Empty", document: { id: "60:1", name: "Empty", type: "FRAME", children: [] } }, { id: "60:2", name: "Broken", document: null }]);
    expect(out).toContain('"Ghost" · 30:1 · RECTANGLE');
    expect(out).toContain('== 60:1 "Empty" · FRAME · 0 nodes ==');
    expect(out).toContain('== 60:2 "Broken" · FRAME · 0 nodes ==');
    expect(out.split("\n\n")).toHaveLength(3);
  });
  it("renders modern and legacy auto-layout intent", () => {
    const out = buildOutline([
      frame([
        { id: "20:2", name: "Fill Row", type: "FRAME", layoutMode: "HORIZONTAL", itemSpacing: 12, layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "BASELINE", absoluteBoundingBox: { width: 300, height: 50 } },
        { id: "20:3", name: "Plain", type: "FRAME", layoutMode: "VERTICAL", absoluteBoundingBox: { width: 100, height: 100 } },
        { id: "20:4", name: "Legacy", type: "FRAME", layoutMode: "VERTICAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FILL", absoluteBoundingBox: { width: 100, height: 100 } },
      ]),
    ]).split("\n");
    expect(out[1]).toContain("auto:H gap 12");
    expect(out[1]).toContain("size V:hug H:fill");
    expect(out[1]).toContain("align main:center cross:baseline");
    expect(out[2]).toBe('"Plain" · 20:3 · FRAME · 100x100 · auto:V');
    expect(out[3]).toContain("size V:fixed H:fill");
  });
  it("marks nonzero rotation", () => {
    const lines = buildOutline([frame([{ id: "70:1", name: "Tile", type: "FRAME", rotation: 90 }, { id: "70:2", name: "Label", type: "TEXT", characters: "GO", rotation: -22.5 }, { id: "70:3", name: "Flat", type: "FRAME", rotation: 0 }])]).split("\n");
    expect(lines[1]).toBe('"Tile" · 70:1 · FRAME · rot 90');
    expect(lines[2]).toBe('"GO" · 70:2 · TEXT · rot -22.5');
    expect(lines[3]).toBe('"Flat" · 70:3 · FRAME');
  });
});
