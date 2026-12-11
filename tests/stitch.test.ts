import { describe, expect, it } from "vitest";
import { buildFileEnvelope, buildNodesResponse, findNodeDocument, frameFileName, pruneDepth } from "../lib/stitch";
import type { StoredFrame } from "../lib/stitch";

const page = (id: string, ...children: { id: string; name: string }[]) => ({ id, name: `Page ${id}`, type: "CANVAS" as const, backgroundColor: { r: 1, g: 1, b: 1, a: 1 }, children: children.map((c) => ({ ...c, type: "FRAME", absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 } })) });
const frame = (id: string, name: string) => ({
  id, name,
  document: { id, name, type: "FRAME", visible: true, children: [{ id: `${id}.1`, type: "TEXT", children: [] }] },
  components: { "c:1": { key: "c:1", name: "Button" } }, componentSets: {}, styles: { "s:1": { key: "s:1", name: "Primary", styleType: "FILL" } },
  schemaVersion: 0, _figmaAgent: { extractedAt: "2026-10-15T00:00:00Z", source: "plugin" },
});
const pages = { fileKey: "KEY", pages: [page("0:1", { id: "1:1", name: "A" }, { id: "1:2", name: "B" })] };
const frames = [frame("1:1", "A"), frame("1:2", "B")];

describe("stitch helpers", () => {
  it("makes filename-safe ids and prunes depth", () => {
    expect(frameFileName("247:448")).toBe("247_448");
    const tree = { id: "1", children: [{ id: "2", children: [{ id: "3", children: [] }] }] };
    expect(pruneDepth(tree, 1)).toEqual({ id: "1", children: [{ id: "2" }] });
    expect(pruneDepth(tree, 0)).toEqual({ id: "1" });
  });
});

describe("buildFileEnvelope", () => {
  it("builds the document tree with aggregated maps and stubs", () => {
    const env = buildFileEnvelope(pages, [frame("1:1", "A")]);
    const canvas = (env.document as any).children[0];
    expect(canvas).toMatchObject({ type: "CANVAS", prototypeDevice: { type: "NONE", rotation: "NONE" }, scrollBehavior: "SCROLLS" });
    expect(canvas.children.map((c: any) => c.id)).toEqual(["1:1", "1:2"]);
    expect(canvas.children[1].children).toEqual([]);
    expect((env.components as any)["c:1"].name).toBe("Button");
    expect((env.styles as any)["s:1"].name).toBe("Primary");
    expect(env).toMatchObject({ role: "owner", editorType: "figma", version: "local-KEY", schemaVersion: 0, lastModified: "2026-10-15T00:00:00Z" });
  });
  it("filters by ids and applies REST depth from the document root", () => {
    const canvas = (e: Record<string, any>) => (e.document as any).children[0];
    expect((canvas(buildFileEnvelope(pages, frames, { ids: ["1:2"] })).children as any[]).map((c) => c.id)).toEqual(["1:2"]);
    expect(canvas(buildFileEnvelope(pages, frames, { depth: 1 })).children).toEqual([]);
    expect(canvas(buildFileEnvelope(pages, frames, { depth: 2 })).children[0].children).toEqual([]);
    expect(canvas(buildFileEnvelope(pages, frames, { depth: 3 })).children[0].children.map((c: any) => c.id)).toEqual(["1:1.1"]);
    expect(canvas(buildFileEnvelope(pages, frames, {})).children[0].children).toHaveLength(1);
  });
});

describe("buildNodesResponse", () => {
  it("wraps trees under nodes[id] and prunes by depth", () => {
    const res = buildNodesResponse([frame("1:1", "A")], {}, { fileKey: "local-x" });
    expect(res).toMatchObject({ linkAccess: "inherit", role: "owner", editorType: "figma", thumbnailUrl: "", version: "local-local-x" });
    expect((res.nodes as any)["1:1"].document.id).toBe("1:1");
    expect((res.nodes as any)["1:1"].components["c:1"].name).toBe("Button");
    expect((res.nodes as any)["1:1"].name).toBeUndefined();
    expect(((buildNodesResponse([frame("1:1", "A")], { depth: 0 }).nodes as any)["1:1"].document as any).children).toBeUndefined();
  });
});

describe("findNodeDocument", () => {
  const nested: StoredFrame = { id: "2:1", name: "Parent", document: { id: "2:1", name: "Parent", type: "FRAME", children: [{ id: "2:2", name: "Row", type: "FRAME", children: [{ id: "2:3", name: "Label", type: "TEXT", characters: "Hi" }] }] } };
  it("finds direct and nested children with their owning frame", () => {
    expect(findNodeDocument([nested], "2:3")).toMatchObject({ node: { id: "2:3", name: "Label" }, frame: { id: "2:1" } });
    expect(findNodeDocument([nested], "2:2")?.node.name).toBe("Row");
    const other: StoredFrame = { id: "3:1", name: "Other", document: { id: "3:1", children: [{ id: "3:2", name: "X", type: "TEXT" }] } };
    expect(findNodeDocument([nested, other], "3:2")?.frame.id).toBe("3:1");
    expect(findNodeDocument([nested], "9:9")).toBeNull();
    expect(findNodeDocument([], "2:3")).toBeNull();
  });
});
