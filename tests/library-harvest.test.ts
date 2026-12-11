import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { applyTransitionTable, collectUnresolvedStyles, hasRestBootstrap, loadLibraryIndex, loadTransitionTable, rewriteFrameStyles, writeLibraryHarvest, writeRestBootstrap } from "../lib/library-harvest.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "rafap-harvest-"));
afterEach(() => (fs.rmSync(TMP, { recursive: true, force: true }), fs.mkdirSync(TMP, { recursive: true })));
const st = (key: string, name: string, remote: boolean, styleType: string) => ({ key, name, description: "", remote, styleType });
const LIB = { "36:572": st("grid", "Icon/Icon Grid", false, "GRID"), "10:876": st("heading", "Heading/H1", false, "TEXT") };
const consumer = (): any => ({
  id: "180:304",
  styles: { "776:35": st("grid", "Icon/Icon Grid", true, "GRID"), "910:2": st("local-fill", "Purple-main", false, "FILL"), "500:1": st("missing", "Not/Harvested", true, "FILL") },
  document: {
    id: "180:304",
    type: "FRAME",
    children: [
      { id: "180:305", type: "RECTANGLE", styles: { grid: "776:35" } },
      { id: "180:306", type: "GROUP", children: [{ id: "180:307", type: "TEXT", styles: { fill: "910:2", text: "500:1" }, styleOverrideTable: { "1": { fontFamily: "Inter", inheritFillStyleId: "776:35", inheritTextStyleId: "910:2" }, "2": { fontFamily: "Inter", inheritFillStyleId: "500:1" } } }] },
    ],
  },
});

describe("harvest files", () => {
  it("writes key-keyed snapshots and ignores empty harvests", () => {
    expect(writeLibraryHarvest(TMP, "lib", LIB)!.styles.grid).toEqual({ nodeId: "36:572", name: "Icon/Icon Grid", description: "", styleType: "GRID" });
    expect(JSON.parse(fs.readFileSync(path.join(TMP, "lib.json"), "utf8")).fileKey).toBe("lib");
    expect(writeLibraryHarvest(TMP, "empty", {})).toBeNull();
    writeLibraryHarvest(TMP, "lib", { "9:1": { ...LIB["36:572"], key: "next" } });
    expect(loadLibraryIndex(TMP).size).toBe(1);
    expect(loadLibraryIndex(TMP).get("next")?.nodeId).toBe("9:1");
  });
  it("loads each harvest while skipping corrupt and placeholder entries", () => {
    writeLibraryHarvest(TMP, "a", LIB);
    writeLibraryHarvest(TMP, "b", { "1:1": st("other", "Other", false, "FILL") });
    fs.writeFileSync(path.join(TMP, "corrupt.json"), "{not json");
    fs.writeFileSync(path.join(TMP, "poisoned.json"), JSON.stringify({ styles: { bad: { nodeId: "S:bad,", name: "bad" }, empty: { nodeId: "", name: "empty" } } }));
    expect(loadLibraryIndex(TMP).size).toBe(3);
    expect(loadLibraryIndex(path.join(TMP, "nope")).size).toBe(0);
  });
});

describe("rewriteFrameStyles", () => {
  it("re-keys bindings, reports unresolved styles and is idempotent", () => {
    writeLibraryHarvest(TMP, "lib", LIB);
    const index = loadLibraryIndex(TMP);
    const frame = consumer();
    const { resolved, unresolved } = rewriteFrameStyles(frame, index);
    expect(resolved).toBe(1);
    expect(Object.keys(frame.styles)).toEqual(["36:572", "910:2", "500:1"]);
    expect(frame.document.children[0].styles.grid).toBe("36:572");
    expect(frame.document.children[1].children[0].styles.fill).toBe("910:2");
    expect(frame.document.children[1].children[0].styleOverrideTable["1"].inheritFillStyleId).toBe("36:572");
    expect(frame.document.children[1].children[0].styleOverrideTable["2"].inheritFillStyleId).toBe("500:1");
    expect(unresolved).toEqual([{ key: "missing", name: "Not/Harvested", usedBy: ["180:307"] }]);
    const once = JSON.stringify(frame);
    expect(rewriteFrameStyles(frame, index).resolved).toBe(1);
    expect(JSON.stringify(frame)).toBe(once);
    expect(rewriteFrameStyles({ document: { id: "1:1" } }, index)).toEqual({ resolved: 0, unresolved: [] });
  });
  it("merges unresolved usage across frames", () => {
    writeLibraryHarvest(TMP, "lib", LIB);
    const frameB = { styles: { "500:1": st("missing", "Not/Harvested", true, "FILL") }, document: { id: "200:1", children: [{ id: "200:2", styles: { fill: "500:1" } }] } };
    expect(collectUnresolvedStyles([consumer(), frameB], loadLibraryIndex(TMP))).toEqual([{ key: "missing", name: "Not/Harvested", usedBy: ["180:307", "200:2"] }]);
  });
});

describe("REST bootstrap", () => {
  it("mines styles and repairs degenerate local markers", () => {
    writeRestBootstrap(TMP, "real", { styles: { "67:659": st("fill", "Purple-main", true, "FILL") } });
    expect(hasRestBootstrap(TMP, "real")).toBe(true);
    expect(hasRestBootstrap(TMP, "other")).toBe(false);
    expect(writeRestBootstrap(TMP, "empty", { styles: { "": { key: "x" }, "1:1": { key: "" } } })).toBeNull();
    const frame: any = { styles: { "": st("fill", "Purple-main", false, "PAINT") }, document: { id: "5:1", children: [{ id: "5:2", styles: { fill: "" } }] } };
    expect(rewriteFrameStyles(frame, loadLibraryIndex(TMP))).toEqual({ resolved: 0, unresolved: [] });
    expect(frame.styles["67:659"]).toBeDefined();
    expect(frame.styles[""]).toBeUndefined();
    expect(frame.document.children[0].styles.fill).toBe("67:659");
  });
  it("mines transitions and injects only missing node ids", () => {
    writeRestBootstrap(TMP, "real", { document: { id: "0:1", children: [{ id: "180:335", transitionNodeID: "10:1098", transitionDuration: 300, transitionEasing: "EASE_OUT", children: [{ id: "180:336" }] }] } });
    const table = loadTransitionTable(TMP, "real");
    expect(table.get("180:335")).toEqual({ transitionNodeID: "10:1098", transitionDuration: 300, transitionEasing: "EASE_OUT" });
    expect(loadTransitionTable(TMP, "nope").size).toBe(0);
    const frame: any = { document: { children: [{ id: "180:335", transitionNodeID: "10:1098" }, { id: "180:336" }] } };
    expect(applyTransitionTable(frame, table)).toBe(1);
    expect(frame.document.children[0]).toMatchObject({ transitionNodeID: "10:1098", transitionDuration: 300, transitionEasing: "EASE_OUT" });
    const empty: any = { document: { children: [{ id: "180:335" }] } };
    applyTransitionTable(empty, table);
    expect(empty.document.children[0]).toMatchObject({ transitionNodeID: "10:1098", transitionDuration: 300 });
  });
});
