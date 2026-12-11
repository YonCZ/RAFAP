import { describe, expect, it } from "vitest";
import { axisSizing, buildFlexLayout, type FlexLayoutFrame } from "../lib/flex-layout.js";

const auto = (over: Record<string, unknown> = {}) => ({ id: "1:1", name: "Card", type: "FRAME", layoutMode: "VERTICAL", itemSpacing: 10, paddingTop: 40, paddingRight: 40, paddingBottom: 40, paddingLeft: 40, absoluteBoundingBox: { width: 335, height: 316 }, children: [], ...over });
const frame = (document: unknown, id = "1:1", name = "Card"): FlexLayoutFrame => ({ id, name, document });
const render = (document: unknown) => buildFlexLayout([frame(document)]);

describe("axisSizing", () => {
  it("prefers modern fields and maps legacy sizing by primary axis", () => {
    expect(axisSizing(auto({ layoutSizingVertical: "HUG" }), "vertical")).toBe("HUG");
    expect(axisSizing(auto({ layoutSizingHorizontal: "FILL" }), "horizontal")).toBe("FILL");
    const legacy = auto({ primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "HUG" });
    expect(axisSizing(legacy, "vertical")).toBe("FIXED");
    expect(axisSizing(legacy, "horizontal")).toBe("HUG");
    const row = auto({ layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FILL", counterAxisSizingMode: "FIXED" });
    expect(axisSizing(row, "horizontal")).toBe("FILL");
    expect(axisSizing(row, "vertical")).toBe("FIXED");
    expect(axisSizing(auto(), "vertical")).toBe("FIXED");
  });
});

describe("buildFlexLayout", () => {
  it("emits paste-ready container CSS", () => {
    const out = render(auto({ primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", layoutWrap: "WRAP" }));
    expect(out).toContain(`"Card" (1:1) · flex column · 335x316`);
    expect(out).toContain("display: flex; flex-direction: column; gap: 10px; padding: 40px 40px 40px 40px; justify-content: center; align-items: center; flex-wrap: wrap;");
  });
  it("translates child sizing on main and cross axes", () => {
    const out = render(auto({ children: [
      { id: "1:2", name: "Fixed Child", type: "FRAME", layoutSizingHorizontal: "FIXED", layoutSizingVertical: "FIXED", absoluteBoundingBox: { width: 377, height: 900 } },
      { id: "1:3", name: "Hug Child", type: "FRAME", layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" },
      { id: "1:4", name: "Fill Main", type: "FRAME", layoutSizingVertical: "FILL", layoutSizingHorizontal: "FIXED", absoluteBoundingBox: { width: 377, height: 900 } },
      { id: "1:5", name: "Fill Cross", type: "FRAME", layoutSizingHorizontal: "FILL", layoutSizingVertical: "FIXED", absoluteBoundingBox: { width: 100, height: 900 } },
      { id: "1:6", name: "Growing", type: "FRAME", layoutGrow: 2, absoluteBoundingBox: { width: 10, height: 10 } },
      { id: "1:7", name: "score", type: "TEXT", characters: "Score" },
    ] }));
    expect(out).toContain(`"Fixed Child" (1:2): w:377px · h:900px`);
    expect(out).toContain(`"Hug Child" (1:3): w:fit-content · h:fit-content`);
    expect(out).toContain(`"Fill Main" (1:4): w:377px · h:flex:1`);
    expect(out).toContain(`"Fill Cross" (1:5): w:stretch · h:900px`);
    expect(out).toContain(`"Growing" (1:6): w:10px · h:10px · flex-grow:2`);
    expect(out).not.toContain(`"score"`);
  });
  it("nests auto-layout containers and maps legacy child sizing", () => {
    const out = render(auto({ children: [
      auto({ id: "1:2", name: "Inner", layoutMode: "HORIZONTAL", itemSpacing: 8 }),
      auto({ id: "1:3", name: "LegacyRow", layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FILL", counterAxisSizingMode: "HUG" }),
      auto({ id: "1:4", name: "LegacyCol", layoutMode: "VERTICAL", primaryAxisSizingMode: "FILL", counterAxisSizingMode: "HUG" }),
    ] }));
    expect(out).toContain(`"Inner" (1:2) · flex row`);
    expect(out).toContain("flex-direction: row; gap: 8px;");
    expect(out).toContain(`"LegacyRow" (1:3): w:stretch · h:fit-content`);
    expect(out).toContain(`"LegacyCol" (1:4): w:fit-content · h:flex:1`);
  });
  it("reports no auto-layout and walks rotated nodes", () => {
    const board = { id: "1:9", name: "Board", type: "FRAME", absoluteBoundingBox: { width: 800, height: 800 }, children: [
      { id: "1:10", name: "Left Tile", type: "FRAME", rotation: -90, absoluteBoundingBox: { width: 120, height: 120 }, children: [] },
      { id: "1:11", name: "Flat Tile", type: "FRAME", rotation: 0, absoluteBoundingBox: { width: 120, height: 120 }, children: [] },
    ] };
    const out = buildFlexLayout([frame(board, "1:9", "Board")]);
    expect(out).toContain(`"Board" (1:9) · no auto-layout (absolutely positioned children)`);
    expect(out).toContain(`"Left Tile" (1:10) · 120x120 · transform: rotate(90deg); transform-origin: top left`);
    expect(out).not.toContain('"Flat Tile"');
  });
  it("flips rotation sign and rounds to one decimal", () => {
    expect(render(auto({ rotation: 22.549999 }))).toContain("flex column · 335x316 · transform: rotate(-22.5deg); transform-origin: top left");
    expect(render(auto({ rotation: 0 }))).not.toContain("rotate");
  });
});
